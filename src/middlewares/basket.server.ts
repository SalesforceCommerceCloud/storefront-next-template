/**
 * Copyright 2026 Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { createContext, createCookie, type MiddlewareFunction, type RouterContextProvider } from 'react-router';
import { AuthTokenInvalidError, type ShopperBasketsV2 } from '@/scapi';
import { onAuthenticationChange } from '@/lib/auth/commerce-context.server';
import { createApiClients } from '@/lib/api-clients.server';
import {
    BASKET_COOKIE_NAME,
    BASKET_COOKIE_RESPONSE_HEADER,
    isMissingBasketStatus,
    validateBasketSnapshot,
    type BasketSnapshot,
} from '@/lib/basket/cookie';
import { getCookieConfig, createCookie as createSiteCookie } from '@/lib/cookie-utils.server';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { getLogger } from '@/lib/logger.server';
import { NormalizedApiError } from '@/lib/api/normalized-api-error';
import { trustedAgentContext } from '@/lib/auth/trusted-agent/session.server';
import { getAuth } from '@/middlewares/auth.server';
import { resolveRegisteredBasket } from '@/lib/auth/trusted-agent/basket.server';
import { uncertainBasketHandoffContext } from '@/middlewares/auth.utils';
import type { BasketRefreshResult } from '@/lib/basket/refresh';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { resourceRoutes } from '@/route-paths';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import {
    isStoreCartReviewRequest,
    isStoreChangeStatusRequest,
} from '@/extensions/store-locator/lib/store-change-recovery-path';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

// Types
type Basket = ShopperBasketsV2.schemas['Basket'];

export type BasketMiddlewareMode = 'lazy' | 'eager';

export type BasketMiddlewareConfig = {
    mode?: BasketMiddlewareMode;
    cookieName?: string;
    cookieDurationRegistered?: number;
    cookieDurationGuest?: number;
    currency?: string;
    calculateBasketSnapshot?: BasketSnapshotCalculator;
};

export type BasketSnapshotCalculator = (basket: Basket) => Partial<BasketSnapshot> | null | undefined;

/**
 * Options for creating basket snapshots.
 */
export type BasketSnapshotOptions = {
    /**
     * Optional calculator for custom snapshot fields.
     */
    calculateSnapshot?: BasketSnapshotCalculator;
};

// Request-scoped basket resource with optional hydration.
export type BasketResource = {
    /** Always available (from cookie or null) */
    snapshot: BasketSnapshot | null;

    /** Cached basket value when loaded */
    current: Basket | null;

    /** Whether full basket has been loaded */
    hydrated: boolean;

    /** Error encountered during hydration, if any */
    error?: Error | null;
};

/**
 * Supplemental basket metadata stored in a separate context to avoid
 * polluting the primary basket resource shape with internal-only fields.
 */
export type BasketMetadata = {
    calculateSnapshot?: BasketSnapshotCalculator;
    currency: string;
    basketMarkedForDeletion: boolean;
    assisted?: boolean;
    allowCreation?: boolean;
    /** Opaque lookup hint after auth changes; SCAPI must reauthorize before any basket data is exposed. */
    lookupBasketId?: string;
    /** Guest snapshot retired by an authentication change; restored only when a basket handoff stays unverified. */
    retainedSnapshot?: BasketSnapshot | null;
    /** Background reads publish this cookie on the client only after race checks. */
    serializeSnapshot?: (snapshot: BasketSnapshot | null, basket?: Basket) => Promise<string>;
    skipSnapshotCookie?: boolean;
};

// Constants
const GUEST_BASKET_COOKIE_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const REGISTERED_BASKET_COOKIE_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_BASKET_MIDDLEWARE_CONFIG: Required<
    Pick<BasketMiddlewareConfig, 'mode' | 'cookieName' | 'cookieDurationRegistered' | 'cookieDurationGuest'>
> = {
    mode: 'lazy',
    cookieName: BASKET_COOKIE_NAME,
    cookieDurationRegistered: REGISTERED_BASKET_COOKIE_DURATION_MS,
    cookieDurationGuest: GUEST_BASKET_COOKIE_DURATION_MS,
};

export const basketResourceContext = createContext<BasketResource | undefined>();
export const basketMetadataContext = createContext<BasketMetadata | undefined>();
export const basketHandoffWarningContext = createContext(false);
/** Let a client resource apply the readable basket cookie only while its request still belongs to the active shopper. */
export const deferBasketCookieContext = createContext(false);

