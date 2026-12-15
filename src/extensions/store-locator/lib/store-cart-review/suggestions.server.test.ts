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
import { beforeEach, it, expect, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { createApiClients } from '@/lib/api-clients.server';
import { fetchProductsByIds } from '@/lib/api/products.server';
import { fetchProductRecommendations } from '@/lib/product/recommendations.server';
import { assessCurrentStoreCart, readCurrentStoreCartSnapshot } from './service.server';
import { suggestStoreCartReplacements } from './suggestions.server';
import { reviewFixture } from '@/extensions/store-locator/components/store-cart-review/review.fixture';
import type { ShopperProducts } from '@/scapi';
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@/lib/api/products.server', () => ({ fetchProductsByIds: vi.fn() }));
vi.mock('@/lib/product/recommendations.server', () => ({ fetchProductRecommendations: vi.fn() }));
vi.mock('./service.server', () => ({ assessCurrentStoreCart: vi.fn(), readCurrentStoreCartSnapshot: vi.fn() }));
const nativeProduct = vi.fn(),
    search = vi.fn(),
    availability = vi.fn();
const candidate = (
    id: string,
    overrides: Partial<ShopperProducts.schemas['Product']> = {}
): ShopperProducts.schemas['Product'] => ({
    id,
    name: id,
    type: { item: true },
    price: 3,
    currency: 'GBP',
    minOrderQuantity: 1,
    stepQuantity: 1,
    ...overrides,
});
const request = new Request('http://localhost:5277/resource/store-cart-review?itemId=line-0');
let products: ShopperProducts.schemas['Product'][];
let stock: Record<string, number>;
beforeEach(() => {
    vi.clearAllMocks();
    products = [candidate('good')];
    stock = { good: 10 };
    const assessment = reviewFixture(1);
    vi.mocked(assessCurrentStoreCart).mockResolvedValue(assessment);
    vi.mocked(readCurrentStoreCartSnapshot).mockResolvedValue({
        identity: 'shopper',
        nativeContext: {},
        selection: assessment.selection,
        basket: {
            basketId: assessment.basketId,
            currency: 'GBP',
            productItems: [{ itemId: 'line-0', productId: 'sku-0', quantity: 1, inventoryId: 'A' }],
        },
    });
    nativeProduct.mockResolvedValue({ data: candidate('sku-0', { primaryCategoryId: 'fruit' }) });
    search.mockResolvedValue({ data: { hits: [{ productId: 'good' }] } });
    availability.mockImplementation(({ params }: { params: { query: { productIds: string[] } } }) =>
        Promise.resolve({
            data: {
                data: params.query.productIds.map((id) => ({
                    id,
                    inventories: [
                        {
                            id: 'stock-B',
                            stockLevel: stock[id] ?? 0,
                            ats: stock[id] ?? 0,
                            orderable: (stock[id] ?? 0) > 0,
                        },
                    ],
                })),
            },
        })
    );
    vi.mocked(createApiClients).mockReturnValue({
        shopperProducts: { getProduct: nativeProduct },
        shopperSearch: { productSearch: search },
        shopperAvailability: { getAvailability: availability },
    } as unknown as ReturnType<typeof createApiClients>);
    vi.mocked(fetchProductRecommendations).mockResolvedValue({ recs: [{ productId: 'good' }] });
    vi.mocked(fetchProductsByIds).mockImplementation((_context, ids) =>
        Promise.resolve(products.filter((product) => ids.includes(product.id)))
    );
});
const run = () => suggestStoreCartReplacements(new RouterContextProvider(), request, reviewFixture(1), 'line-0');
it('uses authenticated source products and explicit B stock, returning native prices without customer data', async () => {
    const result = await run();
    expect(result.products).toEqual([{ productId: 'good', name: 'good', unitPrice: 3, currency: 'GBP' }]);
    expect(result.assessmentId).toBe('assessment-B');
    expect(availability).toHaveBeenCalledWith({
        params: { query: { productIds: ['good'], inventoryIds: ['stock-B'] } },
    });
    expect(search).not.toHaveBeenCalled();
    expect(createApiClients).toHaveBeenCalledWith(expect.anything(), { readCache: 'bypass' });
    expect(fetchProductsByIds).toHaveBeenCalledWith(expect.anything(), expect.any(Array), expect.anything(), {
        readCache: 'bypass',
    });
    expect(JSON.stringify(result)).not.toContain('shopper');
});
it('falls back to same-category search when every Einstein suggestion is unavailable', async () => {
    vi.mocked(fetchProductRecommendations).mockResolvedValue({ recs: [{ productId: 'sold' }] });
    products = [candidate('sold'), candidate('good')];
    const result = await run();
    expect(result.source).toBe('category');
    expect(result.products.map((product) => product.productId)).toEqual(['good']);
    expect(search).toHaveBeenCalledWith({ params: { query: { refine: ['cgid=fruit'], limit: 24, currency: 'GBP' } } });
});
it('includes existing cart demand for a suggested SKU before declaring replacement stock sufficient', async () => {
    const snapshot = await readCurrentStoreCartSnapshot(new RouterContextProvider());
    snapshot.basket.productItems?.push({ itemId: 'existing', productId: 'good', quantity: 2, inventoryId: 'stock-B' });
    stock.good = 2;
    const result = await run();
    expect(result.products).toEqual([]);
});
it('excludes unpriced/master/configurable/wrong-currency products and accepts a native zero price', async () => {
    products = [
        candidate('unpriced', { price: undefined }),
        candidate('master', { type: { master: true } }),
        candidate('option', { options: [{ id: 'wrap', name: 'Wrap', values: [] }] }),
        candidate('usd', { currency: 'USD' }),
        candidate('zero', { price: 0 }),
    ];
    vi.mocked(fetchProductRecommendations).mockResolvedValue({
        recs: products.map((product) => ({ productId: product.id })),
    });
    stock = Object.fromEntries(products.map((product) => [product.id, 10]));
    const result = await run();
    expect(result.products.map((product) => [product.productId, product.unitPrice])).toEqual([['zero', 0]]);
});
it('supports exact fractional quantity constraints and combined demand', async () => {
    const snapshot = await readCurrentStoreCartSnapshot(new RouterContextProvider());
    const line = snapshot.basket.productItems?.[0];
    if (!line) throw new Error('Missing line');
    line.quantity = 0.3;
    const assessment = reviewFixture(1);
    const source = assessment.lines[0];
    if (!source) throw new Error('Missing assessment line');
    source.quantity = 0.3;
    source.skuQuantity = 0.3;
    vi.mocked(assessCurrentStoreCart).mockResolvedValue(assessment);
    products = [candidate('good', { minOrderQuantity: 0.1, stepQuantity: 0.1 })];
    stock.good = 0.3;
    const result = await suggestStoreCartReplacements(new RouterContextProvider(), request, assessment, 'line-0');
    expect(result.products).toHaveLength(1);
});
it('does not turn stock API failures into no suitable replacements', async () => {
    availability.mockRejectedValue(new Error('inventory service failed'));
    await expect(run()).rejects.toThrow('inventory service failed');
});
it('rejects a browser item outside the current unresolved cart before product/recommender requests', async () => {
    await expect(
        suggestStoreCartReplacements(new RouterContextProvider(), request, reviewFixture(1), 'someone-else')
    ).rejects.toThrow('STORE_CART_STALE');
    expect(nativeProduct).not.toHaveBeenCalled();
    expect(fetchProductRecommendations).not.toHaveBeenCalled();
});
it('rejects changed identity/cart/context after recommendation work', async () => {
    const current = reviewFixture(1);
    current.assessmentId = 'changed';
    vi.mocked(assessCurrentStoreCart).mockResolvedValue(current);
    await expect(run()).rejects.toThrow('STORE_CART_STALE');
});
