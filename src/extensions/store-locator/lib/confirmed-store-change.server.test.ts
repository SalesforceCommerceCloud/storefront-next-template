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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { siteContext, type SiteContext } from '@salesforce/storefront-next-runtime/site-context';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import type { ShopperBasketsV2, NativeShopperContext } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { getAuth } from '@/middlewares/auth.server';
import { prepareWholeBasketFulfillment, applyFulfillmentAssignments } from '@/lib/cart/fulfillment-change.server';
import { StoreChangePaymentResetRequired } from '@/lib/cart/store-change-payment.server';
import { updateBasketResource } from '@/middlewares/basket.server';
import {
    shoppingContext,
    publishConfirmedStoreSelection,
    prepareConfirmedStoreMetadata,
    validateSelectedStore,
    readVerifiedStoreCartContext,
} from '@/extensions/store-locator/lib/store-selection.server';
import {
    applyConfirmedStoreChange,
    readInitialStoreChangeConsent,
    isVerifiedRetainedStoreCartLine,
    isVerifiedCurrentStoreCartEdit,
} from './confirmed-store-change.server';
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@/lib/cart/fulfillment-change.server', () => ({
    prepareWholeBasketFulfillment: vi.fn(),
    applyFulfillmentAssignments: vi.fn(),
}));
vi.mock('@/middlewares/basket.server', async () => {
    const { createContext } = await import('react-router');
    return {
        updateBasketResource: vi.fn(),
        basketMetadataContext: createContext(null),
        getBasket: vi.fn(() => Promise.resolve({ current: basket, snapshot: null })),
    };
});
vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(),
}));
vi.mock('@/extensions/store-locator/lib/store-selection.server', async () => {
    const { createContext } = await import('react-router');
    return {
        shoppingContext: createContext(null),
        STORE_SELECTION_QUALIFIER: 'sfnextStoreSelection',
        validateSelectedStore: vi.fn(),
        readVerifiedStoreCartContext: vi.fn(),
        prepareConfirmedStoreMetadata: vi.fn(
            (_context: unknown, store: { id: string; fulfillmentMode: string }, operationId: string) =>
                JSON.stringify({
                    revision: operationId,
                    storeId: store.id,
                    fulfillmentMode: store.fulfillmentMode,
                    committedAt: '2026-12-03T12:00:00Z',
                })
        ),
        publishConfirmedStoreSelection: vi.fn(),
    };
});
const opId = 'f927d701-46ca-4dde-a980-a86d275ed641';
const otherId = '17f04bfa-8813-4f5e-b55a-7971456869c5';
let native: NativeShopperContext;
// Mutable native response double: tests emulate subsequent server versions.
let basket: { -readonly [K in keyof ShopperBasketsV2.schemas['Basket']]: ShopperBasketsV2.schemas['Basket'][K] };
const writes = { context: vi.fn(), items: vi.fn(), shipment: vi.fn(), calculate: vi.fn(), payment: vi.fn() };
function context() {
    const ctx = new RouterContextProvider();
    ctx.set(siteContext, { site: { id: 'GroceryNext' }, locale: { id: 'en-GB' }, currency: 'GBP' } as SiteContext);
    return ctx;
}
const request = () =>
    new Request('https://shop.example/GroceryNext/en-GB/action/set-selected-store', { method: 'POST' });