// Thrown when basket context is accessed without the middleware initializing it.
export class BasketContextError extends Error {
    constructor() {
        super(
            'Basket context is not initialized for this request. ' +
                'Ensure the basket middleware runs before calling getBasket().'
        );
        this.name = 'BasketContextError';
    }
}

/**
 * Create the default snapshot for cookie storage.
 *
 * This is the baseline snapshot used by `createSnapshot` before merging any
 * custom fields. It ensures `basketId`, `totalItemCount`, and `uniqueProductCount` are always present.
 *
 * @param basket - Basket to snapshot.
 * @returns Default basket snapshot for cookie persistence.
 *
 * @example
 * ```ts
 * const snapshot = defaultCreateSnapshot(basket);
 * ```
 */
export const defaultCreateSnapshot = (basket: Basket): BasketSnapshot => ({
    basketId: basket.basketId ?? '',
    totalItemCount: Number(
        (basket.productItems ?? []).reduce((sum, item) => sum + (item.quantity ?? 1), 0).toFixed(12)
    ),
    uniqueProductCount: (basket.productItems ?? []).length,
    // ISO-8601 timestamps are pure ASCII, keeping the cookie decoder's ASCII-only shortcut valid.
    lastModified: basket.lastModified ?? '',
});

/**
 * Create a cookie-safe basket snapshot with required defaults.
 *
 * Merges custom snapshot fields (if provided) with the default snapshot and
 * ensures `basketId`, `totalItemCount`, and `uniqueProductCount` are always present from the default.
 *
 * @param basket - Basket to snapshot.
 * @param options - Optional snapshot customization options.
 * @returns Basket snapshot safe for cookie persistence.
 *
 * @example
 * ```ts
 * const snapshot = createSnapshot(basket);
 * // { basketId: 'b1', totalItemCount: 2, uniqueProductCount: 2 }
 * ```
 *
 * @example
 * ```ts
 * const snapshot = createSnapshot(basket, {
 *   calculateSnapshot: (b) => ({
 *     hasPickupItems: Boolean(b.productItems?.some((item) => item.shipmentId)),
 *   }),
 * });
 * // { basketId: 'b1', totalItemCount: 2, uniqueProductCount: 2, hasPickupItems: true }
 * ```
 */
const createSnapshot = (basket: Basket, options?: BasketSnapshotOptions): BasketSnapshot => {
    const defaultSnapshot = defaultCreateSnapshot(basket);
    const customSnapshot = options?.calculateSnapshot?.(basket);
    const customSnapshotObject = customSnapshot && typeof customSnapshot === 'object' ? customSnapshot : {};

    return {
        ...customSnapshotObject,
        ...defaultSnapshot,
    };
};

/**
 * Create a basket resource for request context storage.
 *
 * @param snapshot - Basket snapshot derived from cookie or basket data
 * @param value - Hydrated basket, when available
 * @param hydrated - Whether the basket has been loaded
 * @param error - Error from hydration attempts, when applicable
 * @returns Basket resource wrapper
 *
 * @example
 * ```ts
 * const resource = createBasketResource(snapshot, basket, true);
 * context.set(basketResourceContext, resource);
 * ```
 */
const createBasketResource = (
    snapshot: BasketSnapshot | null,
    value?: Basket,
    hydrated = false,
    error: Error | null = null
): BasketResource => {
    return {
        snapshot,
        current: value ?? null,
        hydrated,
        error,
    };
};

async function reconcileBasketCurrency(
    context: Readonly<RouterContextProvider>,
    basket: Basket,
    currency: string,
    assisted = false
): Promise<Basket> {
    if (!currency || !basket.basketId || basket.currency === currency) return basket;
    try {
        return (
            await createApiClients(context).shopperBasketsV2.updateBasket({
                params: { path: { basketId: basket.basketId } },
                body: { currency },
            })
        ).data;
    } catch (error) {
        if (assisted && (error instanceof AuthTokenInvalidError || new NormalizedApiError(error).status === 401))
            throw error;
        getLogger(context).error('Basket: currency update failed, using original basket', {
            error,
            basketId: basket.basketId,
        });
        return basket;
    }
}

