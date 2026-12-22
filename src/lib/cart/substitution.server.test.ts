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
import { beforeEach, expect, it, vi } from 'vitest';
import { fetchInventoryRecords } from '@/scapi';
import { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { createApiClients } from '@/lib/api-clients.server';
import { fetchProductsByIds } from '@/lib/api/products.server';
import { getAuth } from '@/middlewares/auth.server';
import { getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { canResolveRetainedCartLine } from '@/lib/cart/retained-substitution.server';
import { getBasket } from '@/middlewares/basket.server';
import { applyCartSubstitution } from './substitution.server';
import { CartSubstituteError } from './substitutes.server';
vi.mock('@/scapi', async (original) => ({
    ...(await original<typeof import('@/scapi')>()),
    fetchInventoryRecords: vi.fn(),
}));
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(),
}));
vi.mock('@/lib/api/products.server', () => ({ fetchProductsByIds: vi.fn() }));
vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@/lib/product/local-inventory.server', () => ({ getLocalInventoryContext: vi.fn() }));
vi.mock('@/lib/cart/retained-substitution.server', () => ({ canResolveRetainedCartLine: vi.fn() }));
vi.mock('@/middlewares/basket.server', () => ({ getBasket: vi.fn(), basketMetadataContext: {} }));
const read = vi.fn(),
    write = vi.fn(),
    sourceRead = vi.fn();