const input = () => ({
    operationId: opId,
    expectedRevision: 'original',
    candidate: { id: 'B', fulfillmentMode: 'delivery' as const },
});
beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('COMMERCE_API_SLAS_SECRET', 'unit-only-private-client-secret');
    native = {
        assignmentQualifiers: { store: 'A', campaign: 'keep' },
        customerGroupIds: ['loyal'],
        couponCodes: ['SAVE'],
        customQualifiers: {
            sfnextStoreSelection: JSON.stringify({ revision: 'original', storeId: 'A', fulfillmentMode: 'delivery' }),
        },
    };
    basket = {
        basketId: 'owned',
        currency: 'GBP',
        customerInfo: { customerId: 'customer', email: 'qa@example.test' },
        productItems: [
            { itemId: 'available', productId: 'healthy', quantity: 2, inventoryId: 'inventory-a', shipmentId: 'me' },
            { itemId: 'unavailable', productId: 'missing', quantity: 1, inventoryId: 'inventory-a', shipmentId: 'me' },
        ],
        couponItems: [{ couponItemId: 'coupon', code: 'SAVE', valid: true }],
        shipments: [{ shipmentId: 'me', c_fromStoreId: 'A', shippingMethod: { id: 'delivery' } }],
    };
    vi.mocked(getAuth).mockReturnValue({
        accessToken: 'token',
        accessTokenExpiry: Date.now() + 60000,
        customerId: 'customer',
        usid: 'session',
        userType: 'registered',
    } as ReturnType<typeof getAuth>);
    vi.mocked(getConfig).mockReturnValue({
        pages: { cart: { allowMixedFulfillment: false } },
        commerce: { api: { organizationId: 'org' } },
        features: {
            storeEntry: { enabled: true, fulfillmentModes: ['pickup', 'delivery'] },
            localInventory: { enabled: true, inventoryListsBySite: { GroceryNext: ['inventory-b'] } },
            shopperContext: {
                enabled: true,
                storeSelectionEnabled: true,
                storeSelection: {
                    qualifierKeys: ['store'],
                    storesBySite: {
                        GroceryNext: { B: { inventoryId: 'inventory-b', assignmentQualifiers: { store: 'B' } } },
                    },
                    cleanup: false,
                    confirmedChanges: {
                        strategy: 'recoverable-sequential',
                        shippingMethodsByCurrency: { GBP: { delivery: 'delivery', pickup: 'pickup' } },
                    },
                },
            },
        },
    } as unknown as ReturnType<typeof getConfig>);
    vi.mocked(validateSelectedStore).mockImplementation((_ctx, candidate) =>
        Promise.resolve({ ...candidate, inventoryId: 'inventory-b', name: 'Store B' })
    );
    vi.mocked(readVerifiedStoreCartContext).mockImplementation(() =>
        Promise.resolve({
            shoppingContext: {
                siteId: 'GroceryNext',
                preparingStoreId: 'B',
                inventoryId: 'inventory-b',
                fulfillmentMode: 'delivery',
                contextRevision: opId,
            },
            store: { id: 'B', inventoryId: 'inventory-b' },
            nativeContext: structuredClone(native),
        } as Awaited<ReturnType<typeof readVerifiedStoreCartContext>>)
    );
    vi.mocked(publishConfirmedStoreSelection).mockImplementation((ctx, store, _native, record) => {
        const metadata = JSON.parse(record) as { revision: string; committedAt: string };
        ctx.set(shoppingContext, {
            siteId: 'GroceryNext',
            preparingStoreId: store.id,
            inventoryId: store.inventoryId,
            fulfillmentMode: store.fulfillmentMode,
            contextRevision: metadata.revision,
            selectionOrigin: 'explicit',
            committedAt: metadata.committedAt,
        });
        return Promise.resolve(null);
    });
    writes.context.mockImplementation(({ body }: { body: NativeShopperContext }) => {
        native = {
            ...native,
            ...body,
            assignmentQualifiers: { ...native.assignmentQualifiers, ...body.assignmentQualifiers },
            customQualifiers: { ...native.customQualifiers, ...body.customQualifiers },
        };
        return Promise.resolve({ data: structuredClone(native) });
    });
    writes.items.mockImplementation(
        ({ body }: { body: { itemId: string; quantity: number; inventoryId: string }[] }) => {
            for (const item of body)
                Object.assign(basket.productItems?.find((line) => line.itemId === item.itemId) ?? {}, item);
            return Promise.resolve({ data: structuredClone(basket) });
        }
    );
    writes.shipment.mockImplementation(({ body }: { body: { c_fromStoreId: string } }) => {
        const shipment = basket.shipments?.[0];
        if (shipment) shipment.c_fromStoreId = body.c_fromStoreId;
        return Promise.resolve({ data: structuredClone(basket) });
    });
    writes.calculate.mockImplementation(() => {
        basket.productTotal = 47.83;
        basket.lastModified = 'native-calculation';
        return Promise.resolve({ data: structuredClone(basket) });
    });
    writes.payment.mockImplementation(() => {
        basket.paymentInstruments = [];
        return Promise.resolve({ data: structuredClone(basket) });
    });
    const clients = {
        shopperContext: {
            getShopperContext: vi.fn(() => Promise.resolve({ data: structuredClone(native) })),
            updateShopperContext: writes.context,
            createShopperContext: vi.fn(),
        },
        shopperCustomers: { getCustomerBaskets: () => Promise.resolve({ data: { baskets: [{ basketId: 'owned' }] } }) },
        shopperStores: {
            getStores: () =>
                Promise.resolve({
                    data: {
                        data: [
                            {
                                id: 'B',
                                inventoryId: 'inventory-b',
                                name: 'Store B',
                                address1: 'Store address',
                                city: 'City',
                                postalCode: '12345',
                                countryCode: 'US',
                            },
                        ],
                    },
                }),
        },
        shopperBasketsV2: {
            getPaymentMethodsForBasket: () =>
                Promise.resolve({
                    data: { applicablePaymentMethods: [{ id: 'CREDIT_CARD', paymentProcessorId: 'BASIC_CREDIT' }] },
                }),
            removePaymentInstrumentFromBasket: writes.payment,
            getBasket: () => Promise.resolve({ data: structuredClone(basket) }),
            updateItemsInBasket: writes.items,
            updateShipmentForBasket: writes.shipment,
            updateBasket: writes.calculate,
            getShippingMethodsForShipment: () =>
                Promise.resolve({ data: { applicableShippingMethods: [{ id: 'delivery' }, { id: 'pickup' }] } }),
        },
        shopperAvailability: {
            getAvailability: ({ params }: { params: { query: { productIds: string[] } } }) =>
                Promise.resolve({
                    data: {
                        data: params.query.productIds.map((id) => ({
                            id,
                            inventories: [
                                {
                                    id: 'inventory-b',
                                    stockLevel: id === 'missing' ? 0 : 8,
                                    ats: id === 'missing' ? 0 : 8,
                                    orderable: true,
                                },
                            ],
                        })),
                    },
                }),
        },
    };
    vi.mocked(createApiClients).mockReturnValue(clients as unknown as ReturnType<typeof createApiClients>);
    vi.mocked(prepareWholeBasketFulfillment).mockImplementation((_ctx, args) =>
        Promise.resolve({
            basket: args.basket,
            destinations: [],
            assignments: [],
            allowUnavailable: true,
        })
    );
    vi.mocked(applyFulfillmentAssignments).mockImplementation(async (_ctx, args) => {
        await args.readVerifiedBasket?.();
        await writes.items({ body: [{ itemId: 'available', quantity: 2, inventoryId: 'inventory-b' }] });
        const shipment = basket.shipments?.[0];
        if (shipment) delete shipment.c_fromStoreId;
        await writes.calculate();
        await args.readVerifiedBasket?.();
        return { basket: structuredClone(basket), calculation: 'verified' as const };
    });
});
afterEach(() => vi.unstubAllEnvs());