/**
 * Compute the basket cookie expiry date.
 *
 * Uses a configured duration when provided; otherwise uses `lastModified` with a "now" fallback.
 *
 * @param basket - Basket used to derive the expiry base time
 * @returns Expiry date for cookie serialization
 *
 * @example
 * ```ts
 * const expires = getBasketExpiryDate(basket, { userType: 'guest' });
 * ```
 */
const getBasketExpiryDate = (
    basket: ShopperBasketsV2.schemas['Basket'],
    options: {
        userType?: 'guest' | 'registered';
        cookieDurationRegistered?: number;
        cookieDurationGuest?: number;
    }
): Date => {
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
    const duration = options.userType === 'registered' ? options.cookieDurationRegistered : options.cookieDurationGuest;

    const lastModified = basket.lastModified;
    const ts = Date.parse(lastModified || new Date().toISOString());
    const base = Number.isNaN(ts) ? Date.now() : ts;

    if (typeof duration === 'number' && duration >= 0 && Number.isFinite(duration)) {
        return new Date(base + duration);
    }

    return new Date(base + SEVEN_DAYS_MS);
};

/**
 * How long an agent session trusts "this shopper has no basket". Long enough to cover one page load's burst of
 * requests, short enough that a basket created elsewhere is picked up on the next navigation.
 */
const NO_BASKET_MARKER_TTL_MS = 60_000;

/**
 * Creates a basket middleware factory with configurable behavior.
 *
 * Defaults are applied for mode, cookie name, and cookie durations.
 * - `mode: 'lazy' | 'eager'` controls whether the basket is hydrated before `next()`.
 * - `cookieDurationGuest` and `cookieDurationRegistered` are millisecond durations.
 * - Registered detection relies on `basket.customerInfo.customerNo` when a basket is present.
 * - `currency` is used when creating a new basket.
 * - `calculateBasketSnapshot` can add custom snapshot fields.
 *
 * @param config - Optional middleware configuration overrides
 * @returns Middleware function that manages basket cookie and context state
 *
 * @example
 * ```ts
 * // In root.tsx or server entry:
 * import createBasketMiddleware from '@/middlewares/basket.server';
 *
 * export const middleware = [
 *   appConfigMiddlewareServer,
 *   i18nextMiddleware,
 *   authMiddlewareServer,
 *   createBasketMiddleware({ mode: 'eager' }),
 * ];
 * ```
 */
