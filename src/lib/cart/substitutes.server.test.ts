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
import { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { createApiClients } from '@/lib/api-clients.server';
import { fetchProductsByIds } from '@/lib/api/products.server';
import { getBasket, basketMetadataContext } from '@/middlewares/basket.server';
import { getAuth } from '@/middlewares/auth.server';
import { getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { fetchInventoryRecords, type ShopperBasketsV2 } from '@/scapi';
import { readCartSubstitutes } from './substitutes.server';
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(),
}));
vi.mock('@/lib/api/products.server', () => ({ fetchProductsByIds: vi.fn() }));
vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@/middlewares/basket.server', async (original) => ({
    ...(await original<typeof import('@/middlewares/basket.server')>()),
    getBasket: vi.fn(),
}));
vi.mock('@/lib/product/local-inventory.server', () => ({ getLocalInventoryContext: vi.fn() }));
vi.mock('@/scapi', async (original) => ({
    ...(await original<typeof import('@/scapi')>()),
    fetchInventoryRecords: vi.fn(),
}));
const basketRead = vi.fn(),
    sourceRead = vi.fn(),
    categoryRead = vi.fn();
const basket = () => ({
    basketId: 'real-cart',
    lastModified: '2026-12-02T23:00:00Z',
    currency: 'GBP',
    customerInfo: { customerId: 'shopper', email: 'private@example.test' },
    productItems: [
        {
            itemId: 'line',
            productId: 'apple',
            quantity: 2,
            inventoryId: getLocalInventoryContext(new RouterContextProvider())?.inventoryId,
        },
        {
            itemId: 'duplicate',
            productId: 'pear',
            quantity: 1,
            optionItems: [{ optionId: 'wrap', optionValueId: 'yes' }],
        },
    ],
});
const sourceProduct = () => ({
    id: 'apple',
    primaryCategoryId: 'fruit',
    type: { item: true },
    inventory: { id: 'site', orderable: false, stockLevel: 0, ats: 0 },
});
const candidate = (id = 'pear') => ({
    primaryCategoryId: 'fruit',
    id,
    name: 'Fresh pears',
    type: { item: true },
    price: 3.75,
    currency: 'GBP',
    inventory: { id: 'site', orderable: true, stockLevel: 100, ats: 100 },
});
beforeEach(() => {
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
    vi.clearAllMocks();
    vi.mocked(getAuth).mockReturnValue({ usid: 'session', customerId: 'shopper', userType: 'guest' } as ReturnType<
        typeof getAuth
    >);
    vi.mocked(getBasket).mockResolvedValue({ current: { basketId: 'real-cart' }, snapshot: null } as Awaited<
        ReturnType<typeof getBasket>
    >);
    vi.mocked(getLocalInventoryContext).mockReturnValue(null);
    basketRead.mockImplementation(() => Promise.resolve({ data: basket() }));
    sourceRead.mockResolvedValue({ data: sourceProduct() });
    categoryRead.mockResolvedValue({
        data: { hits: [{ productId: 'apple' }, { productId: 'pear' }, { productId: 'pear' }] },
    });
    vi.mocked(fetchProductsByIds).mockResolvedValue([candidate()]);
    vi.mocked(fetchInventoryRecords).mockResolvedValue(
        new Map([
            ['apple', { id: 'stock-B', orderable: false, stockLevel: 0, ats: 0 }],
            ['pear', { id: 'stock-B', orderable: true, stockLevel: 3, ats: 3 }],
        ])
    );
    vi.mocked(createApiClients).mockReturnValue({
        shopperBasketsV2: { getBasket: basketRead },
        shopperProducts: { getProduct: sourceRead },
        shopperSearch: { productSearch: categoryRead },
        shopperAvailability: {},
        shopperStores: {
            getStores: vi
                .fn()
                .mockResolvedValue({ data: { data: [{ id: 'B', name: 'Central store', inventoryId: 'stock-B' }] } }),
        },
    } as unknown as ReturnType<typeof createApiClients>);
});
it.each([
    'guest',
    'registered',
] as const)('uses real current %s basket/category/currency without requiring store-switch gates or writing state', async (userType) => {
    vi.mocked(getAuth).mockReturnValue({ usid: 'session', customerId: 'shopper', userType } as ReturnType<
        typeof getAuth
    >);
    const value = await readCartSubstitutes(new RouterContextProvider(), 'line');
    expect(value.products).toEqual([{ productId: 'pear', name: 'Fresh pears', unitPrice: 3.75, image: undefined }]);
    expect(value.storeId).toBeUndefined();
    expect(categoryRead).toHaveBeenCalledWith({
        params: { query: { refine: ['cgid=fruit'], limit: 24, currency: 'GBP' } },
    });
    expect(getBasket).toHaveBeenCalledWith(expect.anything(), { ensureBasket: false });
    expect(basketRead).toHaveBeenCalledTimes(2);
    expect(fetchInventoryRecords).not.toHaveBeenCalled();
    expect(JSON.stringify(value)).not.toMatch(/private@example|customerInfo|optionValueId/);
    expect(vi.mocked(createApiClients).mock.calls.every(([, policy]) => policy?.readCache === 'bypass')).toBe(true);
});
it('uses native master category for an exact variant with no category', async () => {
    sourceRead
        .mockResolvedValueOnce({
            data: {
                ...sourceProduct(),
                type: { variant: true },
                primaryCategoryId: undefined,
                master: { masterId: 'apple-master' },
            },
        })
        .mockResolvedValueOnce({ data: { id: 'apple-master', primaryCategoryId: 'fruit' } });
    expect((await readCartSubstitutes(new RouterContextProvider(), 'line')).categoryId).toBe('fruit');
    expect(sourceRead.mock.calls[1][0].params.path.id).toBe('apple-master');
});
it('requires stock for replacement quantity plus existing duplicate demand at the actual selected store', async () => {
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    expect((await readCartSubstitutes(new RouterContextProvider(), 'line')).products).toHaveLength(1);
    vi.mocked(fetchInventoryRecords).mockResolvedValue(
        new Map([
            ['apple', { id: 'stock-B', orderable: false, stockLevel: 0, ats: 0 }],
            ['pear', { id: 'stock-B', orderable: true, stockLevel: 2, ats: 2 }],
        ])
    );
    expect((await readCartSubstitutes(new RouterContextProvider(), 'line')).products).toHaveLength(0);
});
it.each([
    { type: { master: true } },
    { options: [{ id: 'wrap' }] },
    { price: undefined },
    { price: NaN },
    { price: -1 },
    { currency: 'EUR' },
    { minOrderQuantity: 3 },
    { type: { bundle: true } },
    { c_hideFromSearchResults: true },
])('omits non-concrete/configurable/unusable native candidates: %j', async (change) => {
    vi.mocked(fetchProductsByIds).mockResolvedValue([{ ...candidate(), ...change }]);
    expect((await readCartSubstitutes(new RouterContextProvider(), 'line')).products).toHaveLength(0);
});
it('rejects concurrent edits and changed shopper identity after reads', async () => {
    basketRead
        .mockResolvedValueOnce({ data: basket() })
        .mockResolvedValueOnce({ data: { ...basket(), lastModified: 'new' } });
    await expect(readCartSubstitutes(new RouterContextProvider(), 'line')).rejects.toThrow('CART_SUBSTITUTES_STALE');
    categoryRead.mockImplementationOnce(() => {
        vi.mocked(getAuth).mockReturnValue({ usid: 'other', customerId: 'shopper', userType: 'guest' } as ReturnType<
            typeof getAuth
        >);
        return Promise.resolve({ data: { hits: [] } });
    });
    await expect(readCartSubstitutes(new RouterContextProvider(), 'line')).rejects.toThrow('CART_SUBSTITUTES_STALE');
});
it('rejects another shopper basket and missing/bonus items before category discovery', async () => {
    basketRead.mockResolvedValueOnce({ data: { ...basket(), customerInfo: { customerId: 'other' } } });
    await expect(readCartSubstitutes(new RouterContextProvider(), 'line')).rejects.toThrow('CART_SUBSTITUTES_STALE');
    await expect(readCartSubstitutes(new RouterContextProvider(), 'missing')).rejects.toThrow(
        'CART_SUBSTITUTES_UNAVAILABLE'
    );
    expect(categoryRead).not.toHaveBeenCalled();
});
it('cancels without mutating or returning late choices', async () => {
    const controller = new AbortController();
    categoryRead.mockImplementationOnce(() => {
        controller.abort();
        return Promise.resolve({ data: { hits: [] } });
    });
    await expect(readCartSubstitutes(new RouterContextProvider(), 'line', controller.signal)).rejects.toThrow();
    expect(fetchProductsByIds).not.toHaveBeenCalled();
});