describe('request-local confirmed switching with native state doubles', () => {
    it.each([
        'guest',
        'registered',
    ] as const)('publishes the calculated %s cart and unresolved assessment without persisting a plan', async (userType) => {
        vi.mocked(getAuth).mockReturnValue({ ...getAuth(context()), userType });
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', '');
        native.customQualifiers = { ...native.customQualifiers, merchantPreference: 'keep' };
        const result = await applyConfirmedStoreChange(request(), context(), input());
        expect(result.storeChange).toMatchObject({
            status: 'completed',
            operationId: opId,
            calculation: 'verified',
            basket: { basketId: 'owned', productTotal: 47.83 },
            cartAssessment: { status: 'needs-attention', inventoryReady: false },
        });
        expect(result.storeChange.cartAssessment?.lines).toMatchObject([
            { itemId: 'available', status: 'available' },
            { itemId: 'unavailable', status: 'unavailable' },
        ]);
        expect(native.customQualifiers?.merchantPreference).toBe('keep');
        expect(native.customerGroupIds).toEqual(['loyal']);
        expect(native.assignmentQualifiers?.campaign).toBe('keep');
        expect(native.couponCodes).toEqual(['SAVE']);
        expect(publishConfirmedStoreSelection).toHaveBeenCalledTimes(1);
        expect(updateBasketResource).toHaveBeenCalledWith(expect.anything(), result.storeChange.basket);
    });
    it('preflights groups and stock before changing native context', async () => {
        vi.mocked(prepareWholeBasketFulfillment).mockRejectedValueOnce(new Error('ambiguous destination'));
        await expect(applyConfirmedStoreChange(request(), context(), input())).rejects.toThrow('ambiguous destination');
        expect(writes.context).not.toHaveBeenCalled();
        expect(applyFulfillmentAssignments).not.toHaveBeenCalled();
    });
    it('does not claim historical completion or persisted resume after failure', async () => {
        writes.calculate.mockRejectedValueOnce(new TypeError('lost calculation response'));
        await expect(applyConfirmedStoreChange(request(), context(), input())).rejects.toThrow(
            'lost calculation response'
        );
        expect(publishConfirmedStoreSelection).not.toHaveBeenCalled();
        await expect(
            applyConfirmedStoreChange(request(), context(), { operationId: opId, candidate: input().candidate })
        ).rejects.toMatchObject({ code: 'STORE_CART_STALE', status: 409 });
        expect(writes.calculate).toHaveBeenCalledTimes(1);
    });
    it('requires new consent against the actual current selection after an uncertain write', async () => {
        writes.calculate.mockRejectedValueOnce(new Error('failed'));
        await expect(applyConfirmedStoreChange(request(), context(), input())).rejects.toThrow('failed');
        await expect(
            applyConfirmedStoreChange(request(), context(), { ...input(), operationId: otherId })
        ).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
        await expect(
            applyConfirmedStoreChange(request(), context(), {
                ...input(),
                operationId: otherId,
                expectedRevision: opId,
            })
        ).resolves.toMatchObject({ storeChange: { status: 'completed', operationId: otherId } });
    });
    it('inspects an accepted context write whose response was lost instead of replaying it', async () => {
        const normal = writes.context.getMockImplementation();
        if (!normal) throw new Error('Expected native context double');
        writes.context.mockImplementationOnce(async (args) => {
            await normal(args);
            throw new TypeError('lost');
        });
        await expect(applyConfirmedStoreChange(request(), context(), input())).resolves.toMatchObject({
            success: true,
        });
        expect(writes.context).toHaveBeenCalledTimes(1);
    });
    it('honors cancellation after the final freshness read and before writing native context', async () => {
        const cancel = new AbortController();
        const normal = vi.mocked(prepareConfirmedStoreMetadata).getMockImplementation();
        if (!normal) throw new Error('Expected current selection metadata double');
        vi.mocked(prepareConfirmedStoreMetadata).mockImplementationOnce((...args) => {
            const record = normal(...args);
            cancel.abort();
            return record;
        });
        const interrupted = new Request(request(), { signal: cancel.signal });
        await expect(applyConfirmedStoreChange(interrupted, context(), input())).rejects.toMatchObject({
            name: 'AbortError',
        });
        expect(writes.context).not.toHaveBeenCalled();
        expect(applyFulfillmentAssignments).not.toHaveBeenCalled();
        expect(native.assignmentQualifiers?.store).toBe('A');
    });
    it('rejects changed native eligibility during execution and never publishes it', async () => {
        const normal = writes.items.getMockImplementation();
        if (!normal) throw new Error('Expected native items double');
        writes.items.mockImplementationOnce(async (args) => {
            const result = await normal(args);
            native.customerGroupIds = ['other'];
            return result;
        });
        await expect(applyConfirmedStoreChange(request(), context(), input())).rejects.toMatchObject({
            code: 'STORE_CART_STALE',
        });
        expect(publishConfirmedStoreSelection).not.toHaveBeenCalled();
    });
    it('rejects foreign ownership, stale consent and existing payments before writes', async () => {
        await expect(
            applyConfirmedStoreChange(request(), context(), { ...input(), expectedRevision: 'stale' })
        ).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
        basket.paymentInstruments = [{ paymentInstrumentId: 'existing' }];
        await expect(applyConfirmedStoreChange(request(), context(), input())).rejects.toThrow(
            'STORE_CHANGE_PAYMENT_BLOCKED'
        );
        basket.paymentInstruments = [];
        basket.customerInfo = { customerId: 'foreign', email: '' };
        await expect(applyConfirmedStoreChange(request(), context(), input())).rejects.toMatchObject({
            code: 'STORE_CART_UNVERIFIED',
        });
        expect(writes.context).not.toHaveBeenCalled();
    });
    it('does not mutate or recalculate while preparing a fresh choice after completion', async () => {
        await applyConfirmedStoreChange(request(), context(), input());
        vi.mocked(updateBasketResource).mockClear();
        const count = writes.context.mock.calls.length;
        const calculations = writes.calculate.mock.calls.length;
        expect(await readInitialStoreChangeConsent(request(), context())).toMatchObject({
            stores: [{ id: 'B', name: 'Store B' }],
        });
        expect(writes.calculate).toHaveBeenCalledTimes(calculations);
        expect(writes.context).toHaveBeenCalledTimes(count);
        expect(updateBasketResource).not.toHaveBeenCalled();
    });
});
it('permits destination-based retained-line resolution without old operation history', async () => {
    const ctx = context();
    await applyConfirmedStoreChange(request(), ctx, input());
    const source = structuredClone(basket.productItems?.[1]);
    if (!source) throw new Error('Expected retained source fixture');
    expect(await isVerifiedRetainedStoreCartLine(ctx, basket, source)).toBe(true);
    source.productId = 'forged';
    expect(await isVerifiedRetainedStoreCartLine(ctx, basket, source)).toBe(false);
});
it('rejects foreign, changed or structurally inconsistent retained sources', async () => {
    const ctx = context();
    await applyConfirmedStoreChange(request(), ctx, input());
    const source = basket.productItems?.[1];
    if (!source) throw new Error('Expected retained source fixture');
    const stale = structuredClone(basket);
    source.quantity = 2;
    const staleSource = stale.productItems?.[1];
    const shipment = basket.shipments?.[0];
    if (!staleSource || !shipment) throw new Error('Expected retained shipment fixture');
    expect(await isVerifiedRetainedStoreCartLine(ctx, stale, staleSource)).toBe(false);
    shipment.c_fromStoreId = 'A';
    expect(await isVerifiedRetainedStoreCartLine(ctx, basket, source)).toBe(false);
});
it('offers fresh consent when selection metadata is absent', async () => {
    delete native.customQualifiers?.sfnextStoreSelection;
    const ctx = context();
    const consent = await readInitialStoreChangeConsent(request(), ctx);
    expect(consent).toMatchObject({ stores: [{ id: 'B', name: 'Store B' }] });
    expect(writes.context).not.toHaveBeenCalled();
    const result = await applyConfirmedStoreChange(request(), ctx, {
        ...input(),
        expectedRevision: consent?.expectedRevision,
    });
    expect(result.storeChange.status).toBe('completed');
});