export const createBasketMiddleware = (config: BasketMiddlewareConfig = {}): MiddlewareFunction<Response> => {
    const { mode, cookieName, cookieDurationRegistered, cookieDurationGuest, calculateBasketSnapshot } = {
        ...DEFAULT_BASKET_MIDDLEWARE_CONFIG,
        ...config,
    };
    const configCurrency = config.currency;

    return async ({ request, context }, next) => {
        const logger = getLogger(context);
        // Establish read-only policy before assisted discovery or configurable eager hydration.
        // Resource/data requests may include a site prefix and React Router's .data suffix.
        const backgroundRefresh = new URL(request.url).pathname
            .replace(/\.data$/, '')
            .replace(/\/$/, '')
            .endsWith(resourceRoutes.basketRefresh);

        const readOnlyResource = [
            backgroundRefresh,
            // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
            isStoreCartReviewRequest(request, getConfig(context).url?.prefix),
            // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
            isStoreChangeStatusRequest(request, getConfig(context).url?.prefix),
        ].some(Boolean);

        // Resolve currency: explicit config override → siteContext (set by site-context middleware)
        const currency = configCurrency ?? context.get(siteContext)?.currency ?? '';
        if (context.get(trustedAgentContext)?.lifecycleRoute) {
            context.set(basketResourceContext, createBasketResource(null));
            context.set(basketMetadataContext, {
                calculateSnapshot: calculateBasketSnapshot,
                currency,
                basketMarkedForDeletion: false,
            });
            return next();
        }
        let basket: Basket | undefined = undefined;
        let snapshot: BasketSnapshot | null = null;

        // Cookie defaults. NOTE: We bypass the encoding/decoding of the cookie value so that we can read these
        // values on the browser without need for specialized decoders.
        const cookieConfig = getCookieConfig(
            { httpOnly: false, encode: (value: string) => value, decode: (value: string) => value },
            context
        );

        // Create and parse cookie.
        const basketCookie = createCookie(cookieName, cookieConfig);
        const cookieHeader = request.headers.get('Cookie') || '';
        const assisted = context.get(trustedAgentContext)?.lifecycle.mode === 'active';
        const auth = assisted ? getAuth(context) : undefined;

        // Get the snapshot from the cookie. Run the parsed value through the shape validator so that a tampered or
        // malformed cookie can never reach loaders/SSR.
        const cookiePresent = cookieHeader.includes(`${cookieName}=`);
        const parsedFromCookie = cookieHeader ? await basketCookie.parse(cookieHeader) : null;
        snapshot = validateBasketSnapshot(parsedFromCookie);
        if (assisted && snapshot?.authContextVersion !== auth?.authGeneration) snapshot = null;
        // A shopper with no basket never gets a snapshot cookie, so without this marker every request in a page load
        // (document, data, and resource routes) would repeat the customer-baskets lookup.
        const noBasketCookie = createCookie(`${cookieName}_none`, {
            ...cookieConfig,
            httpOnly: true,
            maxAge: undefined,
        });
        let recordNoBasket = false;
        if (!readOnlyResource && assisted && !snapshot && auth?.customerId) {
            // Mutations always look up: the shopper may have created a basket elsewhere since the marker was set, and an
            // add-to-cart that skipped the lookup would create a second basket.
            const isRead = request.method === 'GET' || request.method === 'HEAD';
            const knownEmpty =
                isRead &&
                Boolean(auth.authGeneration) &&
                (await noBasketCookie.parse(cookieHeader)) === auth.authGeneration;
            if (!knownEmpty) {
                basket = await resolveRegisteredBasket(context, auth.customerId);
                if (basket) {
                    basket = await reconcileBasketCurrency(context, basket, currency, true);
                    snapshot = createSnapshot(basket, { calculateSnapshot: calculateBasketSnapshot });
                } else {
                    recordNoBasket = Boolean(auth.authGeneration);
                }
            }
        }
        logger.debug('Basket: middleware starting', { mode, hasSnapshot: !!snapshot });
        if (cookiePresent && !snapshot) {
            logger.debug('Basket: discarding malformed snapshot cookie', { cookieName });
        }

        // Build and set the basket in the context.
        context.set(basketResourceContext, createBasketResource(snapshot, basket));
        onAuthenticationChange(context, () => {
            const current = context.get(basketResourceContext);
            const metadata = context.get(basketMetadataContext);
            if (metadata) {
                context.set(basketMetadataContext, {
                    ...metadata,
                    lookupBasketId: metadata.basketMarkedForDeletion
                        ? undefined
                        : (current?.current?.basketId ?? current?.snapshot?.basketId ?? metadata.lookupBasketId),
                    retainedSnapshot: metadata.basketMarkedForDeletion
                        ? undefined
                        : (current?.snapshot ?? metadata.retainedSnapshot),
                });
            }
            context.set(basketResourceContext, createBasketResource(null, undefined, false, null));
        });
        context.set(basketMetadataContext, {
            calculateSnapshot: calculateBasketSnapshot,
            currency,
            basketMarkedForDeletion: Boolean(assisted && cookiePresent && !snapshot),
            skipSnapshotCookie: readOnlyResource,
            ...(assisted && { assisted: true, allowCreation: request.method !== 'GET' && request.method !== 'HEAD' }),
        });
        const basketMetadata = context.get(basketMetadataContext);
        if (basketMetadata) {
            basketMetadata.serializeSnapshot = (nextSnapshot, nextBasket) =>
                basketCookie.serialize(nextSnapshot ?? '', {
                    expires: nextBasket
                        ? getBasketExpiryDate(nextBasket, {
                              userType: nextBasket.customerInfo?.customerNo ? 'registered' : 'guest',
                              cookieDurationGuest,
                              cookieDurationRegistered,
                          })
                        : new Date(0),
                });
        }
        if (basket) updateBasketResource(context, basket);

        // If the mode is eager we'll load the basket into the context. WARNING: If mode is eager, as long as there is a
        // valid basket id, it will be fetched from the API. This will add a non-trivial amount to total request time.
        if (!readOnlyResource && mode === 'eager' && (!assisted || snapshot)) {
            logger.debug('Basket: eager mode, loading basket');
            await getBasket(context, { ensureBasket: true });
        }

        // Call the next middleware.
        const response = await next();
        // The refresh route deliberately returns cookie text in its body. Letting an obsolete
        // read emit Set-Cookie would regress the badge even when the client rejects the payload.
        if (context.get(basketMetadataContext)?.skipSnapshotCookie) return response;
        if (context.get(basketHandoffWarningContext)) {
            response.headers.append(
                'Set-Cookie',
                await createSiteCookie<string>(
                    'basket-handoff',
                    getCookieConfig({ httpOnly: false, maxAge: 60, path: '/' }, context),
                    context
                ).serialize('1')
            );
        }

        // Update basket reference as it could have been created/modified in other middleware or actions/loaders.
        basket = (await getBasket(context, { ensureBasket: false })).current ?? undefined;
        const snapshotHeader = context.get(deferBasketCookieContext) ? BASKET_COOKIE_RESPONSE_HEADER : 'Set-Cookie';

        // If we have a basket loaded, update the cookie.
        const metadata = context.get(basketMetadataContext);
        if (metadata?.basketMarkedForDeletion) {
            const expired = await basketCookie.serialize(
                { basketId: '', totalItemCount: 0, uniqueProductCount: 0, lastModified: '' },
                { expires: new Date(0) }
            );
            response.headers.append(snapshotHeader, expired);
            return response;
        }

        if (!basket && recordNoBasket && auth?.authGeneration) {
            response.headers.append(
                'Set-Cookie',
                await noBasketCookie.serialize(auth.authGeneration, {
                    expires: new Date(Date.now() + NO_BASKET_MARKER_TTL_MS),
                })
            );
        }

        if (basket) {
            // Guest baskets also have customerId, so use customerNo to identify registered shoppers.
            const isRegistered = Boolean(basket.customerInfo?.customerNo);
            const userType: 'guest' | 'registered' = isRegistered ? 'registered' : 'guest';
            const expires = getBasketExpiryDate(basket, {
                userType,
                cookieDurationGuest,
                cookieDurationRegistered,
            });
            const basketSnapshotCookieValue = createSnapshot(basket, { calculateSnapshot: calculateBasketSnapshot });
            if (assisted && auth?.authGeneration) basketSnapshotCookieValue.authContextVersion = auth.authGeneration;

            response.headers.append(
                snapshotHeader,
                await basketCookie.serialize(basketSnapshotCookieValue, { expires })
            );
        }

        return response;
    };
};