it('includes native bundle component demand already present elsewhere in the basket', async () => {
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    const value = basket();
    const withBundle = {
        ...value,
        productItems: [
            ...value.productItems,
            {
                itemId: 'bundle',
                productId: 'bundle-sku',
                quantity: 1,
                bundledProductItems: [{ itemId: 'component', productId: 'pear', quantity: 3 }],
            },
        ],
    };
    basketRead.mockResolvedValue({ data: withBundle });
    expect((await readCartSubstitutes(new RouterContextProvider(), 'line')).products).toHaveLength(0);
});

it.each([
    30, 80,
])('reads a %i-line native-shaped basket without per-line catalog requests or changing options', async (count) => {
    const value = basket();
    const large = {
        ...value,
        productItems: [
            ...value.productItems,
            ...Array.from({ length: count - 2 }, (_, index) => ({
                itemId: `extra-${index}`,
                productId: `sku-${index}`,
                quantity: 1,
            })),
        ],
    };
    basketRead.mockImplementation(() => Promise.resolve({ data: structuredClone(large) }));
    const before = structuredClone(large);
    const result = await readCartSubstitutes(new RouterContextProvider(), 'line');
    expect(result.products).toHaveLength(1);
    expect(sourceRead).toHaveBeenCalledTimes(1);
    expect(categoryRead).toHaveBeenCalledTimes(1);
    expect(fetchProductsByIds).toHaveBeenCalledTimes(1);
    expect(basketRead).toHaveBeenCalledTimes(2);
    expect(large).toEqual(before);
});