const intent = { itemId: 'line', productId: 'pear', sourceProductId: 'apple', basketLastModified: 'v1', storeId: '' };
const basket = () => ({
    basketId: 'cart',
    lastModified: 'v1',
    currency: 'GBP',
    customerInfo: { customerId: 'shopper' },
    productItems: [
        { itemId: 'line', productId: 'apple', quantity: 2, shipmentId: 'pickup', gift: true, giftMessage: 'Keep me' },
        { itemId: 'duplicate', productId: 'pear', quantity: 1, shipmentId: 'pickup' },
    ],
});
const candidate = () => ({
    id: 'pear',
    primaryCategoryId: 'fruit',
    name: 'Pears',
    type: { item: true },
    currency: 'GBP',
    price: 2.49,
    inventory: { id: 'site', orderable: true, stockLevel: 3, ats: 3 },
});
const updated = () => ({
    ...basket(),
    lastModified: 'v2',
    productItems: basket().productItems.map((item) => (item.itemId === 'line' ? { ...item, productId: 'pear' } : item)),
});
beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getBasket).mockResolvedValue({ current: { basketId: 'cart' } } as never);
    vi.mocked(getConfig).mockReturnValue({
        pages: {
            cart: {
                enableSubstitutions: true,
                allowMixedFulfillment: false,
                nativeCrossProductReplacementVerified: true,
            },
        },
        features: {
            localInventory: { enabled: true },
            storeEntry: { enabled: true },
            shopperContext: {
                enabled: true,
                storeSelectionEnabled: true,
                storeSelection: {
                    confirmedChanges: {
                        strategy: 'sequential',
                        shippingMethodsByCurrency: { GBP: { pickup: 'pickup', delivery: 'delivery' } },
                    },
                },
            },
        },
    } as ReturnType<typeof getConfig>);
    vi.mocked(canResolveRetainedCartLine).mockResolvedValue(false);
    sourceRead.mockResolvedValue({
        data: {
            id: 'apple',
            primaryCategoryId: 'fruit',
            type: { item: true },
            inventory: { id: 'site', orderable: false, stockLevel: 0, ats: 0 },
        },
    });
    vi.mocked(fetchInventoryRecords).mockResolvedValue(new Map());
    vi.mocked(getAuth).mockReturnValue({ usid: 'session', customerId: 'shopper', userType: 'guest' } as ReturnType<
        typeof getAuth
    >);
    vi.mocked(getLocalInventoryContext).mockReturnValue(null);
    vi.mocked(fetchProductsByIds).mockResolvedValue([candidate()]);
    read.mockImplementation(() => Promise.resolve({ data: basket() }));
    write.mockImplementation(() => Promise.resolve({ data: updated() }));
    vi.mocked(createApiClients).mockReturnValue({
        shopperBasketsV2: { getBasket: read, updateItemInBasket: write },
        shopperAvailability: {},
        shopperProducts: { getProduct: sourceRead },
    } as unknown as ReturnType<typeof createApiClients>);
});
it.each([
    'guest',
    'registered',
] as const)('replaces a current %s line using one native PATCH and native recalculation, preserving quantity and metadata', async (userType) => {
    vi.mocked(getAuth).mockReturnValue({ usid: 'session', customerId: 'shopper', userType } as ReturnType<
        typeof getAuth
    >);
    const result = await applyCartSubstitution(new RouterContextProvider(), intent);
    expect(result).toEqual(updated());
    expect(write).toHaveBeenCalledExactlyOnceWith({
        params: { path: { basketId: 'cart', itemId: 'line' } },
        signal: undefined,
        body: { productId: 'pear', quantity: 2 },
    });
    expect(createApiClients).toHaveBeenCalledWith(expect.anything(), { readCache: 'bypass' });
    expect(read).toHaveBeenCalledTimes(2);
});
it.each([
    { basketLastModified: 'old' },
    { sourceProductId: 'other' },
    { storeId: 'B' },
])('rejects stale or forged selection intent before dispatch: %j', async (patch) => {
    await expect(applyCartSubstitution(new RouterContextProvider(), { ...intent, ...patch })).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_STALE',
    });
    expect(write).not.toHaveBeenCalled();
});
it.each([
    { customerInfo: { customerId: 'different' } },
    { temporaryBasket: true },
    { lastModified: 'v2' },
    { productItems: [] },
])('rejects a changed/mismatched native basket before writing: %j', async (patch) => {
    read.mockResolvedValue({ data: { ...basket(), ...patch } });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_STALE',
    });
    expect(write).not.toHaveBeenCalled();
});
it.each([
    { optionItems: [{ optionId: 'wrap', optionValueId: 'yes' }] },
    { bonusProductLineItem: true },
    { bundledProductItems: [{ productId: 'child', quantity: 1 }] },
])('preserves unsupported line configuration by rejecting rather than silently dropping it: %j', async (patch) => {
    read.mockResolvedValue({ data: { ...basket(), productItems: [{ ...basket().productItems[0], ...patch }] } });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_UNSUPPORTED',
    });
    expect(write).not.toHaveBeenCalled();
});
it('checks aggregate target SKU demand including existing duplicate lines', async () => {
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        { ...candidate(), inventory: { ...candidate().inventory, ats: 2, stockLevel: 2 } },
    ]);
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_UNAVAILABLE',
    });
    expect(write).not.toHaveBeenCalled();
});
it.each([
    { inventory: undefined },
    { options: [{ id: 'paid-option' }] },
    { stepQuantity: 3 },
    { type: { master: true } },
])('rejects newly unavailable or incompatible product data: %j', async (patch) => {
    vi.mocked(fetchProductsByIds).mockResolvedValue([{ ...candidate(), ...patch }]);
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_UNAVAILABLE',
    });
    expect(write).not.toHaveBeenCalled();
});
it('checks the native line inventory for pickup even when no preferred store is selected', async () => {
    const value = { ...basket(), productItems: [{ ...basket().productItems[0], inventoryId: 'pickup-stock' }] };
    read.mockResolvedValue({ data: value });
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        { ...candidate(), inventories: [{ id: 'pickup-stock', orderable: false, ats: 0, stockLevel: 0 }] },
    ]);
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_UNAVAILABLE',
    });
    expect(fetchProductsByIds).toHaveBeenCalledWith(
        expect.anything(),
        ['pear'],
        { currency: 'GBP', inventoryIds: ['pickup-stock'] },
        { readCache: 'bypass', signal: undefined, inventorySource: 'native' }
    );
    expect(write).not.toHaveBeenCalled();
});
it('does not pretend a replacement can migrate an old store inventory assignment', async () => {
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    read.mockResolvedValue({
        data: { ...basket(), productItems: [{ ...basket().productItems[0], inventoryId: 'stock-A' }] },
    });
    await expect(applyCartSubstitution(new RouterContextProvider(), { ...intent, storeId: 'B' })).rejects.toMatchObject(
        { code: 'CART_SUBSTITUTION_UNSUPPORTED' }
    );
    expect(write).not.toHaveBeenCalled();
});
it('rejects an observed basket edit in the last reread without claiming a native write fence', async () => {
    read.mockResolvedValueOnce({ data: basket() }).mockResolvedValueOnce({ data: { ...basket(), lastModified: 'v2' } });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_STALE',
    });
    expect(write).not.toHaveBeenCalled();
});
it('rejects cancellation before dispatch', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(applyCartSubstitution(new RouterContextProvider(), intent, controller.signal)).rejects.toMatchObject({
        name: 'AbortError',
    });
    expect(write).not.toHaveBeenCalled();
});
it('does not retry or compensate when the native response is lost', async () => {
    write.mockRejectedValue(new Error('Response lost'));
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toThrow('Response lost');
    expect(write).toHaveBeenCalledTimes(1);
});
it.each([
    { productItems: [] },
    { currency: 'EUR' },
    { productItems: [{ ...updated().productItems[0], shipmentId: 'different' }] },
    { productItems: [{ ...updated().productItems[0], giftMessage: 'lost' }] },
])('does not report success on an unexpected native response: %j', async (patch) => {
    write.mockResolvedValue({ data: { ...updated(), ...patch } });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_UNKNOWN',
    });
    expect(write).toHaveBeenCalledTimes(1);
});