/**
 * Get the basket resource for this request, fetching and caching it when needed.
 *
 * Differs from the old client helper: there is no localStorage fallback and no creation.
 *
 * @param context - React Router request context
 * @param options - Options to control basket hydration
 * @returns The basket resource for this request
 * @throws BasketContextError when middleware has not initialized context
 *
 * @example
 * ```ts
 * const basketResource = await getBasket(context, { ensureBasket: true });
 * const basket = basketResource.current;
 * ```
 */
export const getBasket = async (
    context: Readonly<RouterContextProvider>,
    options: { ensureBasket?: boolean | 'read' } = { ensureBasket: true }
): Promise<BasketResource> => {
    const basketResource = context.get(basketResourceContext);
    const { ensureBasket = true } = options;
    if (context.get(uncertainBasketHandoffContext) && basketResource) return basketResource;

    if (!basketResource) {
        throw new BasketContextError();
    }

    const logger = getLogger(context);

    // If the basket is already loaded, or hydration isn't requested, return the resource.
    if (basketResource.current || !ensureBasket) {
        logger.debug('Basket: already loaded or hydration not requested');
        return basketResource;
    }

    // If there's no existing basket ID, but read hydration is requested, skip and return the resource.
    const metadata = context.get(basketMetadataContext);
    const basketId = basketResource.snapshot?.basketId ?? metadata?.lookupBasketId;
    if (ensureBasket === 'read' && !basketId) {
        logger.debug('Basket: hydration skipped, no existing basket ID');
        return basketResource;
    }

    if (!basketId && metadata?.assisted && !metadata.allowCreation) return basketResource;
    const currency = metadata?.currency ?? context.get(siteContext)?.currency ?? '';
    const calculateBasketSnapshot = metadata?.calculateSnapshot;
    logger.debug('Basket: hydration starting', { hasExistingBasketId: Boolean(basketId) });

    try {
        let basket: Basket | null = null;
        const clients = createApiClients(context);
        // Expand approaching-discount data on the shared basket fetch so every surface can render the
        // banner without an extra round-trip. `expand` is only valid on getBasket, not mutations, so
        // their responses are down-shaped — the provider's shape-aware dedup tie-break (useBasketUpdater
        // in providers/basket.tsx) keeps the expanded read from being deduped away; extend it if you add
        // another expand-gated field a surface reads post-mutation.
        const expandApproachingDiscounts: 'approaching_discounts'[] = ['approaching_discounts'];
        if (metadata?.assisted && basketId) {
            ({ data: basket } = await clients.shopperBasketsV2.getBasket({
                params: { path: { basketId: basketId as string }, query: { expand: expandApproachingDiscounts } },
            }));
        } else if (ensureBasket === 'read') {
            ({ data: basket } = await clients.shopperBasketsV2
                .getBasket({
                    params: {
                        path: { basketId: basketId as string },
                        query: { expand: expandApproachingDiscounts },
                    },
                })
                .catch(async () => ({
                    data: await clients.basket.getOrCreateBasket({
                        params: { path: { basketId }, query: { expand: expandApproachingDiscounts } },
                        body: { currency },
                    }),
                })));
        } else {
            basket = await clients.basket.getOrCreateBasket({
                params: { path: { basketId }, query: { expand: expandApproachingDiscounts } },
                body: { currency },
            });
        }

        basket = await reconcileBasketCurrency(context, basket, currency, metadata?.assisted);

        const nextSnapshot = createSnapshot(basket, { calculateSnapshot: calculateBasketSnapshot });
        context.set(basketResourceContext, createBasketResource(nextSnapshot, basket, true, null));
        // Parallel loaders or in-request retries can recover after an earlier hydration call flipped
        // basketMarkedForDeletion. Clear it on success so the response phase serializes the fresh
        // snapshot instead of expiring a cookie for a basket that is now hydrated and valid.
        const successMetadata = context.get(basketMetadataContext);
        if (successMetadata) {
            context.set(basketMetadataContext, {
                ...successMetadata,
                basketMarkedForDeletion: false,
                lookupBasketId: undefined,
                retainedSnapshot: undefined,
            });
        }
        logger.debug('Basket: hydration succeeded');
        return context.get(basketResourceContext) as BasketResource;
    } catch (err) {
        if (metadata?.assisted && (err instanceof AuthTokenInvalidError || new NormalizedApiError(err).status === 401))
            throw err;
        const normalizedError = new NormalizedApiError(err);
        logger.error('Basket: hydration failed', { error: err });
        // getOrCreateBasket already self-heals 404/400 from the read path, so most errors that bubble
        // here are transient (5xx, network, auth) — those must NOT clear the cookie or the basket is
        // lost on every blip. Only treat the basket as missing when the status genuinely indicates
        // it is no longer in SCAPI.
        const isBasketMissing = isMissingBasketStatus(normalizedError.status);
        context.set(
            basketResourceContext,
            createBasketResource(isBasketMissing ? null : basketResource.snapshot, undefined, true, normalizedError)
        );
        if (isBasketMissing) {
            logger.warn('Basket: snapshot cookie expired due to missing basket id', {
                status: normalizedError.status,
                basketId,
            });
            // Flip the deletion flag so the middleware response phase serializes an expired Set-Cookie
            // and the cart badge can't keep displaying a stale count on subsequent requests. Don't call
            // destroyBasket() — that clobbers the error resource the route-level <Await errorElement>
            // boundaries surface to the user.
            const errorMetadata = context.get(basketMetadataContext);
            if (errorMetadata) {
                context.set(basketMetadataContext, { ...errorMetadata, basketMarkedForDeletion: true });
            }
        }
        throw normalizedError;
    }
};