it('never creates or hydrates a new basket when the current basket is absent', async () => {
    vi.mocked(getBasket).mockResolvedValue({ current: null, snapshot: null, hydrated: false } as Awaited<
        ReturnType<typeof getBasket>
    >);
    const context = new RouterContextProvider();
    context.set(basketMetadataContext, undefined);
    await expect(readCartSubstitutes(context, 'line')).rejects.toMatchObject({
        code: 'CART_SUBSTITUTES_STALE',
    });
    expect(getBasket).toHaveBeenCalledWith(expect.anything(), { ensureBasket: false });
    expect(basketRead).not.toHaveBeenCalled();
    expect(sourceRead).not.toHaveBeenCalled();
});

it.each([
    { inventory: { id: 'site', orderable: true, ats: 50, stockLevel: 50 } },
    { inventory: undefined },
])('does not offer replacement for healthy or unverified native source data: %j', async (patch) => {
    sourceRead.mockResolvedValue({ data: { ...sourceProduct(), ...patch } });
    await expect(readCartSubstitutes(new RouterContextProvider(), 'line')).rejects.toMatchObject({
        code: 'CART_SUBSTITUTES_NOT_NEEDED',
    });
    expect(categoryRead).not.toHaveBeenCalled();
});
it('filters configured native products and unverified default stock', async () => {
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        { ...candidate(), options: [{ id: 'configured' }] },
        { ...candidate('other'), inventory: undefined },
    ]);
    expect((await readCartSubstitutes(new RouterContextProvider(), 'line')).products).toEqual([]);
});

it('overlaps source-product and source-stock reads while retaining native policy validation', async () => {
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    let resolve!: (value: { data: ReturnType<typeof sourceProduct> }) => void;
    const pending = new Promise<{ data: ReturnType<typeof sourceProduct> }>((done) => {
        resolve = done;
    });
    sourceRead.mockReturnValueOnce(pending);
    const result = readCartSubstitutes(new RouterContextProvider(), 'line');
    await vi.waitFor(() =>
        expect(fetchInventoryRecords).toHaveBeenCalledWith(expect.anything(), ['apple'], 'stock-B', {
            signal: undefined,
        })
    );
    resolve({ data: sourceProduct() });
    expect((await result).products.map((item) => item.productId)).toEqual(['pear']);
});

