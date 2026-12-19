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

import { useLayoutEffect, useRef } from 'react';
import { useMatches, useRevalidator } from 'react-router';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import {
    resolveLocaleDetectionConfig,
    resolveSiteDetectionConfig,
    useSite,
} from '@salesforce/storefront-next-runtime/site-context';
import { useBasketSnapshot, useBasketUpdater } from '@/providers/basket';
import { resourceRoutes } from '@/route-paths';
import { getBasePath } from '@/lib/utils';
import { createLogger } from '@/lib/logger';
import { BASKET_COOKIE_RESPONSE_HEADER, parseBasketCookie } from '@/lib/basket/cookie';
import {
    CART_ACTION_EVENT,
    CART_CHANGED_EVENT,
    CART_CHECK_REQUIRED,
    CART_SESSION_CHANGED,
    CART_UNAVAILABLE,
    CART_TIMEOUT_MS,
    CART_UPDATE_EVENT,
    parseCartAction,
    mapBasketToWidgetCart,
    normalizeCouponCode,
    type CartAction,
    type CartResourceResult,
    type DirectCartState,
    type WidgetCart,
    type WidgetCartResult,
} from '@/lib/cimulate/cart';
import { createCartProductCache } from './cimulate-cart-products';
import type { CimulateIdentitySnapshot } from './cimulate-conversation';

const logger = createLogger();

// The widget and its writes outlive this component when a merchant hides it on some routes.
let queue: Promise<unknown> = Promise.resolve();
let pendingWrite = false;
const readRequiredInDocument = new Map<string, boolean>();

const recoveryStorageKey = (shopper: string) => `sfnext:shopper-agent:cart-read:${shopper}`;

function cartReadRequired(shopper: string): boolean {
    if (readRequiredInDocument.get(shopper)) return true;
    try {
        return window.sessionStorage.getItem(recoveryStorageKey(shopper)) === '1';
    } catch {
        // A fresh document cannot rule out a previous write when tab storage is blocked.
        return readRequiredInDocument.get(shopper) ?? true;
    }
}

function setCartReadRequired(shopper: string, required: boolean): void {
    readRequiredInDocument.set(shopper, required);
    // Locale switching reloads the document. Keep the marker for this tab, including while a write is in flight.
    try {
        if (required) window.sessionStorage.setItem(recoveryStorageKey(shopper), '1');
        else {
            window.sessionStorage.removeItem(recoveryStorageKey(shopper));
            readRequiredInDocument.delete(shopper);
        }
    } catch {
        // The in-memory guard still covers this document when storage is unavailable.
    }
}

async function withinDeadline<T>(operation: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            operation,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(CART_UNAVAILABLE)), CART_TIMEOUT_MS);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

async function requestCart(
    url: string,
    payload: CartAction & { scope: string; session?: string; remainingMs?: number },
    signal?: AbortSignal
) {
    const response = await fetch(url, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
        // Session recovery can send a redirect. Never follow it as a cart mutation.
        redirect: 'error',
    });
    const result = (await response.json()) as CartResourceResult;
    if (response.status >= 500 && (result.ok || result.writeNotStarted !== true)) throw new Error(CART_UNAVAILABLE);
    if (result.ok !== response.ok) throw new Error(CART_UNAVAILABLE);
    return { result, snapshotCookie: response.headers.get(BASKET_COOKIE_RESPONSE_HEADER) };
}

function pushCart(cart: WidgetCart): void {
    try {
        window.CimulateMessaging?.eventHandlers?.cart?.update?.(cart);
    } catch (error) {
        logger.warn('Shopper Agent cart update failed', { error });
    }
}

const fail = (error: string): WidgetCartResult => ({ ok: false, error });

function snapshotVersion(snapshot?: { basketId?: string; lastModified?: string; totalItemCount?: number } | null) {
    return JSON.stringify(
        snapshot?.basketId ? [snapshot.basketId, snapshot.lastModified ?? '', snapshot.totalItemCount] : []
    );
}