/**
 * Read an existing basket without creation, currency updates, or automatic snapshot cookie writes.
 * SCAPI authorizes the cookie's basket hint with the request's current credentials.
 */
export async function refreshBasket(context: Readonly<RouterContextProvider>): Promise<BasketRefreshResult> {
    const metadata = context.get(basketMetadataContext);
    if (!metadata?.serializeSnapshot) throw new BasketContextError();
    metadata.skipSnapshotCookie = true;
    if (context.get(uncertainBasketHandoffContext)) return { success: false };
    const basketId = context.get(basketResourceContext)?.snapshot?.basketId;
    if (!basketId) return { success: true, basketId: null, basket: null, snapshot: null, cookie: null };

    let basket: Basket | undefined;
    try {
        ({ data: basket } = await createApiClients(context).shopperBasketsV2.getBasket({
            params: { path: { basketId }, query: { expand: ['approaching_discounts'] } },
        }));
        if (basket?.basketId !== basketId) return { success: false };
    } catch (error) {
        const status = new NormalizedApiError(error).status;
        if (status !== 404 && status !== 410) {
            getLogger(context).debug('Basket: background refresh failed', { status });
            return { success: false };
        }
    }
    // An authentication transition invalidates the request resource while the read is pending.
    if (context.get(basketResourceContext)?.snapshot?.basketId !== basketId) return { success: false };
    const snapshot = basket ? createSnapshot(basket, { calculateSnapshot: metadata.calculateSnapshot }) : null;
    if (snapshot && metadata.assisted) snapshot.authContextVersion = getAuth(context)?.authGeneration;
    return {
        success: true,
        basketId,
        basket: basket ?? null,
        snapshot,
        cookie: await metadata.serializeSnapshot(snapshot, basket),
    };
}