it('overlaps candidate details and candidate stock instead of serializing two native reads', async () => {
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    let resolve!: (value: Awaited<ReturnType<typeof fetchProductsByIds>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof fetchProductsByIds>>>((done) => {
        resolve = done;
    });
    vi.mocked(fetchProductsByIds).mockReturnValueOnce(pending);
    const result = readCartSubstitutes(new RouterContextProvider(), 'line');
    await vi.waitFor(() =>
        expect(fetchInventoryRecords).toHaveBeenCalledWith(expect.anything(), ['pear'], 'stock-B', {
            signal: undefined,
        })
    );
    resolve([candidate()]);
    expect((await result).products.map((item) => item.productId)).toEqual(['pear']);
});

it('expands native category masters into explicit concrete variants with distinguishable native labels', async () => {
    sourceRead
        .mockResolvedValueOnce({
            data: {
                ...sourceProduct(),
                type: { variant: true },
                primaryCategoryId: undefined,
                master: { masterId: 'source-master' },
            },
        })
        .mockResolvedValueOnce({ data: { id: 'source-master', primaryCategoryId: 'shirts' } });
    categoryRead.mockResolvedValue({ data: { hits: [{ productId: 'shirt-master' }] } });
    const master = {
        id: 'shirt-master',
        primaryCategoryId: 'shirts',
        type: { master: true },
        variants: [
            { productId: 'shirt-blue-m', variationValues: { color: 'blue', size: 'm' } },
            { productId: 'shirt-red-l', variationValues: { color: 'red', size: 'l' } },
        ],
        variationAttributes: [
            {
                id: 'color',
                name: 'Colour',
                values: [
                    { value: 'blue', name: 'Blue' },
                    { value: 'red', name: 'Red' },
                ],
            },
            {
                id: 'size',
                name: 'Size',
                values: [
                    { value: 'm', name: 'Medium' },
                    { value: 'l', name: 'Large' },
                ],
            },
        ],
    };
    vi.mocked(fetchProductsByIds)
        .mockResolvedValueOnce([master])
        .mockResolvedValueOnce([
            {
                ...candidate('shirt-blue-m'),
                primaryCategoryId: undefined,
                master: { masterId: 'shirt-master' },
                name: 'Everyday shirt',
                type: { variant: true },
                variationAttributes: [],
                variationValues: {},
            },
            {
                ...candidate('shirt-red-l'),
                primaryCategoryId: undefined,
                master: { masterId: 'shirt-master' },
                name: 'Everyday shirt',
                type: { variant: true },
            },
        ]);
    const result = await readCartSubstitutes(new RouterContextProvider(), 'line');
    expect(result.products.map(({ productId, name }) => ({ productId, name }))).toEqual([
        { productId: 'shirt-blue-m', name: 'Everyday shirt — Colour: Blue, Size: Medium (shirt-blue-m)' },
        { productId: 'shirt-red-l', name: 'Everyday shirt — Colour: Red, Size: Large (shirt-red-l)' },
    ]);
    expect(fetchProductsByIds).toHaveBeenNthCalledWith(
        2,
        expect.anything(),
        ['shirt-blue-m', 'shirt-red-l'],
        { currency: 'GBP' },
        { readCache: 'bypass', inventorySource: 'native' }
    );
    expect(result.storeId).toBeUndefined();
    expect(fetchInventoryRecords).not.toHaveBeenCalled();
    expect(sourceRead).toHaveBeenCalledTimes(2);
    expect(basketRead).toHaveBeenCalledTimes(2);
});

it('uses native represented-product references for a variation-group hit without inventing SKU combinations', async () => {
    categoryRead.mockResolvedValue({
        data: {
            hits: [
                { productId: 'configured-master', representedProduct: { id: 'paid-option-sku' } },
                {
                    productId: 'shirt-group',
                    representedProduct: { id: 'shirt-blue-m' },
                    representedProducts: [{ id: 'shirt-blue-m' }],
                },
            ],
        },
    });
    vi.mocked(fetchProductsByIds)
        .mockResolvedValueOnce([
            { id: 'configured-master', type: { master: true }, options: [{ id: 'engraving' }] },
            { id: 'shirt-group', type: { variationGroup: true } },
        ])
        .mockResolvedValueOnce([
            {
                ...candidate('shirt-blue-m'),
                name: 'Everyday shirt',
                type: { variant: true },
                variationValues: { size: 'm' },
            },
        ]);
    const result = await readCartSubstitutes(new RouterContextProvider(), 'line');
    expect(result.products).toEqual([
        expect.objectContaining({ productId: 'shirt-blue-m', name: 'Everyday shirt — size: m (shirt-blue-m)' }),
    ]);
    expect(fetchProductsByIds).toHaveBeenNthCalledWith(
        2,
        expect.anything(),
        ['shirt-blue-m'],
        { currency: 'GBP' },
        { readCache: 'bypass', inventorySource: 'native' }
    );
});

it('bounds master expansion to one additional 24-SKU batch and verifies selected-store stock for each concrete choice', async () => {
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    categoryRead.mockResolvedValue({ data: { hits: [{ productId: 'shirt-master' }] } });
    const variantIds = Array.from({ length: 80 }, (_, index) => `shirt-${index}`);
    vi.mocked(fetchProductsByIds)
        .mockResolvedValueOnce([
            { id: 'shirt-master', type: { master: true }, variants: variantIds.map((productId) => ({ productId })) },
        ])
        .mockResolvedValueOnce(variantIds.slice(0, 24).map((id) => ({ ...candidate(id), type: { variant: true } })));
    vi.mocked(fetchInventoryRecords).mockImplementation((_client, ids) =>
        Promise.resolve(
            new Map(
                ids.map((id) => [
                    id,
                    {
                        id: 'stock-B',
                        orderable: id === 'shirt-0',
                        stockLevel: id === 'shirt-0' ? 2 : 0,
                        ats: id === 'shirt-0' ? 2 : 0,
                    },
                ])
            )
        )
    );
    const result = await readCartSubstitutes(new RouterContextProvider(), 'line');
    expect(result.products.map(({ productId }) => productId)).toEqual(['shirt-0']);
    expect(fetchProductsByIds).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetchProductsByIds).mock.calls[1][1]).toEqual(variantIds.slice(0, 24));
    expect(fetchInventoryRecords).toHaveBeenCalledTimes(3);
    expect(fetchInventoryRecords).toHaveBeenLastCalledWith(expect.anything(), variantIds.slice(0, 24), 'stock-B', {
        signal: undefined,
    });
});