describe('current-store additions alongside retained items', () => {
    const local = { storeId: 'B', inventoryId: 'inventory-b', contextRevision: opId };
    const addition = () => ({ productId: 'new-sku', quantity: 1, inventoryId: 'inventory-b' });
    const switched = async () => {
        const ctx = context();
        await applyConfirmedStoreChange(request(), ctx, input());
        return ctx;
    };
    it.each([
        'guest',
        'registered',
    ] as const)('permits a %s addition without changing retained lines or native state', async (userType) => {
        const ctx = await switched();
        vi.mocked(getAuth).mockReturnValue({ ...getAuth(ctx), userType });
        const before = structuredClone({ basket, native });
        const writesBefore = Object.values(writes).map((write) => write.mock.calls.length);
        expect(
            await isVerifiedCurrentStoreCartEdit(ctx, basket, [...(basket.productItems ?? []), addition()], local)
        ).toBe(true);
        expect({ basket, native }).toEqual(before);
        expect(Object.values(writes).map((write) => write.mock.calls.length)).toEqual(writesBefore);
    });
    it('permits increasing a healthy current-store line while retaining the unavailable line', async () => {
        const ctx = await switched();
        const proposed = (basket.productItems ?? []).map((line) =>
            line.productId === 'healthy' ? { ...line, quantity: 3 } : line
        );
        expect(await isVerifiedCurrentStoreCartEdit(ctx, basket, proposed, local)).toBe(true);
    });
    it.each([
        'inventory',
        'shipment',
        'retained-quantity',
        'retained-options',
        'foreign-id',
        'duplicate-id',
        'removal',
        'context',
    ])('rejects incompatible %s edits', async (kind) => {
        const ctx = await switched();
        const proposed: ShopperBasketsV2.schemas['ProductItem'][] = [
            ...structuredClone(basket.productItems ?? []),
            addition(),
        ];
        const retained = proposed.find((line) => line.productId === 'missing');
        if (!retained) throw new Error('Missing retained fixture');
        if (kind === 'inventory') proposed[proposed.length - 1].inventoryId = 'inventory-a';
        if (kind === 'shipment') retained.shipmentId = 'other-group';
        if (kind === 'retained-quantity') retained.quantity = 2;
        if (kind === 'retained-options')
            Object.assign(retained, { optionItems: [{ optionId: 'choice', optionValueId: 'changed' }] });
        if (kind === 'foreign-id') Object.assign(proposed[proposed.length - 1], { itemId: 'someone-else' });
        if (kind === 'duplicate-id') proposed.push({ ...retained });
        if (kind === 'removal') proposed.splice(0, 1);
        expect(
            await isVerifiedCurrentStoreCartEdit(
                ctx,
                basket,
                proposed,
                kind === 'context' ? { ...local, contextRevision: 'stale' } : local
            )
        ).toBe(false);
    });
    it('rejects a basket or destination that differs from fresh native state', async () => {
        const ctx = await switched();
        const stale = structuredClone(basket);
        basket.lastModified = 'another-writer';
        expect(
            await isVerifiedCurrentStoreCartEdit(ctx, stale, [...(stale.productItems ?? []), addition()], local)
        ).toBe(false);
        const shipment = basket.shipments?.[0];
        if (!shipment) throw new Error('Missing shipment');
        shipment.c_fromStoreId = 'A';
        expect(
            await isVerifiedCurrentStoreCartEdit(ctx, basket, [...(basket.productItems ?? []), addition()], local)
        ).toBe(false);
    });
    it('rejects a write arriving during native verification', async () => {
        const ctx = await switched();
        const normal = vi.mocked(readVerifiedStoreCartContext).getMockImplementation();
        if (!normal) throw new Error('Missing context reader');
        vi.mocked(readVerifiedStoreCartContext).mockImplementationOnce(async (...args) => {
            const result = await normal(...args);
            basket.lastModified = 'concurrent-write';
            return result;
        });
        expect(
            await isVerifiedCurrentStoreCartEdit(ctx, basket, [...(basket.productItems ?? []), addition()], local)
        ).toBe(false);
    });
});