it('reads local stock through the bypass native client even when product decoration contains older stock', async () => {
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    read.mockResolvedValue({
        data: { ...basket(), productItems: basket().productItems.map((item) => ({ ...item, inventoryId: 'stock-B' })) },
    });
    vi.mocked(fetchInventoryRecords).mockResolvedValue(
        new Map([['pear', { id: 'stock-B', orderable: true, ats: 1, stockLevel: 1 }]])
    );
    await expect(applyCartSubstitution(new RouterContextProvider(), { ...intent, storeId: 'B' })).rejects.toMatchObject(
        { code: 'CART_SUBSTITUTION_UNAVAILABLE' }
    );
    expect(fetchInventoryRecords).toHaveBeenCalledWith(expect.anything(), ['apple', 'pear'], 'stock-B', {
        signal: undefined,
    });
    expect(write).not.toHaveBeenCalled();
});

it('uses separate stock budgets for site delivery and pickup duplicates, including inherited bundle children', async () => {
    const value = {
        ...basket(),
        productItems: [
            basket().productItems[0],
            { itemId: 'pickup', productId: 'pear', quantity: 2, inventoryId: 'pickup-stock' },
            {
                itemId: 'bundle',
                productId: 'hamper',
                quantity: 1,
                inventoryId: 'pickup-stock',
                bundledProductItems: [{ productId: 'pear', quantity: 2 }],
            },
        ],
    };
    read.mockResolvedValue({ data: value });
    write.mockResolvedValue({
        data: {
            ...value,
            lastModified: 'v2',
            productItems: value.productItems.map((item) =>
                item.itemId === 'line' ? { ...item, productId: 'pear' } : item
            ),
        },
    });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).resolves.toMatchObject({
        lastModified: 'v2',
    });
    expect(write).toHaveBeenCalledTimes(1);
});
it('charges inherited bundle-component demand to the same inventory budget', async () => {
    const value = {
        ...basket(),
        productItems: [
            basket().productItems[0],
            {
                itemId: 'bundle',
                productId: 'hamper',
                quantity: 1,
                bundledProductItems: [{ productId: 'pear', quantity: 2 }],
            },
        ],
    };
    read.mockResolvedValue({ data: value });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_UNAVAILABLE',
    });
    expect(write).not.toHaveBeenCalled();
});

it('does not treat a selected store stock read as native assignment of an unassigned line', async () => {
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    await expect(applyCartSubstitution(new RouterContextProvider(), { ...intent, storeId: 'B' })).rejects.toMatchObject(
        { code: 'CART_SUBSTITUTION_UNSUPPORTED' }
    );
    expect(write).not.toHaveBeenCalled();
});

it('shares the native default-stock budget with lines that name that same inventory explicitly', async () => {
    const value = {
        ...basket(),
        productItems: [
            basket().productItems[0],
            { itemId: 'explicit-site', productId: 'pear', quantity: 2, inventoryId: 'site' },
        ],
    };
    read.mockResolvedValue({ data: value });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_UNAVAILABLE',
    });
    expect(write).not.toHaveBeenCalled();
});