it('still excludes configured, non-concrete, wrong-currency and unavailable variant expansion results', async () => {
    categoryRead.mockResolvedValue({ data: { hits: [{ productId: 'shirt-master' }] } });
    const ids = ['configured', 'master', 'currency', 'empty'];
    vi.mocked(fetchProductsByIds)
        .mockResolvedValueOnce([
            { id: 'shirt-master', type: { master: true }, variants: ids.map((productId) => ({ productId })) },
        ])
        .mockResolvedValueOnce([
            { ...candidate('configured'), type: { variant: true }, options: [{ id: 'engraving' }] },
            { ...candidate('master'), type: { master: true } },
            { ...candidate('currency'), type: { variant: true }, currency: 'USD' },
            {
                ...candidate('empty'),
                type: { variant: true },
                inventory: { id: 'site', orderable: false, stockLevel: 0, ats: 0 },
            },
        ]);
    expect((await readCartSubstitutes(new RouterContextProvider(), 'line')).products).toEqual([]);
});

it('keeps an explicit A-line inventory budget when the legacy preferred store is B', async () => {
    vi.mocked(getConfig).mockReturnValue({
        pages: { cart: { enableSubstitutions: true, nativeCrossProductReplacementVerified: true } },
        features: { localInventory: { enabled: true } },
    } as ReturnType<typeof getConfig>);
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    const original = basket();
    const value: ShopperBasketsV2.schemas['Basket'] = {
        ...original,
        productItems: [
            { ...original.productItems[0], inventoryId: 'stock-A' },
            { ...original.productItems[1], inventoryId: 'stock-A' },
            { ...original.productItems[1], itemId: 'other-store', inventoryId: 'stock-B', quantity: 50 },
        ],
    };
    basketRead.mockResolvedValue({ data: value });
    vi.mocked(fetchInventoryRecords).mockResolvedValue(
        new Map([
            ['apple', { id: 'stock-A', orderable: false, stockLevel: 0, ats: 0 }],
            ['pear', { id: 'stock-A', orderable: true, stockLevel: 3, ats: 3 }],
        ])
    );
    const result = await readCartSubstitutes(new RouterContextProvider(), 'line');
    expect(result.products.map(({ productId }) => productId)).toEqual(['pear']);
    expect(result.storeId).toBeUndefined();
    expect(fetchInventoryRecords).toHaveBeenCalledWith(expect.anything(), ['apple'], 'stock-A', { signal: undefined });
    expect(fetchInventoryRecords).toHaveBeenCalledWith(expect.anything(), ['pear'], 'stock-A', { signal: undefined });
    expect(vi.mocked(fetchInventoryRecords).mock.calls.every((call) => call[2] === 'stock-A')).toBe(true);
    expect(fetchProductsByIds).toHaveBeenCalledWith(
        expect.anything(),
        ['pear'],
        { currency: 'GBP' },
        { readCache: 'bypass', inventorySource: 'native' }
    );
});