it('rejects retained bundle Keep through the real authorization guard', async () => {
    const ctx = context();
    await applyConfirmedStoreChange(request(), ctx, input());
    const source = basket.productItems?.[1];
    if (!source) throw new Error('Missing retained source');
    expect(await isVerifiedRetainedStoreCartLine(ctx, basket, source)).toBe(true);
    source.bundledProductItems = [
        { itemId: 'component', productId: 'component', quantity: 1, inventoryId: 'inventory-a' },
    ];
    expect(await isVerifiedRetainedStoreCartLine(ctx, basket, source)).toBe(false);
});
it('marks dispatch only after the read-only fulfillment preflight succeeds', async () => {
    const onWriteAttempt = vi.fn();
    vi.mocked(prepareWholeBasketFulfillment).mockRejectedValueOnce(new Error('preflight refused'));
    await expect(applyConfirmedStoreChange(request(), context(), { ...input(), onWriteAttempt })).rejects.toThrow(
        'preflight refused'
    );
    expect(onWriteAttempt).not.toHaveBeenCalled();
    await applyConfirmedStoreChange(request(), context(), { ...input(), onWriteAttempt });
    expect(onWriteAttempt).toHaveBeenCalledOnce();
});

it('confirms a CCT guest switch without inventing a SLAS customerId', async () => {
    const usid = '00000000-0000-4000-8000-000000000001';
    basket.customerInfo = { customerId: usid.replaceAll('-', ''), email: 'shopper@example.test' };
    const clients = createApiClients(context());
    vi.mocked(createApiClients).mockReturnValue({
        ...clients,
        auth: { normalizeUUID: (id: string) => id.replaceAll('-', '') },
    } as never);
    vi.mocked(getAuth).mockReturnValue({ authMode: 'client-context-token', usid, userType: 'guest' } as never);
    await expect(applyConfirmedStoreChange(request(), context(), input())).resolves.toMatchObject({ success: true });
});