it('rejects a stale picker when fresh native source stock recovers before confirmation', async () => {
    sourceRead.mockResolvedValue({
        data: {
            id: 'apple',
            primaryCategoryId: 'fruit',
            type: { item: true },
            inventory: { id: 'site', orderable: true, stockLevel: 20, ats: 20 },
        },
    });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTES_NOT_NEEDED',
    });
    expect(write).not.toHaveBeenCalled();
});
it('rejects newly configured source options before writing', async () => {
    sourceRead.mockResolvedValue({
        data: {
            id: 'apple',
            primaryCategoryId: 'fruit',
            type: { item: true },
            options: [{ id: 'configured' }],
            inventory: { id: 'site', orderable: false, stockLevel: 0, ats: 0 },
        },
    });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTES_NOT_NEEDED',
    });
    expect(write).not.toHaveBeenCalled();
});

it('replaces a server-verified retained A line at B with one native PATCH and preserved metadata', async () => {
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    vi.mocked(canResolveRetainedCartLine).mockResolvedValue(true);
    const value = {
        ...basket(),
        productItems: basket().productItems.map((item) => ({
            ...item,
            inventoryId: item.itemId === 'line' ? 'stock-A' : 'stock-B',
        })),
    };
    read.mockResolvedValue({ data: value });
    write.mockResolvedValue({
        data: {
            ...value,
            lastModified: 'v2',
            productItems: value.productItems.map((item) =>
                item.itemId === 'line' ? { ...item, productId: 'pear', inventoryId: 'stock-B' } : item
            ),
        },
    });
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        { ...candidate(), inventory: { id: 'stock-B', orderable: true, stockLevel: 3, ats: 3 } },
    ]);
    vi.mocked(fetchInventoryRecords).mockResolvedValue(
        new Map([
            ['apple', { id: 'stock-B', orderable: true, stockLevel: 0, ats: 0 }],
            ['pear', { id: 'stock-B', orderable: true, stockLevel: 3, ats: 3 }],
        ])
    );
    await expect(
        applyCartSubstitution(new RouterContextProvider(), { ...intent, storeId: 'B' })
    ).resolves.toMatchObject({ lastModified: 'v2' });
    expect(write).toHaveBeenCalledExactlyOnceWith({
        params: { path: { basketId: 'cart', itemId: 'line' } },
        signal: undefined,
        body: { productId: 'pear', quantity: 2, inventoryId: 'stock-B' },
    });
});

it('replaces an exact variant with an explicitly chosen concrete variant in one native PATCH without store-switch features', async () => {
    sourceRead.mockResolvedValue({
        data: {
            id: 'apple',
            primaryCategoryId: 'fruit',
            type: { variant: true },
            master: { masterId: 'source-master' },
            variationValues: { size: 's' },
            inventory: { id: 'site', orderable: false, stockLevel: 0, ats: 0 },
        },
    });
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        {
            ...candidate(),
            type: { variant: true },
            master: { masterId: 'target-master' },
            variationValues: { color: 'blue', size: 'm' },
        },
    ]);
    const result = await applyCartSubstitution(new RouterContextProvider(), intent);
    expect(write).toHaveBeenCalledExactlyOnceWith({
        params: { path: { basketId: 'cart', itemId: 'line' } },
        signal: undefined,
        body: { productId: 'pear', quantity: 2 },
    });
    expect(result.productItems?.[0]).toMatchObject({
        itemId: 'line',
        productId: 'pear',
        quantity: 2,
        shipmentId: 'pickup',
        gift: true,
        giftMessage: 'Keep me',
    });
    expect(getLocalInventoryContext).toHaveReturnedWith(null);
});