it('uses native site delivery stock despite an unrelated legacy B preference and still rejects preference changes', async () => {
    vi.mocked(getConfig).mockReturnValue({
        pages: { cart: { enableSubstitutions: true, nativeCrossProductReplacementVerified: true } },
        features: { localInventory: { enabled: true } },
    } as ReturnType<typeof getConfig>);
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    const value = basket();
    value.productItems = value.productItems.map((line) => ({ ...line, inventoryId: undefined }));
    basketRead.mockResolvedValue({ data: value });
    expect((await readCartSubstitutes(new RouterContextProvider(), 'line')).products).toHaveLength(1);
    expect(fetchInventoryRecords).not.toHaveBeenCalled();
    categoryRead.mockImplementationOnce(() => {
        vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'C', inventoryId: 'stock-C' });
        return Promise.resolve({ data: { hits: [{ productId: 'pear' }] } });
    });
    await expect(readCartSubstitutes(new RouterContextProvider(), 'line')).rejects.toThrow('CART_SUBSTITUTES_STALE');
});

it.each([
    { orderable: true, ats: 10, stockLevel: 0, backorderable: true },
    { orderable: true, ats: 999999, stockLevel: 0 },
])('does not suggest unnecessary swaps for native orderable site ATS: %j', async (inventory) => {
    sourceRead.mockResolvedValue({ data: { ...sourceProduct(), inventory: { id: 'site', ...inventory } } });
    await expect(readCartSubstitutes(new RouterContextProvider(), 'line')).rejects.toMatchObject({
        code: 'CART_SUBSTITUTES_NOT_NEEDED',
    });
    expect(categoryRead).not.toHaveBeenCalled();
});

it('accepts an Ecom-orderable site backorder candidate for a genuinely unavailable source', async () => {
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        { ...candidate(), inventory: { id: 'site', orderable: true, ats: 10, stockLevel: 0, backorderable: true } },
    ]);
    expect(
        (await readCartSubstitutes(new RouterContextProvider(), 'line')).products.map(({ productId }) => productId)
    ).toEqual(['pear']);
});

it('offers a backorderable native site-delivery replacement using ATS rather than physical stock', async () => {
    const value = {
        ...basket(),
        productItems: basket().productItems.map((line) => ({ ...line, inventoryId: 'site' })),
    };
    basketRead.mockResolvedValue({ data: value });
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        { ...candidate(), inventory: { id: 'site', orderable: true, ats: 10, stockLevel: 0, backorderable: true } },
    ]);
    vi.mocked(fetchInventoryRecords).mockResolvedValue(
        new Map([
            ['apple', { id: 'site', orderable: false, ats: 0, stockLevel: 0 }],
            ['pear', { id: 'site', orderable: true, ats: 10, stockLevel: 0 }],
        ])
    );
    expect((await readCartSubstitutes(new RouterContextProvider(), 'line')).products.map((p) => p.productId)).toEqual([
        'pear',
    ]);
});

it.each([false, true])('reads substitution choices only for the CCT-owned basket (foreign=%s)', async (foreign) => {
    const usid = '00000000-0000-4000-8000-000000000001';
    const clients = createApiClients(new RouterContextProvider());
    vi.mocked(createApiClients).mockReturnValue({
        ...clients,
        auth: { normalizeUUID: (id: string) => id.replaceAll('-', '') },
    } as never);
    vi.mocked(getAuth).mockReturnValue({ authMode: 'client-context-token', usid, userType: 'guest' } as never);
    basketRead.mockResolvedValue({
        data: { ...basket(), customerInfo: { customerId: foreign ? 'other' : usid.replaceAll('-', '') } },
    });
    if (foreign)
        await expect(readCartSubstitutes(new RouterContextProvider(), 'line')).rejects.toMatchObject({
            code: 'CART_SUBSTITUTES_STALE',
        });
    else
        expect(
            (await readCartSubstitutes(new RouterContextProvider(), 'line')).products.map((p) => p.productId)
        ).toEqual(['pear']);
});