describe('store-save-before-card-reset with native state doubles', () => {
    async function consent() {
        const config = getConfig(context());
        const confirmed = config.features.shopperContext.storeSelection?.confirmedChanges;
        if (!confirmed) throw new Error('Missing confirmed-change policy');
        confirmed.unsubmittedCardProcessors = { CREDIT_CARD: 'BASIC_CREDIT' };
        basket.paymentInstruments = [
            {
                paymentInstrumentId: 'card',
                paymentMethodId: 'CREDIT_CARD',
                amount: 12,
                paymentCard: { maskedNumber: '************1111', numberLastDigits: '1111', cardType: 'Visa' },
            },
        ];
        const result: unknown = await applyConfirmedStoreChange(request(), context(), input()).catch(
            (error: unknown) => error
        );
        expect(result).toBeInstanceOf(StoreChangePaymentResetRequired);
        expect(writes.context).not.toHaveBeenCalled();
        expect(writes.payment).not.toHaveBeenCalled();
        return (result as StoreChangePaymentResetRequired).version;
    }
    it('requires a new confirmation if the basket changes after review, before any write', async () => {
        const paymentResetVersion = await consent();
        basket.productItems = [{ itemId: 'changed', productId: 'sku', quantity: 2 }];
        const result: unknown = await applyConfirmedStoreChange(request(), context(), {
            ...input(),
            paymentResetConfirmed: true,
            paymentResetVersion,
        }).catch((error: unknown) => error);
        expect(result).toBeInstanceOf(StoreChangePaymentResetRequired);
        expect((result as StoreChangePaymentResetRequired).version).not.toBe(paymentResetVersion);
        expect(writes.context).not.toHaveBeenCalled();
        expect(writes.payment).not.toHaveBeenCalled();
    });
    it('keeps the card when saving the destination context fails', async () => {
        const paymentResetVersion = await consent();
        writes.context.mockRejectedValueOnce(new Error('context rejected'));
        await expect(
            applyConfirmedStoreChange(request(), context(), {
                ...input(),
                paymentResetConfirmed: true,
                paymentResetVersion,
            })
        ).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
        expect(native.assignmentQualifiers?.store).toBe('A');
        expect(basket.paymentInstruments).toHaveLength(1);
        expect(writes.payment).not.toHaveBeenCalled();
        expect(applyFulfillmentAssignments).not.toHaveBeenCalled();
    });
    it('verifies the saved context before clearing the card and assigning shipments', async () => {
        const paymentResetVersion = await consent();
        writes.payment.mockImplementationOnce(() => {
            expect(native.assignmentQualifiers?.store).toBe('B');
            expect(writes.context).toHaveBeenCalledOnce();
            expect(applyFulfillmentAssignments).not.toHaveBeenCalled();
            basket.paymentInstruments = [];
            return Promise.resolve({ data: structuredClone(basket) });
        });
        const result = await applyConfirmedStoreChange(request(), context(), {
            ...input(),
            paymentResetConfirmed: true,
            paymentResetVersion,
        });
        expect(result.storeChange.paymentReset).toBe(true);
        expect(writes.payment).toHaveBeenCalledOnce();
    });
    it('inspects an accepted context with a lost response without replaying it', async () => {
        const paymentResetVersion = await consent();
        const normal = writes.context.getMockImplementation();
        if (!normal) throw new Error('Missing context double');
        writes.context.mockImplementationOnce(async (args) => {
            await normal(args);
            throw new Error('response lost');
        });
        await applyConfirmedStoreChange(request(), context(), {
            ...input(),
            paymentResetConfirmed: true,
            paymentResetVersion,
        });
        expect(writes.context).toHaveBeenCalledOnce();
        expect(writes.payment).toHaveBeenCalledOnce();
    });
    it('leaves an inspectable destination and stops assignments if card reset fails', async () => {
        const paymentResetVersion = await consent();
        writes.payment.mockRejectedValueOnce(new Error('reset rejected'));
        await expect(
            applyConfirmedStoreChange(request(), context(), {
                ...input(),
                paymentResetConfirmed: true,
                paymentResetVersion,
            })
        ).rejects.toThrow('reset rejected');
        expect(native.assignmentQualifiers?.store).toBe('B');
        expect(basket.paymentInstruments).toHaveLength(1);
        expect(writes.context).toHaveBeenCalledOnce();
        expect(writes.payment).toHaveBeenCalledOnce();
        expect(applyFulfillmentAssignments).not.toHaveBeenCalled();
        expect(publishConfirmedStoreSelection).not.toHaveBeenCalled();
    });
});