/**
 * Returns the cached basket snapshot for the current request.
 *
 * This provides a synchronous way to access the most recent basket state
 * without triggering any additional fetch or async work.
 *
 * @param context - Router context containing the basket resource.
 * @returns The current basket snapshot, or null when unavailable.
 */
export const getBasketSnapshot = (context: Readonly<RouterContextProvider>): BasketSnapshot | null => {
    const basketResource = context.get(basketResourceContext);
    return basketResource?.snapshot ?? null;
};

/**
 * Resolve the basket id from snapshot or by fetching the basket if needed.
 *
 * @param context - React Router request context
 * @returns Basket id or null when unavailable
 *
 * @example
 * ```ts
 * const basketId = await ensureBasketId(context);
 * ```
 */
export const ensureBasketId = async (context: Readonly<RouterContextProvider>): Promise<string | null> => {
    const basketResource = context.get(basketResourceContext);

    if (!basketResource) {
        throw new BasketContextError();
    }

    const snapshot = basketResource.snapshot;
    const hydratedResource = await getBasket(context);
    return hydratedResource.current?.basketId ?? snapshot?.basketId ?? null;
};

/**
 * Update the basket in the request-scoped context.
 *
 * @param context - React Router request context
 * @param updater - New basket or updater function
 * @returns void
 *
 * @example
 * ```ts
 * updateBasketResource(context, (current) => ({
 *   ...current,
 *   totalItemCount: (current?.totalItemCount ?? 0) + 1,
 * }));
 * ```
 */
export const updateBasketResource = (
    context: Readonly<RouterContextProvider>,
    updater: Basket | ((basket: Basket | undefined) => Basket)
): void => {
    const current = context.get(basketResourceContext);
    const currentValue = current?.current;
    const calculateBasketSnapshot = context.get(basketMetadataContext)?.calculateSnapshot;
    const nextValue =
        typeof updater === 'function' ? (updater as (b?: Basket) => Basket)(currentValue ?? undefined) : updater;
    const snapshot = createSnapshot(nextValue, { calculateSnapshot: calculateBasketSnapshot });

    context.set(basketResourceContext, createBasketResource(snapshot, nextValue, true, null));
    const metadata = context.get(basketMetadataContext);
    if (metadata?.basketMarkedForDeletion)
        context.set(basketMetadataContext, { ...metadata, basketMarkedForDeletion: false });
};

/**
 * Clear the basket from the request-scoped context and mark the basket for deletion.
 * This will cause the cookie to be deleted as the middleware processes the response.
 *
 * @param context - React Router request context
 * @returns void
 *
 * @example
 * ```ts
 * destroyBasket(context);
 * ```
 */
export const destroyBasket = (context: Readonly<RouterContextProvider>): void => {
    context.set(basketResourceContext, createBasketResource(null, undefined, false, null));
    const metadata = context.get(basketMetadataContext);
    context.set(basketMetadataContext, {
        ...metadata,
        calculateSnapshot: metadata?.calculateSnapshot,
        currency: metadata?.currency ?? context.get(siteContext)?.currency ?? '',
        basketMarkedForDeletion: true,
    });
};

export default createBasketMiddleware;

/**
 * Restore the guest snapshot retired by an authentication change when the basket handoff could not be verified, so
 * the guest basket stays visible (and its cookie retained) until ownership is established.
 */
export const restoreRetainedBasketSnapshot = (context: Readonly<RouterContextProvider>): void => {
    const retained = context.get(basketMetadataContext)?.retainedSnapshot;
    if (retained) context.set(basketResourceContext, createBasketResource(retained, undefined));
};
