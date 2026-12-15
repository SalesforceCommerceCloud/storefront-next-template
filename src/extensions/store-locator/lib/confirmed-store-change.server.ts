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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { stableHash as hash } from '@/lib/stable-hash.server';
import type { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { readNativeStoreCartState, readStoreCartAssessment } from '@/lib/cart/store-cart/assessment.server';
import { createShopperContextHelpers, type ShopperBasketsV2, type NativeShopperContext } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { getAuth } from '@/middlewares/auth.server';
import { getSessionCustomerId } from '@/lib/auth/session-customer-id.server';
import { performanceTimerContext, type PerformanceTimer } from '@/middlewares/performance-metrics';
import { updateBasketResource, getBasket, basketMetadataContext } from '@/middlewares/basket.server';
import {
    isStoreCartFulfillmentMode,
    resolveConfirmedStoreChangePolicy,
} from '@/lib/shopper-context/store-change-policy';
import { StoreSelectionError } from '@/extensions/store-locator/lib/store-selection-error';
import {
    validateSelectedStore,
    prepareConfirmedStoreMetadata,
    readVerifiedStoreCartContext,
    publishConfirmedStoreSelection,
    STORE_SELECTION_QUALIFIER,
    shoppingContext,
} from '@/extensions/store-locator/lib/store-selection.server';
import { toPublicShoppingContext } from '@/extensions/store-locator/lib/public-selection';
import type { SelectedStoreInfo } from '@/extensions/store-locator/stores/store-locator-store';
import type { CompletedStoreChange } from '@/extensions/store-locator/lib/store-change';
import { isBasketAssignedToStore, type InventoryLine } from '@/lib/cart/local-inventory';
import type { LocalInventoryContext } from '@/lib/product/local-inventory.server';

import { prepareStoreChangePaymentReset } from '@/lib/cart/store-change-payment.server';

type Context = Readonly<RouterContextProvider>;
export const isStoreChangeOperationId = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
export function getConfirmedStoreChangeConfig(context: Context, currency = context.get(siteContext)?.currency) {
    let config;
    try {
        config = getConfig(context);
    } catch {
        return null;
    }
    return resolveConfirmedStoreChangePolicy(config, currency);
}
function services(context: Context, signal?: AbortSignal) {
    const clients = createApiClients(context, { readCache: 'bypass' });

    const scope = () => {
        const auth = getAuth(context),
            siteId = context.get(siteContext)?.site.id;
        const customerId = getSessionCustomerId(context, clients);
        if (!siteId || !customerId || !auth.usid || !['guest', 'registered'].includes(auth.userType ?? ''))
            throw new StoreSelectionError('STORE_CONTEXT_AUTH_REQUIRED', 401);
        return { siteId, customerId, usid: auth.usid, userType: auth.userType ?? '', authMode: auth.authMode };
    };
    const identity = hash([getConfig(context).commerce.api.organizationId, scope()]);
    let timer: PerformanceTimer | undefined;
    try {
        timer = context.get(performanceTimerContext);
    } catch {
        /* Instrumentation is optional for callers outside the request middleware. */
    }
    const measure = async <T>(phase: string, work: () => Promise<T>): Promise<T> => {
        const name = `storeChange.${phase}`;
        timer?.mark(name, 'start');
        try {
            return await work();
        } finally {
            timer?.mark(name, 'end');
        }
    };
    const read = async (readSignal = signal) => {
        readSignal?.throwIfAborted();
        if (hash([getConfig(context).commerce.api.organizationId, scope()]) !== identity)
            throw new StoreCartError('STORE_CART_STALE', 409);
        const resource = await getBasket(context, { ensureBasket: false });
        const basketId =
            resource.current?.basketId ??
            resource.snapshot?.basketId ??
            context.get(basketMetadataContext)?.lookupBasketId;
        return measure('nativeState', () =>
            readNativeStoreCartState({ clients, readIdentity: scope, basketId, signal: readSignal })
        );
    };
    return { scope, identity, clients, read, measure };
}
function eligibility(native: NativeShopperContext | null, ownedKeys: string[]) {
    const { assignmentQualifiers = {}, customQualifiers = {}, ...rest } = native ?? {};
    return hash({
        ...rest,
        assignmentQualifiers: Object.fromEntries(
            Object.entries(assignmentQualifiers).filter(([key]) => !ownedKeys.includes(key))
        ),
        customQualifiers: Object.fromEntries(
            Object.entries(customQualifiers).filter(([key]) => key !== STORE_SELECTION_QUALIFIER)
        ),
    });
}
/** Request-local orchestration. Current selection is native state, not a persisted mutation plan. */
export async function applyConfirmedStoreChange(
    request: Request,
    context: Context,
    input: {
        operationId: string;
        candidate?: SelectedStoreInfo;
        expectedRevision?: string;
        paymentResetConfirmed?: boolean;
        paymentResetVersion?: string;
        /** Called immediately before a native mutation can be dispatched. */
        onWriteAttempt?: () => void;
    }
) {
    if (!getConfirmedStoreChangeConfig(context))
        throw new StoreSelectionError('STORE_CHANGE_WRITE_PROTECTION_UNAVAILABLE', 503);
    if (!isStoreChangeOperationId(input.operationId)) throw new StoreSelectionError('INVALID_OPERATION_ID', 400);
    if (!input.candidate?.fulfillmentMode) throw new StoreSelectionError('FULFILLMENT_MODE_REQUIRED', 400);
    const api = services(context, request.signal),
        before = await api.read();
    if (!getConfirmedStoreChangeConfig(context, before.basket?.currency))
        throw new StoreSelectionError('STORE_CHANGE_CURRENCY_UNSUPPORTED', 409);
    const previousRaw = before.nativeContext?.customQualifiers?.[STORE_SELECTION_QUALIFIER];
    let revision: string | undefined;
    try {
        revision =
            typeof previousRaw === 'string' ? (JSON.parse(previousRaw) as { revision?: string }).revision : undefined;
    } catch {
        /* Fresh observation consent may replace invalid old metadata explicitly. */
    }
    if (!input.expectedRevision || ![revision, before.version].includes(input.expectedRevision))
        throw new StoreCartError('STORE_CART_STALE', 409);
    const candidate = await validateSelectedStore(context, input.candidate, {
        readCache: 'bypass',
        signal: request.signal,
    });
    const mapping =
        getConfig(context).features.shopperContext.storeSelection?.storesBySite[api.scope().siteId]?.[candidate.id];
    if (
        !isStoreCartFulfillmentMode(candidate.fulfillmentMode) ||
        !mapping ||
        mapping.inventoryId !== candidate.inventoryId ||
        !candidate.inventoryId ||
        !getConfig(context).features.localInventory?.inventoryListsBySite?.[api.scope().siteId]?.includes(
            candidate.inventoryId
        )
    )
        throw new StoreSelectionError('STORE_CHANGE_CONFIGURATION_REQUIRED', 503);
    const inventoryId = candidate.inventoryId;
    const fulfillmentMode = candidate.fulfillmentMode;
    const basket = before.basket;
    if (!basket) throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    const resetPayment = await prepareStoreChangePaymentReset(context, {
        basket,
        version: before.version,
        candidate,
        confirmed: input.paymentResetConfirmed,
        reviewedVersion: input.paymentResetVersion,
        onWriteAttempt: input.onWriteAttempt,
        signal: request.signal,
    });
    // Load mutation machinery at the explicit write boundary, outside selection/stock read initialization.
    const { prepareWholeBasketFulfillment, applyFulfillmentAssignments } = await import(
        '@/lib/cart/fulfillment-change.server'
    );
    // Resolve groups, methods, stock and unsupported shapes BEFORE changing global qualification.
    const plan = await api.measure('preflight', () =>
        prepareWholeBasketFulfillment(context, {
            basket,
            candidate: { ...candidate, fulfillmentMode },
            operationId: input.operationId,
            signal: request.signal,
            allowPaymentReset: !!resetPayment,
        })
    );
    const fresh = await api.read();
    if (fresh.version !== before.version) throw new StoreCartError('STORE_CART_STALE', 409);
    const record = prepareConfirmedStoreMetadata(context, candidate, input.operationId);
    const expectedEligibility = eligibility(before.nativeContext, Object.keys(mapping.assignmentQualifiers));
    const verifyState = async (signal = request.signal) => {
        const actual = await api.read(signal);
        if (
            eligibility(actual.nativeContext, Object.keys(mapping.assignmentQualifiers)) !== expectedEligibility ||
            actual.nativeContext?.customQualifiers?.[STORE_SELECTION_QUALIFIER] !== record ||
            Object.entries(mapping.assignmentQualifiers).some(
                ([key, value]) => actual.nativeContext?.assignmentQualifiers?.[key] !== value
            )
        )
            throw new StoreCartError('STORE_CART_STALE', 409);
        return actual;
    };
    request.signal.throwIfAborted();
    const shopperContext = createShopperContextHelpers({ client: api.clients.shopperContext, usid: api.scope().usid });
    input.onWriteAttempt?.();
    try {
        await api.measure('contextWrite', () =>
            shopperContext.update({
                assignmentQualifiers: mapping.assignmentQualifiers,
                customQualifiers: { [STORE_SELECTION_QUALIFIER]: record },
            })
        );
    } catch (error) {
        await verifyState(); // A lost response may have committed this exact current selection.
        if (request.signal.aborted) throw error;
    }
    await verifyState();
    // Preserve the existing card until the new context has been saved and verified.
    // A subsequent reset failure leaves inspectable native state; it never replays either write.
    if (resetPayment) plan.basket = await resetPayment(verifyState);
    const result = await api.measure('assignments', () =>
        applyFulfillmentAssignments(context, {
            ...plan,
            // Ownership/identity and basket versions are checked on every executor read.
            // Global context is checked before assignment and again before publication.
            readVerifiedBasket: async () => {
                request.signal.throwIfAborted();
                const { data } = await api.clients.shopperBasketsV2.getBasket({
                    params: { path: { basketId: basket.basketId ?? '' } },
                    signal: request.signal,
                });
                request.signal.throwIfAborted();
                if (
                    data.basketId !== basket.basketId ||
                    data.temporaryBasket ||
                    data.customerInfo?.customerId !== api.scope().customerId ||
                    hash([getConfig(context).commerce.api.organizationId, api.scope()]) !== api.identity
                )
                    throw new StoreCartError('STORE_CART_STALE', 409);
                return data;
            },
        })
    );
    const current = await verifyState();
    if (!current.basket || hash(current.basket) !== hash(result.basket))
        throw new StoreCartError('STORE_CART_STALE', 409);
    const metadata = JSON.parse(record) as { revision: string; committedAt: string };
    const scope = {
        siteId: api.scope().siteId,
        preparingStoreId: candidate.id,
        inventoryId: candidate.inventoryId,
        fulfillmentMode: candidate.fulfillmentMode,
        contextRevision: metadata.revision,
        selectionOrigin: 'explicit' as const,
        committedAt: metadata.committedAt,
    };
    const assessment = await api.measure('assessment', () =>
        readStoreCartAssessment({
            readSnapshot: async (signal) => {
                const actual = await verifyState(signal);
                if (!actual.basket || hash(actual.basket) !== hash(result.basket))
                    throw new StoreCartError('STORE_CART_STALE', 409);
                return {
                    basket: actual.basket,
                    nativeContext: actual.nativeContext,
                    identity: api.identity,
                    selection: {
                        siteId: scope.siteId,
                        storeId: candidate.id,
                        inventoryId,
                        fulfillmentMode,
                        contextRevision: metadata.revision,
                    },
                };
            },
            availability: api.clients.shopperAvailability,
            signal: request.signal,
        })
    );
    const cookie = await publishConfirmedStoreSelection(context, candidate, current.nativeContext ?? {}, record);
    updateBasketResource(context, result.basket);
    const remainingBonus = new Map<string, number>();
    for (const line of result.basket.productItems ?? [])
        if (line.bonusProductLineItem)
            remainingBonus.set(
                line.productId ?? '',
                (remainingBonus.get(line.productId ?? '') ?? 0) + (line.quantity ?? 0)
            );
    const removedBonusNames: string[] = [];
    for (const line of basket.productItems ?? [])
        if (line.bonusProductLineItem) {
            const available = remainingBonus.get(line.productId ?? '') ?? 0;
            if (available < (line.quantity ?? 0)) removedBonusNames.push(line.productName || line.productId || '');
            remainingBonus.set(line.productId ?? '', Math.max(0, available - (line.quantity ?? 0)));
        }
    const completed: CompletedStoreChange = {
        status: 'completed',
        operationId: input.operationId,
        calculation: 'verified',
        basket: result.basket,
        shoppingContext: toPublicShoppingContext(context.get(shoppingContext)) ?? scope,
        cartAssessment: assessment,
        ...(resetPayment ? { paymentReset: true as const } : {}),
        ...(removedBonusNames.length ? { removedBonusNames: [...new Set(removedBonusNames)] } : {}),
    };
    return {
        success: true as const,
        selectedStoreInfo: candidate,
        shoppingContext: completed.shoppingContext,
        storeChange: completed,
        effects: { storeSelection: 'committed' as const, nativeContext: 'committed' as const },
        cookie,
    };
}
/** Current destination-based repair eligibility; no original-operation provenance is required. */
export async function isVerifiedRetainedStoreCartLine(
    context: Context,
    basket: ShopperBasketsV2.schemas['Basket'],
    line: ShopperBasketsV2.schemas['ProductItem'],
    signal?: AbortSignal
): Promise<boolean> {
    if (!getConfirmedStoreChangeConfig(context) || !line.itemId) return false;
    const api = services(context, signal),
        actual = await api.read();
    if (
        !actual.basket ||
        hash(actual.basket) !== hash(basket) ||
        basket.temporaryBasket ||
        basket.customerInfo?.customerId !== api.scope().customerId
    )
        return false;
    const source = actual.basket.productItems?.find((item) => item.itemId === line.itemId);
    if (
        !source ||
        hash(source) !== hash(line) ||
        !source.productId ||
        !source.quantity ||
        source.quantity <= 0 ||
        source.bonusProductLineItem ||
        source.bundledProductItems?.length
    )
        return false;
    const verified = await readVerifiedStoreCartContext(context, signal),
        current = verified.shoppingContext;
    if (
        current.siteId !== api.scope().siteId ||
        !current.preparingStoreId ||
        !current.inventoryId ||
        source.inventoryId === current.inventoryId ||
        verified.nativeContext.customQualifiers?.[STORE_SELECTION_QUALIFIER] !==
            actual.nativeContext?.customQualifiers?.[STORE_SELECTION_QUALIFIER]
    )
        return false;
    const shipment = actual.basket.shipments?.find((item) => item.shipmentId === source.shipmentId);
    if (
        !shipment ||
        (current.fulfillmentMode === 'pickup'
            ? shipment.c_fromStoreId !== current.preparingStoreId
            : !!shipment.c_fromStoreId)
    )
        return false;
    signal?.throwIfAborted();
    const after = await api.read();
    return hash(after) === hash(actual);
}

/** Allow stock-consuming edits at the verified destination without changing retained native lines.
 * This verifies the current basket/context once for the whole edit, not once per retained item.
 * It grants no checkout approval and performs no assignment or quantity write.
 */
export async function isVerifiedCurrentStoreCartEdit(
    context: Context,
    basket: ShopperBasketsV2.schemas['Basket'],
    proposed: InventoryLine[],
    local: LocalInventoryContext,
    signal?: AbortSignal
): Promise<boolean> {
    if (
        !getConfirmedStoreChangeConfig(context) ||
        !basket.basketId ||
        !basket.customerInfo?.customerId ||
        basket.temporaryBasket
    )
        return false;
    const api = services(context, signal);
    const actual = await api.read();
    if (
        !actual.basket ||
        hash(actual.basket) !== hash(basket) ||
        basket.temporaryBasket ||
        basket.customerInfo?.customerId !== api.scope().customerId
    )
        return false;
    const verified = await readVerifiedStoreCartContext(context, signal);
    const current = verified.shoppingContext;
    if (
        current.siteId !== api.scope().siteId ||
        current.preparingStoreId !== local.storeId ||
        current.inventoryId !== local.inventoryId ||
        current.contextRevision !== local.contextRevision ||
        verified.nativeContext.customQualifiers?.[STORE_SELECTION_QUALIFIER] !==
            actual.nativeContext?.customQualifiers?.[STORE_SELECTION_QUALIFIER]
    )
        return false;
    const shipmentMatches = (shipmentId?: string) => {
        const shipment = basket.shipments?.find((item) => item.shipmentId === shipmentId);
        return (
            !!shipment &&
            (current.fulfillmentMode === 'pickup'
                ? shipment.c_fromStoreId === current.preparingStoreId
                : current.fulfillmentMode === 'delivery' && !shipment.c_fromStoreId)
        );
    };
    const prior = new Map((basket.productItems ?? []).map((line) => [line.itemId, line]));
    const seen = new Set<string>();
    for (const line of proposed) {
        if (line.itemId) {
            const source = prior.get(line.itemId);
            if (
                !source ||
                seen.has(line.itemId) ||
                !shipmentMatches(source.shipmentId) ||
                source.productId !== line.productId ||
                source.inventoryId !== line.inventoryId ||
                source.shipmentId !== line.shipmentId
            )
                return false;
            seen.add(line.itemId);
            const assigned = isBasketAssignedToStore(
                { productItems: [source] },
                { id: local.storeId, inventoryId: local.inventoryId }
            );
            // A mismatched inventory is retained for explicit repair only. No proposed change may alter that line.
            if (!assigned) {
                if (hash(source) !== hash(line)) return false;
                continue;
            }
        } else if (line.shipmentId && !shipmentMatches(line.shipmentId)) return false;
        if (!isBasketAssignedToStore({ productItems: [line] }, { id: local.storeId, inventoryId: local.inventoryId }))
            return false;
    }
    if (seen.size !== prior.size) return false;
    return hash(await api.read()) === hash(actual);
}

/** Read-only choices for the current native cart and context. */
export async function readInitialStoreChangeConsent(
    request: Request,
    context: Context,
    observedState?: Awaited<ReturnType<typeof readNativeStoreCartState>>
) {
    if (!getConfirmedStoreChangeConfig(context)) return null;
    const api = services(context, request.signal);
    const state = observedState ?? (await api.read());
    if (!state.basket?.productItems?.length) return null;
    const config = getConfig(context).features;
    const mapped = config.shopperContext.storeSelection?.storesBySite[api.scope().siteId] ?? {};
    const ids = Object.keys(mapped);
    const stores: { id: string; name: string }[] = [];
    for (let index = 0; index < ids.length; index += 50) {
        const { data } = await api.clients.shopperStores.getStores({
            params: { query: { ids: ids.slice(index, index + 50).join(',') } },
            signal: request.signal,
        });
        for (const store of data.data ?? []) {
            if (
                store.id &&
                store.inventoryId === mapped[store.id]?.inventoryId &&
                config.localInventory?.inventoryListsBySite?.[api.scope().siteId]?.includes(store.inventoryId ?? '')
            ) {
                stores.push({ id: store.id, name: store.name ?? store.id });
            }
        }
    }
    const methods = getConfirmedStoreChangeConfig(context, state.basket.currency)?.shippingMethodsByCurrency[
        state.basket.currency ?? ''
    ];
    const modes = (config.storeEntry?.fulfillmentModes ?? [])
        .filter(isStoreCartFulfillmentMode)
        .filter((mode) => methods?.[mode]);
    return stores.length && modes.length ? { expectedRevision: state.version, stores, modes } : null;
}