it('uses basket-only executor reads without rediscovering context or customer baskets', async () => {
    const ctx = context();
    const original = vi.mocked(applyFulfillmentAssignments).getMockImplementation();
    if (!original) throw new Error('Missing executor fixture');
    const getContext = vi.mocked(createApiClients(ctx).shopperContext.getShopperContext);
    vi.mocked(applyFulfillmentAssignments).mockImplementation(async (executorContext, plan) => {
        const before = getContext.mock.calls.length;
        await plan.readVerifiedBasket?.();
        await plan.readVerifiedBasket?.();
        expect(getContext).toHaveBeenCalledTimes(before);
        return original(executorContext, plan);
    });
    await expect(applyConfirmedStoreChange(request(), ctx, input())).resolves.toMatchObject({ success: true });
});
it('rejects a late context change before publication without replaying or rolling back writes', async () => {
    const original = vi.mocked(applyFulfillmentAssignments).getMockImplementation();
    if (!original) throw new Error('Missing executor fixture');
    vi.mocked(applyFulfillmentAssignments).mockImplementation(async (executorContext, plan) => {
        const result = await original(executorContext, plan);
        native.assignmentQualifiers = { ...native.assignmentQualifiers, store: 'another-store' };
        return result;
    });
    await expect(applyConfirmedStoreChange(request(), context(), input())).rejects.toMatchObject({
        code: 'STORE_CART_STALE',
        status: 409,
    });
    expect(writes.items).toHaveBeenCalledOnce();
    expect(publishConfirmedStoreSelection).not.toHaveBeenCalled();
});
it('forwards cancellation through retained-cart edit verification', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
        isVerifiedCurrentStoreCartEdit(
            context(),
            basket,
            basket.productItems ?? [],
            { storeId: 'B', inventoryId: 'inventory-b' },
            controller.signal
        )
    ).rejects.toMatchObject({ name: 'AbortError' });
});

it('passes cancellation through native state reads including the assessment readback', async () => {
    const ctx = context();
    const clients = createApiClients(ctx);
    const read = vi.spyOn(clients.shopperContext, 'getShopperContext');
    const req = request();
    await applyConfirmedStoreChange(req, ctx, input());
    expect(read).toHaveBeenCalled();
    for (const [options] of read.mock.calls) expect(options.signal).toBe(req.signal);
});