it.each([
    'stock-A',
    undefined,
])('preserves native %s assignment despite a different legacy browsing preference', async (inventoryId) => {
    vi.mocked(getConfig).mockReturnValue({
        pages: { cart: { enableSubstitutions: true, nativeCrossProductReplacementVerified: true } },
        features: { localInventory: { enabled: true } },
    } as ReturnType<typeof getConfig>);
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    const value = basket();
    const productItems = value.productItems.map((line) => ({ ...line, inventoryId }));
    read.mockResolvedValue({ data: { ...value, productItems } });
    write.mockResolvedValue({
        data: {
            ...value,
            lastModified: 'v2',
            productItems: productItems.map((line) => (line.itemId === 'line' ? { ...line, productId: 'pear' } : line)),
        },
    });
    vi.mocked(fetchInventoryRecords).mockResolvedValue(
        new Map([
            ['apple', { id: 'stock-A', orderable: false, stockLevel: 0, ats: 0 }],
            ['pear', { id: 'stock-A', orderable: true, stockLevel: 3, ats: 3 }],
        ])
    );
    const result = await applyCartSubstitution(new RouterContextProvider(), intent);
    expect(result.productItems?.[0].inventoryId).toBe(inventoryId);
    expect(write).toHaveBeenCalledExactlyOnceWith({
        params: { path: { basketId: 'cart', itemId: 'line' } },
        signal: undefined,
        body: { productId: 'pear', quantity: 2 },
    });
    expect(fetchProductsByIds).toHaveBeenCalledWith(
        expect.anything(),
        ['pear'],
        { currency: 'GBP', ...(inventoryId ? { inventoryIds: [inventoryId] } : {}) },
        { readCache: 'bypass', signal: undefined, inventorySource: 'native' }
    );
    expect(canResolveRetainedCartLine).not.toHaveBeenCalled();
    if (inventoryId)
        expect(fetchInventoryRecords).toHaveBeenCalledWith(expect.anything(), ['apple', 'pear'], inventoryId, {
            signal: undefined,
        });
    else expect(fetchInventoryRecords).not.toHaveBeenCalled();
});

it.each([
    { orderable: true, ats: 10, stockLevel: 0, backorderable: true },
    { orderable: true, ats: 999999, stockLevel: 0 },
])('does not replace source stock which native site ATS still permits: %j', async (inventory) => {
    sourceRead.mockResolvedValue({
        data: {
            id: 'apple',
            primaryCategoryId: 'fruit',
            type: { item: true },
            inventory: { id: 'site', ...inventory },
        },
    });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTES_NOT_NEEDED',
    });
    expect(write).not.toHaveBeenCalled();
});

it('allows native site ATS for a backorderable candidate and preserves the single-write contract', async () => {
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        { ...candidate(), inventory: { id: 'site', orderable: true, ats: 10, stockLevel: 0, backorderable: true } },
    ]);
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).resolves.toMatchObject({
        lastModified: 'v2',
    });
    expect(write).toHaveBeenCalledTimes(1);
});

it('validates an explicitly assigned site-delivery replacement against native ATS', async () => {
    const value = {
        ...basket(),
        productItems: basket().productItems.map((line) => ({ ...line, inventoryId: 'site' })),
    };
    read.mockResolvedValue({ data: value });
    const result = {
        ...updated(),
        productItems: updated().productItems.map((line) => ({ ...line, inventoryId: 'site' })),
    };
    write.mockResolvedValue({ data: result });
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        { ...candidate(), inventory: { id: 'site', orderable: true, ats: 10, stockLevel: 0, backorderable: true } },
    ]);
    vi.mocked(fetchInventoryRecords).mockResolvedValue(
        new Map([
            ['apple', { id: 'site', orderable: false, ats: 0, stockLevel: 0 }],
            ['pear', { id: 'site', orderable: true, ats: 10, stockLevel: 0 }],
        ])
    );
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).resolves.toEqual(result);
    expect(write).toHaveBeenCalledOnce();
});

it.each([false, true])('applies substitutions only for the CCT-owned basket (foreign=%s)', async (foreign) => {
    const usid = '00000000-0000-4000-8000-000000000001';
    const owner = usid.replaceAll('-', '');
    const clients = createApiClients(new RouterContextProvider());
    vi.mocked(createApiClients).mockReturnValue({
        ...clients,
        auth: { normalizeUUID: (id: string) => id.replaceAll('-', '') },
    } as never);
    vi.mocked(getAuth).mockReturnValue({ authMode: 'client-context-token', usid, userType: 'guest' } as never);
    read.mockResolvedValue({ data: { ...basket(), customerInfo: { customerId: foreign ? 'other' : owner } } });
    write.mockResolvedValue({ data: { ...updated(), customerInfo: { customerId: owner } } });
    if (foreign) {
        await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
            code: 'CART_SUBSTITUTION_STALE',
        });
        expect(write).not.toHaveBeenCalled();
    } else
        await expect(applyCartSubstitution(new RouterContextProvider(), intent)).resolves.toMatchObject({
            customerInfo: { customerId: owner },
        });
});