it('excludes secondary-only merchandising matches from the default primary-category replacement policy', async () => {
    vi.mocked(fetchProductsByIds).mockResolvedValue([{ ...candidate(), primaryCategoryId: 'household' }]);
    expect((await readCartSubstitutes(new RouterContextProvider(), 'line')).products).toEqual([]);
});

it('reads missing native variant categories without qualifying metadata against a legacy browsing store', async () => {
    vi.mocked(getConfig).mockReturnValue({
        pages: { cart: { enableSubstitutions: true, nativeCrossProductReplacementVerified: true } },
        features: { localInventory: { enabled: true } },
    } as never);
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'B', inventoryId: 'stock-B' });
    vi.mocked(fetchProductsByIds)
        .mockResolvedValueOnce([
            {
                ...candidate(),
                primaryCategoryId: undefined,
                type: { variant: true },
                master: { masterId: 'pear-master' },
            },
        ])
        .mockResolvedValueOnce([{ id: 'pear-master', primaryCategoryId: 'fruit' }]);
    const result = await readCartSubstitutes(new RouterContextProvider(), 'line');
    expect(result.products[0]?.productId).toBe('pear');
    expect(fetchProductsByIds).toHaveBeenLastCalledWith(
        expect.anything(),
        ['pear-master'],
        { currency: 'GBP', expand: ['primary_category'] },
        { readCache: 'bypass', inventorySource: 'native' }
    );
});

it('does not discover unrelated-product swaps when the tenant capability is missing', async () => {
    const config = getConfig(new RouterContextProvider());
    vi.mocked(getConfig).mockReturnValue({
        ...config,
        pages: { ...config.pages, cart: { ...config.pages.cart, nativeCrossProductReplacementVerified: undefined } },
    });
    const result = await readCartSubstitutes(new RouterContextProvider(), 'line');
    expect(result.products).toEqual([]);
});

it('discovers same-master variants without the tenant cross-product capability', async () => {
    const config = getConfig(new RouterContextProvider());
    vi.mocked(getConfig).mockReturnValue({
        ...config,
        pages: { ...config.pages, cart: { ...config.pages.cart, nativeCrossProductReplacementVerified: false } },
    });
    sourceRead
        .mockResolvedValueOnce({
            data: { ...sourceProduct(), type: { variant: true }, master: { masterId: 'fruit-master' } },
        })
        .mockResolvedValueOnce({
            data: {
                id: 'fruit-master',
                type: { master: true },
                primaryCategoryId: 'fruit',
                variants: [{ productId: 'pear' }],
            },
        });
    vi.mocked(fetchProductsByIds).mockResolvedValue([
        { ...candidate(), type: { variant: true }, master: { masterId: 'fruit-master' } },
    ]);
    expect(
        (await readCartSubstitutes(new RouterContextProvider(), 'line')).products.map((product) => product.productId)
    ).toEqual(['pear']);
    expect(categoryRead).not.toHaveBeenCalled();
});

it('passes the discovery cancellation scope to native reads', async () => {
    const signal = new AbortController().signal;
    await readCartSubstitutes(new RouterContextProvider(), 'line', signal);
    for (const [options] of basketRead.mock.calls) expect(options.signal).toBe(signal);
    for (const [options] of sourceRead.mock.calls) expect(options.signal).toBe(signal);
    for (const [options] of categoryRead.mock.calls) expect(options.signal).toBe(signal);
    for (const [, , , options] of vi.mocked(fetchProductsByIds).mock.calls) expect(options?.signal).toBe(signal);
});

it.each([undefined, false])('keeps discovery disabled without explicit merchant opt-in: %s', async (enabled) => {
    const config = getConfig(new RouterContextProvider());
    vi.mocked(getConfig).mockReturnValue({
        ...config,
        pages: { ...config.pages, cart: { ...config.pages.cart, enableSubstitutions: enabled } },
    });
    vi.mocked(createApiClients).mockClear();
    await expect(readCartSubstitutes(new RouterContextProvider(), 'line')).rejects.toMatchObject({
        code: 'CART_SUBSTITUTIONS_DISABLED',
        status: 404,
    });
    expect(createApiClients).not.toHaveBeenCalled();
});