export function CimulateCart({ identity, direct = true }: { identity?: CimulateIdentitySnapshot; direct?: boolean }) {
    const { site, locale, currency } = useSite();
    const config = useConfig();
    const siteKey = resolveSiteDetectionConfig(config.siteDetectionConfig).lookupQuerystring;
    const localeKey = resolveLocaleDetectionConfig(config.localeDetectionConfig).lookupQuerystring;
    const scope = JSON.stringify([site.id, locale.id, currency]);
    // Resource routes have no locale prefix. Send the detection hints for stores that use query-based routing.
    const query =
        siteKey && localeKey && siteKey !== localeKey
            ? `?${new URLSearchParams({ [siteKey]: site.id, [localeKey]: locale.id })}`
            : '';
    const url = `${getBasePath()}${resourceRoutes.cimulateCart}${query}`;
    const shopper = JSON.stringify([
        identity?.userType,
        identity?.customerId,
        identity?.usid,
        identity?.authContextVersion,
    ]);
    const snapshot = useBasketSnapshot();
    const updateBasket = useBasketUpdater();
    const { revalidate } = useRevalidator();
    const onCartPage = useMatches().some(({ id }) => id === 'routes/_app.cart' || id === 'routes/_checkout.checkout');
    const version = snapshotVersion(snapshot);
    const current = useRef({ version, updateBasket, revalidate, onCartPage });
    const refresh = useRef<(() => void) | undefined>(undefined);
    const published = useRef(version);

    useLayoutEffect(() => {
        current.current = { version, updateBasket, revalidate, onCartPage };
    }, [version, updateBasket, revalidate, onCartPage]);

    useLayoutEffect(() => {
        let active = true;
        let refreshQueued = false;
        let session: string | undefined;
        let recoveryKey: string | undefined;
        let readController: AbortController | undefined;
        let publishedCart: string | undefined;
        let revision = 0;
        let deliveredRevision = -1;
        let pendingActions = 0;
        let deferred: { revision: number; cart: WidgetCart } | undefined;
        let latestState: DirectCartState | undefined;
        let allowDecoration = false;
        const catalogController = new AbortController();
        const pushChanged = (cart: WidgetCart) => {
            const serialized = JSON.stringify(cart);
            if (serialized !== publishedCart) pushCart(cart);
            publishedCart = serialized;
        };
        const products = createCartProductCache(query, currency, catalogController.signal, () => {
            const scheduled = queue;
            void scheduled.then(() =>
                setTimeout(() => {
                    if (
                        active &&
                        queue === scheduled &&
                        !pendingActions &&
                        allowDecoration &&
                        latestState &&
                        !cartReadRequired(latestState.recoveryKey)
                    ) {
                        pushChanged(widgetCart(latestState));
                    }
                }, 0)
            );
        });
        const widgetCart = (state: DirectCartState) => {
            const ids = state.cart.items.flatMap((item) => (item.productId ? [item.productId] : []));
            const catalog = products(ids);
            return catalog.size
                ? mapBasketToWidgetCart(state.basket, state.cart.checkoutButtonUrl, catalog)
                : state.cart;
        };
        published.current = current.current.version;
        const emptyCart = mapBasketToWidgetCart(null, '');

        const run = (operation: CartAction, explicit: boolean): Promise<WidgetCartResult> => {
            // Capture the authority at the click. A queued edit must not pick up a newer shopper's session.
            const requestedSession = session;
            const expiresAt = explicit ? performance.now() + CART_TIMEOUT_MS : Infinity;
            let expired = false;
            let sentRecoveryKey: string | undefined;
            let controller: AbortController | undefined;

            const execute = async (): Promise<WidgetCartResult> => {
                if (!explicit) refreshQueued = false;
                if (!active) return fail(CART_SESSION_CHANGED);
                if (!explicit && deliveredRevision === revision) return fail(CART_UNAVAILABLE);
                if (expired || performance.now() >= expiresAt) return fail(CART_UNAVAILABLE);

                const writing = operation.action !== 'get';
                if (pendingWrite) return fail(CART_CHECK_REQUIRED);
                const writeSession = requestedSession ?? session;
                controller = writing ? undefined : new AbortController();
                let readRevision = revision;
                let startingSnapshot = snapshotVersion(parseBasketCookie(document.cookie));
                if (writing) {
                    if (!writeSession || writeSession !== session || !recoveryKey) return fail(CART_SESSION_CHANGED);
                    if (cartReadRequired(recoveryKey)) return fail(CART_CHECK_REQUIRED);
                    pendingWrite = true;
                    sentRecoveryKey = recoveryKey;
                    setCartReadRequired(recoveryKey, true);
                } else {
                    readController = controller;
                }
                let response = await requestCart(
                    url,
                    {
                        ...operation,
                        scope,
                        session: writeSession,
                        remainingMs: writing ? expiresAt - performance.now() : undefined,
                    },
                    controller?.signal
                ).finally(() => {
                    if (writing) pendingWrite = false;
                    if (readController === controller) readController = undefined;
                });
                if (expired || performance.now() >= expiresAt) throw new Error(CART_UNAVAILABLE);
                if (!active) return fail(CART_SESSION_CHANGED);
                const outcome = response.result;
                // A concurrent storefront or agent event can invalidate a confirmed write's readback.
                // Reconcile with reads only, keeping the original mutation outcome and click deadline.
                while (response.result.state) {
                    const { snapshotCookie } = response;
                    const latest = parseBasketCookie(document.cookie);
                    const incoming = snapshotCookie ? parseBasketCookie(snapshotCookie) : null;
                    const cookieChanged = snapshotVersion(latest) !== startingSnapshot;
                    const staleCookie =
                        snapshotCookie &&
                        ((latest &&
                            incoming &&
                            latest.basketId === incoming.basketId &&
                            latest.lastModified > incoming.lastModified) ||
                            (cookieChanged && latest?.basketId !== incoming?.basketId));
                    if (readRevision === revision && !staleCookie) break;
                    if (!explicit) {
                        if (staleCookie && cookieChanged && readRevision === revision) onRefresh();
                        return fail(CART_UNAVAILABLE);
                    }
                    if (staleCookie && !cookieChanged && readRevision === revision) {
                        return fail(writing ? CART_CHECK_REQUIRED : CART_UNAVAILABLE);
                    }
                    readRevision = revision;
                    startingSnapshot = snapshotVersion(latest);
                    controller = new AbortController();
                    readController = controller;
                    response = await requestCart(
                        url,
                        { action: 'get', scope, session: writeSession },
                        controller.signal
                    );
                    if (!active) return fail(CART_SESSION_CHANGED);
                    if (expired || performance.now() >= expiresAt) throw new Error(CART_UNAVAILABLE);
                    if (response.result.state && response.result.state.session !== outcome.state?.session) {
                        return fail(CART_SESSION_CHANGED);
                    }
                }
                const { result, snapshotCookie } = response;
                const state = result.state;
                if (!state) {
                    if (!outcome.ok && sentRecoveryKey) setCartReadRequired(sentRecoveryKey, false);
                    return fail(!outcome.ok ? outcome.error : writing ? CART_CHECK_REQUIRED : CART_UNAVAILABLE);
                }
                const couponLost =
                    operation.action === 'coupon' &&
                    outcome.ok &&
                    !state.cart.couponsApplied.some(
                        (coupon) => normalizeCouponCode(coupon.code) === normalizeCouponCode(operation.code)
                    );
                if (session && state.session !== session) {
                    if (direct && !pendingActions) pushCart(emptyCart);
                    publishedCart = undefined;
                    deferred = undefined;
                }
                session = state.session;
                recoveryKey = state.recoveryKey;
                const basket = state.basket;
                if (sentRecoveryKey) setCartReadRequired(sentRecoveryKey, false);
                else if (explicit && result.ok) setCartReadRequired(recoveryKey, false);
                if (snapshotCookie) document.cookie = snapshotCookie;
                const nextVersion = snapshotVersion(
                    basket && {
                        basketId: basket.basketId,
                        lastModified: basket.lastModified,
                        totalItemCount: (basket.productItems ?? []).reduce(
                            (sum, item) => sum + (item.quantity ?? 1),
                            0
                        ),
                    }
                );
                published.current = nextVersion;
                const changed = current.current.version !== nextVersion;
                current.current.updateBasket(basket ?? undefined);
                let cart = state.cart;
                if (direct) {
                    latestState = state;
                    cart = widgetCart(state);
                    if (pendingActions) deferred = { revision, cart };
                    if (explicit) {
                        publishedCart = JSON.stringify(cart);
                        deliveredRevision = revision;
                    } else if (!pendingActions && publishedCart !== JSON.stringify(cart)) {
                        pushChanged(cart);
                        allowDecoration = true;
                    }
                    if (explicit) allowDecoration = outcome.ok && !couponLost;
                }
                if ((writing || changed) && current.current.onCartPage) void current.current.revalidate();
                if (couponLost)
                    return {
                        ok: false,
                        cart,
                        error: 'This coupon code could not be applied. Check the code and try again.',
                    };
                return outcome.ok ? { ok: true, cart } : { ok: false, error: outcome.error, cart };
            };

            const previous = queue;
            const result = (
                explicit ? withinDeadline(previous.then(execute)) : previous.then(() => withinDeadline(execute()))
            ).catch(() => {
                expired = true;
                controller?.abort();
                return fail(sentRecoveryKey ? CART_CHECK_REQUIRED : CART_UNAVAILABLE);
            });
            // An expired queued click must still wait its turn before its successor can run.
            queue = previous.then(() => result);
            return result;
        };

        const onAction = (event: Event) => {
            const detail = (event as CustomEvent<{ respond?: (result: WidgetCartResult) => void }>).detail;
            const respond = detail?.respond;
            if (typeof respond !== 'function') return;
            const operation = parseCartAction(detail);
            if (!operation) {
                respond(fail('Invalid cart action.'));
                return;
            }
            pendingActions++;
            void run(operation, true).then((result) => {
                pendingActions--;
                const held = deferred;
                if (!pendingActions) deferred = undefined;
                if (!result.ok) allowDecoration = false;
                if (active && !result.cart && held?.revision === revision) {
                    publishedCart = JSON.stringify(held.cart);
                    deliveredRevision = revision;
                    respond({ ...result, cart: held.cart });
                } else respond(result);
            });
        };
        const onRefresh = () => {
            revision++;
            if (refreshQueued) return;
            refreshQueued = true;
            void run({ action: 'get' }, false).catch(() => undefined);
        };

        if (direct) {
            refresh.current = onRefresh;
            window.addEventListener(CART_ACTION_EVENT, onAction);
            window.addEventListener(CART_CHANGED_EVENT, onRefresh);
            onRefresh();
        }
        window.addEventListener(CART_UPDATE_EVENT, onRefresh);
        return () => {
            active = false;
            readController?.abort();
            catalogController.abort();
            refresh.current = undefined;
            window.removeEventListener(CART_ACTION_EVENT, onAction);
            window.removeEventListener(CART_UPDATE_EVENT, onRefresh);
            window.removeEventListener(CART_CHANGED_EVENT, onRefresh);
            if (direct) pushCart(emptyCart);
        };
    }, [scope, shopper, url, query, currency, direct]);

    useLayoutEffect(() => {
        if (version !== published.current) refresh.current?.();
    }, [version]);

    return null;
}