it('validates only the explicitly chosen native SKU, without re-running category search or a six-result shortlist', async () => {
    await applyCartSubstitution(new RouterContextProvider(), intent);
    expect(fetchProductsByIds).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        ['pear'],
        { currency: 'GBP' },
        { readCache: 'bypass', signal: undefined, inventorySource: 'native' }
    );
    expect(sourceRead).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledOnce();
});
it('rejects an arbitrary chosen SKU even when it has stock and a valid price', async () => {
    vi.mocked(fetchProductsByIds).mockResolvedValue([{ ...candidate(), primaryCategoryId: 'household' }]);
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_UNAVAILABLE',
    });
    expect(write).not.toHaveBeenCalled();
});
it('accepts a native descendant of the source category', async () => {
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        {
            ...candidate(),
            primaryCategoryId: 'pears',
            primaryCategory: { id: 'pears', parentCategoryTree: [{ id: 'fruit' }] },
        },
    ]);
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).resolves.toMatchObject({
        lastModified: 'v2',
    });
});
it('reads the native master category for a concrete variant without a category', async () => {
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        { ...candidate(), primaryCategoryId: undefined, type: { variant: true }, master: { masterId: 'pear-master' } },
    ]);
    sourceRead
        .mockResolvedValueOnce({
            data: {
                id: 'apple',
                primaryCategoryId: 'fruit',
                type: { item: true },
                inventory: { id: 'site', orderable: false, ats: 0, stockLevel: 0 },
            },
        })
        .mockResolvedValueOnce({ data: { id: 'pear-master', primaryCategoryId: 'fruit' } });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).resolves.toMatchObject({
        lastModified: 'v2',
    });
    expect(sourceRead).toHaveBeenLastCalledWith(
        expect.objectContaining({
            params: { path: { id: 'pear-master' }, query: { currency: 'GBP', expand: ['primary_category'] } },
        })
    );
});

it('uses the discovery error class when a fresh source no longer needs substitution', async () => {
    sourceRead.mockResolvedValue({
        data: {
            id: 'apple',
            primaryCategoryId: 'fruit',
            type: { item: true },
            inventory: { id: 'site', orderable: true, stockLevel: 20, ats: 20 },
        },
    });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toBeInstanceOf(
        CartSubstituteError
    );
});

it.each([undefined, false])('rejects an unrelated product PATCH unless the tenant is verified (%s)', async (value) => {
    const config = getConfig(new RouterContextProvider());
    vi.mocked(getConfig).mockReturnValue({
        ...config,
        pages: { ...config.pages, cart: { ...config.pages.cart, nativeCrossProductReplacementVerified: value } },
    });
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_UNSUPPORTED',
        status: 422,
    });
    expect(write).not.toHaveBeenCalled();
});
it('permits a documented same-master variation PATCH without the tenant capability', async () => {
    const config = getConfig(new RouterContextProvider());
    vi.mocked(getConfig).mockReturnValue({
        ...config,
        pages: { ...config.pages, cart: { ...config.pages.cart, nativeCrossProductReplacementVerified: false } },
    });
    sourceRead.mockResolvedValue({
        data: {
            id: 'apple',
            type: { variant: true },
            master: { masterId: 'fruit-master' },
            primaryCategoryId: 'fruit',
            inventory: { id: 'site', orderable: false, ats: 0, stockLevel: 0 },
        },
    });
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        { ...candidate(), type: { variant: true }, master: { masterId: 'fruit-master' } },
    ]);
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).resolves.toEqual(updated());
    expect(write).toHaveBeenCalledOnce();
});

it.each([undefined, false])('keeps replacement disabled without explicit merchant opt-in: %s', async (enabled) => {
    const config = getConfig(new RouterContextProvider());
    vi.mocked(getConfig).mockReturnValue({
        ...config,
        pages: { ...config.pages, cart: { ...config.pages.cart, enableSubstitutions: enabled } },
    });
    vi.mocked(createApiClients).mockClear();
    await expect(applyCartSubstitution(new RouterContextProvider(), intent)).rejects.toMatchObject({
        code: 'CART_SUBSTITUTIONS_DISABLED',
        status: 404,
    });
    expect(createApiClients).not.toHaveBeenCalled();
});
