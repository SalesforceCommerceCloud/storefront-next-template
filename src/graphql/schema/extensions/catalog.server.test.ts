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
/** Catalog extension: product, products, productRecommendations, productSearch, category and categories. */
import { asApiClients, createRouterContext, serveEngine, type TestGraphql } from '@/graphql/__fixtures__/harness';
import { runWithInjectedExtensions } from '@/graphql/__fixtures__/schema-extensions';
import { describe, expect, test, vi } from 'vitest';
import { parse } from 'graphql';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { ApiError } from '@/scapi';
import { createExecutor } from '@/graphql/execute/local.server';
import type { InProcessDocument } from '@/graphql/types';
import type { SchemaExtension } from '@/graphql/schema/types';
import { ARGUMENT_LIMITS } from '@/graphql/scapi/argument-limits.server';
import { catalogExtension } from './catalog.server';

vi.mock('@/graphql/schema/schema.server', async (importOriginal) =>
    (await import('@/graphql/__fixtures__/schema-extensions')).withInjectedExtensions(await importOriginal())
);

const PRODUCT = { id: 'p1', name: 'Shirt', price: 19.5, currency: 'USD', inventory: { orderable: true, ats: 7 } };
const CATEGORY = { id: 'men', name: 'Men', parentCategoryId: 'root', categories: [{ id: 'men-tops', name: 'Tops' }] };

function stub() {
    const clients = {
        shopperProducts: {
            getProduct: vi.fn((_: unknown) => Promise.resolve({ data: PRODUCT as unknown })),
            getProducts: vi.fn((_: unknown) =>
                Promise.resolve({ data: { data: [PRODUCT, { ...PRODUCT, id: 'p2' }] as unknown[] } })
            ),
            getCategory: vi.fn((_: unknown) => Promise.resolve({ data: CATEGORY as unknown })),
            getCategories: vi.fn((_: unknown) => Promise.resolve({ data: { data: [CATEGORY] as unknown[] } })),
        },
        shopperSearch: {
            productSearch: vi.fn((_: unknown) =>
                Promise.resolve({
                    data: {
                        total: 2,
                        limit: 2,
                        offset: 0,
                        query: 'shirt',
                        hits: [{ productId: 'p1', productName: 'Shirt', price: 5 }],
                        refinements: [
                            {
                                attributeId: 'c_color',
                                label: 'Color',
                                values: [{ value: 'red', label: 'Red', hitCount: 2 }],
                            },
                        ],
                        sortingOptions: [{ id: 'price-low-to-high', label: 'Price' }],
                    } as Record<string, unknown>,
                })
            ),
        },
    };
    return { clients, yoga: serveEngine({ createClients: () => asApiClients(clients) }) };
}

/** Runs a query; `currency` is the request's site-context currency. */
async function run(yoga: TestGraphql, query: string, currency?: string) {
    const routerContext = createRouterContext();
    if (currency) routerContext.set(siteContext, { ...routerContext.get(siteContext), currency } as never);
    const response = await yoga.fetch(
        'http://localhost/en-US/api/graphql',
        {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ query }),
        },
        { routerContext }
    );
    return (await response.json()) as {
        data?: Record<string, any> | null;
        errors?: { message: string; extensions?: { code?: string } }[];
    };
}

describe('customAttributes', () => {
    const withCustom = { ...PRODUCT, c_color: 'red', c_size: 'M', secret: 'x' };

    test('Product.customAttributes returns the requested c_ keys', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getProduct.mockResolvedValueOnce({ data: withCustom });
        const body = await run(yoga, '{ product(id: "p1") { customAttributes(keys: ["c_size", "secret"]) } }');
        expect(body.errors).toBeUndefined();
        expect(body.data?.product.customAttributes).toEqual({ c_size: 'M' });
    });

    test('Product.customAttributes returns every c_ key without keys, and null when there are none', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getProduct.mockResolvedValueOnce({ data: withCustom });
        expect((await run(yoga, '{ product(id: "p1") { customAttributes } }')).data?.product.customAttributes).toEqual({
            c_color: 'red',
            c_size: 'M',
        });
        expect(
            (await run(yoga, '{ product(id: "p1") { customAttributes } }')).data?.product.customAttributes
        ).toBeNull();
    });

    test('ProductHit.customAttributes requests the custom_properties expansion', async () => {
        const { clients, yoga } = stub();
        clients.shopperSearch.productSearch.mockResolvedValueOnce({
            data: { total: 1, hits: [{ productId: 'p1', c_color: 'red', price: 5 }] },
        });
        const body = await run(yoga, '{ productSearch(q: "a") { hits { customAttributes(keys: ["c_color"]) } } }');
        expect(body.errors).toBeUndefined();
        expect(body.data?.productSearch.hits[0].customAttributes).toEqual({ c_color: 'red' });
        const call = clients.shopperSearch.productSearch.mock.calls[0]?.[0] as {
            params: { query: { expand: string[] } };
        };
        expect(call.params.query.expand).toEqual(['custom_properties']);
    });

    test('a search that does not select customAttributes does not request custom_properties', async () => {
        const { clients, yoga } = stub();
        await run(yoga, '{ productSearch(q: "a") { hits { productId } } }');
        const call = clients.shopperSearch.productSearch.mock.calls[0]?.[0] as {
            params: { query: { expand: string[] } };
        };
        expect(call.params.query.expand).toEqual(['none']);
    });
});

describe('Query.product', () => {
    test('forwards the optional SCAPI parameters it is given', async () => {
        const { clients, yoga } = stub();
        const body = await run(
            yoga,
            '{ product(id: "p1", inventoryIds: ["inv"], allImages: true, imgTypes: "large", expand: ["availability"]) { id name } }',
            'EUR'
        );
        expect(body.data?.product).toEqual({ id: 'p1', name: 'Shirt' });
        expect(clients.shopperProducts.getProduct).toHaveBeenCalledWith({
            params: {
                path: { id: 'p1' },
                query: {
                    inventoryIds: ['inv'],
                    allImages: true,
                    imgTypes: 'large',
                    currency: 'EUR',
                    expand: ['availability'],
                },
            },
        });
    });

    test('returns a fractional available-to-sell quantity as a number', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getProduct.mockResolvedValueOnce({
            data: { ...PRODUCT, inventory: { orderable: true, ats: 2.5 } },
        });
        const body = await run(yoga, '{ product(id: "p1") { inventory { orderable ats } } }');
        expect(body.errors).toBeUndefined();
        expect(body.data?.product.inventory).toEqual({ orderable: true, ats: 2.5 });
    });

    test('rejects a blank id without calling SCAPI', async () => {
        const { clients, yoga } = stub();
        const body = await run(yoga, '{ product(id: "  ") { id } }');
        expect(body.errors?.[0]?.message).toBe('Product id must not be blank');
        expect(clients.shopperProducts.getProduct).not.toHaveBeenCalled();
    });

    test('resolves variation values to an empty list when the product and its variants have none', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getProduct.mockResolvedValueOnce({
            data: { ...PRODUCT, variants: [{ productId: 'v1' }] },
        });

        const body = await run(
            yoga,
            '{ product(id: "p1") { variationValues { name } variants { variationValues { name } } } }'
        );

        expect(body.data?.product).toEqual({ variationValues: [], variants: [{ variationValues: [] }] });
    });

    test('masks a SCAPI failure', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getProduct.mockRejectedValueOnce(new Error('upstream secret'));
        const body = await run(yoga, '{ product(id: "p1") { id } }');
        expect(JSON.stringify(body)).not.toContain('upstream secret');
        expect(body.errors).toHaveLength(1);
    });

    test('exposes images, variation attributes and variants as typed fields', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getProduct.mockResolvedValueOnce({
            data: {
                ...PRODUCT,
                imageGroups: [{ viewType: 'large', images: [{ link: 'https://img/1', alt: 'A' }] }],
                variationAttributes: [
                    { id: 'color', name: 'Color', values: [{ name: 'Red', value: 'red', orderable: true }] },
                ],
                variants: [{ productId: 'v1', orderable: true, variationValues: { color: 'red', size: 'M' } }],
            },
        });
        const body = await run(
            yoga,
            '{ product(id: "p1") { imageGroups { viewType images { link alt } } variationAttributes { id values { value orderable } } variants { productId variationValues { name value } } } }'
        );
        expect(body.errors).toBeUndefined();
        expect(body.data?.product.imageGroups[0].images[0]).toEqual({ link: 'https://img/1', alt: 'A' });
        expect(body.data?.product.variationAttributes[0].values[0]).toEqual({ value: 'red', orderable: true });
        expect(body.data?.product.variants[0]).toEqual({
            productId: 'v1',
            variationValues: [
                { name: 'color', value: 'red' },
                { name: 'size', value: 'M' },
            ],
        });
    });

    test('returns empty lists for a product without images or variants', async () => {
        const { yoga } = stub();
        const body = await run(yoga, '{ product(id: "p1") { imageGroups { viewType } variants { productId } } }');
        expect(body.data?.product).toEqual({ imageGroups: [], variants: [] });
    });
});

describe('Product, hit and category fields added for the storefront', () => {
    test('returns inventory, SEO, price and promotion fields and requests their expansions', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getProduct.mockResolvedValueOnce({
            data: {
                ...PRODUCT,
                inventory: {
                    id: 'inv',
                    orderable: true,
                    ats: 7,
                    stockLevel: 9,
                    backorderable: false,
                    preorderable: true,
                },
                inventories: [{ id: 'store1', orderable: false, stockLevel: 0 }],
                pageDescription: 'Desc',
                pageMetaTags: [{ id: 'robots', type: 'name', value: 'index' }],
                slug: 'shirt',
                ean: '123',
                manufacturerName: 'Acme',
                manufacturerSku: 'A-1',
                priceMax: 30,
                pricePerUnit: 2,
                priceRanges: [{ pricebook: 'pb', minPrice: 10, maxPrice: 30 }],
                tieredPrices: [{ pricebook: 'pb', price: 9, quantity: 5 }],
                productPromotions: [{ promotionId: 'promo', calloutMsg: 'Sale', promotionalPrice: 8 }],
                primaryCategory: {
                    id: 'men',
                    name: 'Men',
                    slug: 'men',
                    parentCategoryTree: [{ id: 'root', name: 'Root' }],
                },
                imageGroups: [
                    {
                        viewType: 'swatch',
                        images: [],
                        variationAttributes: [{ id: 'color', values: [{ value: 'red', description: 'Red' }] }],
                    },
                ],
                variants: [
                    {
                        productId: 'v1',
                        tieredPrices: [{ price: 4, quantity: 2 }],
                        productPromotions: [{ promotionId: 'vp' }],
                        variationValues: {},
                    },
                ],
            },
        });
        const body = await run(
            yoga,
            `{ product(id: "p1") {
                inventory { id stockLevel backorderable preorderable } inventories { id stockLevel }
                pageDescription pageMetaTags { id type value } slug ean manufacturerName manufacturerSku
                priceMax pricePerUnit priceRanges { pricebook minPrice maxPrice } tieredPrices { price quantity }
                productPromotions { promotionId calloutMsg promotionalPrice }
                primaryCategory { id slug parentCategoryTree { id name } }
                imageGroups { variationAttributes { id values { value description } } }
                variants { tieredPrices { price } productPromotions { promotionId } }
            } }`
        );
        expect(body.errors).toBeUndefined();
        const product = body.data?.product;
        expect(product.inventory).toEqual({ id: 'inv', stockLevel: 9, backorderable: false, preorderable: true });
        expect(product.inventories).toEqual([{ id: 'store1', stockLevel: 0 }]);
        expect(product.pageMetaTags).toEqual([{ id: 'robots', type: 'name', value: 'index' }]);
        expect([product.slug, product.pageDescription, product.ean, product.priceMax]).toEqual([
            'shirt',
            'Desc',
            '123',
            30,
        ]);
        expect(product.priceRanges).toEqual([{ pricebook: 'pb', minPrice: 10, maxPrice: 30 }]);
        expect(product.tieredPrices).toEqual([{ price: 9, quantity: 5 }]);
        expect(product.productPromotions[0].calloutMsg).toBe('Sale');
        expect(product.primaryCategory.parentCategoryTree).toEqual([{ id: 'root', name: 'Root' }]);
        expect(product.imageGroups[0].variationAttributes[0].values).toEqual([{ value: 'red', description: 'Red' }]);
        expect(product.variants[0]).toEqual({
            tieredPrices: [{ price: 4 }],
            productPromotions: [{ promotionId: 'vp' }],
        });
        const call = clients.shopperProducts.getProduct.mock.calls[0]?.[0] as {
            params: { query: { expand: string[] } };
        };
        const expand = call.params.query.expand;
        expect(expand).toEqual(
            expect.arrayContaining([
                'availability',
                'images',
                'prices',
                'variations',
                'promotions',
                'page_meta_tags',
                'slug',
                'primary_category',
            ])
        );
    });

    test('returns empty lists when the new list fields are absent', async () => {
        const { yoga } = stub();
        const body = await run(
            yoga,
            '{ product(id: "p1") { inventories { id } pageMetaTags { id } priceRanges { pricebook } tieredPrices { price } productPromotions { promotionId } } }'
        );
        expect(body.data?.product).toEqual({
            inventories: [],
            pageMetaTags: [],
            priceRanges: [],
            tieredPrices: [],
            productPromotions: [],
        });
    });

    test('exposes the search hit fields and requests the matching search expansions', async () => {
        const { clients, yoga } = stub();
        clients.shopperSearch.productSearch.mockResolvedValueOnce({
            data: {
                total: 1,
                hits: [
                    {
                        productId: 'm1',
                        hitType: 'master',
                        productType: { master: true },
                        representedProduct: { id: 'v1' },
                        representedProducts: [{ id: 'v1' }, { id: 'v2' }],
                        slug: 'master',
                        priceMax: 20,
                        priceRanges: [{ minPrice: 5, maxPrice: 20 }],
                        tieredPrices: [{ price: 4, quantity: 3 }],
                        productPromotions: [{ promotionId: 'p', calloutMsg: 'Promo' }],
                        imageGroups: [
                            { viewType: 'swatch', images: [], variationAttributes: [{ id: 'color', values: [] }] },
                        ],
                        variationAttributes: [{ id: 'color', values: [{ value: 'red' }] }],
                        variants: [{ productId: 'v1', variationValues: { color: 'red' } }],
                    },
                ],
            } as Record<string, unknown>,
        });
        const body = await run(
            yoga,
            `{ productSearch(q: "x") { hits {
                hitType productType { master } representedProduct { id } representedProducts { id } slug priceMax
                priceRanges { maxPrice } tieredPrices { quantity } productPromotions { calloutMsg }
                imageGroups { viewType variationAttributes { id } } variationAttributes { id values { value } }
                variants { productId variationValues { name value } }
            } } }`
        );
        expect(body.errors).toBeUndefined();
        const hit = body.data?.productSearch.hits[0];
        expect(hit.hitType).toBe('master');
        expect(hit.representedProducts).toEqual([{ id: 'v1' }, { id: 'v2' }]);
        expect(hit.variants[0].variationValues).toEqual([{ name: 'color', value: 'red' }]);
        expect(hit.imageGroups[0].variationAttributes).toEqual([{ id: 'color' }]);
        const call = clients.shopperSearch.productSearch.mock.calls[0]?.[0] as {
            params: { query: { expand: string[] } };
        };
        const expand = call.params.query.expand;
        expect(expand).toEqual(
            expect.arrayContaining(['images', 'variations', 'represented_products', 'prices', 'promotions', 'slug'])
        );
    });

    test('returns empty lists on a hit without the optional lists', async () => {
        const { yoga } = stub();
        const body = await run(
            yoga,
            '{ productSearch(q: "x") { hits { imageGroups { viewType } variants { productId } representedProducts { id } priceRanges { pricebook } } } }'
        );
        expect(body.data?.productSearch.hits[0]).toEqual({
            imageGroups: [],
            variants: [],
            representedProducts: [],
            priceRanges: [],
        });
    });

    test('exposes category description, slug, sub-category count and path', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getCategory.mockResolvedValueOnce({
            data: {
                id: 'men-tops',
                description: 'Tops',
                slug: 'men/tops',
                onlineSubCategoriesCount: 3,
                parentCategoryTree: [{ id: 'men', name: 'Men', slug: 'men' }],
            },
        });
        const body = await run(
            yoga,
            '{ category(id: "men-tops") { description slug onlineSubCategoriesCount parentCategoryTree { id name slug } } }'
        );
        expect(body.data?.category).toEqual({
            description: 'Tops',
            slug: 'men/tops',
            onlineSubCategoriesCount: 3,
            parentCategoryTree: [{ id: 'men', name: 'Men', slug: 'men' }],
        });
    });
});

describe('Query.products', () => {
    test('loads products by trimmed, de-duplicated ids', async () => {
        const { clients, yoga } = stub();
        const body = await run(yoga, '{ products(ids: [" p1", "p2", "p1"]) { id } }', 'USD');
        expect(body.data?.products).toEqual([{ id: 'p1' }, { id: 'p2' }]);
        expect(clients.shopperProducts.getProducts).toHaveBeenCalledWith({
            params: { query: { ids: ['p1', 'p2'], currency: 'USD', expand: ['none'] } },
        });
    });

    test('returns an empty list when SCAPI returns no data', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getProducts.mockResolvedValueOnce({ data: {} as never });
        expect((await run(yoga, '{ products(ids: ["x", "y"]) { id } }')).data).toEqual({ products: [] });
    });

    test('drops ids SCAPI does not know and keeps the requested order', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getProducts.mockResolvedValueOnce({
            data: { data: [{ id: 'p3' }, { id: 'p1' }] as never[] },
        });
        const body = await run(yoga, '{ products(ids: ["p1", "p2", "p3"]) { id } }');
        expect(body.data?.products).toEqual([{ id: 'p1' }, { id: 'p3' }]);
    });

    test('goes through the request loader: shares one getProducts call with product lookups', async () => {
        const { clients, yoga } = stub();
        const body = await run(yoga, '{ a: product(id: "p1") { id } b: products(ids: ["p1", "p2"]) { id } }');
        expect(body.data).toEqual({ a: { id: 'p1' }, b: [{ id: 'p1' }, { id: 'p2' }] });
        expect(clients.shopperProducts.getProducts).toHaveBeenCalledTimes(1);
        expect(clients.shopperProducts.getProduct).not.toHaveBeenCalled();
    });

    test('takes the currency from the site context only: a currency argument is rejected', async () => {
        const { clients, yoga } = stub();
        const body = await run(yoga, '{ products(ids: ["p1", "p2"], currency: "EUR") { id } }', 'USD');
        expect(body.errors).toHaveLength(1);
        expect(clients.shopperProducts.getProducts).not.toHaveBeenCalled();
    });

    test('rejects an id list with no usable id', async () => {
        const { clients, yoga } = stub();
        const body = await run(yoga, '{ products(ids: [" "]) { id } }');
        expect(body.errors?.[0]?.message).toBe('Product ids must include at least one non-blank id');
        expect(clients.shopperProducts.getProducts).not.toHaveBeenCalled();
    });
});

describe('Query.productRecommendations', () => {
    test('rejects a blank id without calling SCAPI', async () => {
        const { clients, yoga } = stub();

        const body = await run(yoga, '{ productRecommendations(id: "  ") { name } }');

        expect(body.errors?.[0]?.message).toBe('Product id must not be blank');
        expect(clients.shopperProducts.getProduct).not.toHaveBeenCalled();
    });

    test('takes no image arguments and no query alias exists on productSearch', async () => {
        const { yoga } = stub();
        const recommendations = await run(yoga, '{ productRecommendations(id: "p1", allImages: true) { name } }');
        expect(recommendations.errors).toHaveLength(1);
        const search = await run(yoga, '{ productSearch(query: "shirt") { total } }');
        expect(search.errors).toHaveLength(1);
    });

    test('expands recommendations on the product and returns them', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getProduct.mockResolvedValueOnce({
            data: {
                ...PRODUCT,
                recommendations: [
                    {
                        name: 'Belt',
                        recommendedItemId: 'p9',
                        recommendationType: { value: 1, displayValue: 'cross-sell' },
                    },
                ],
            },
        });
        const body = await run(
            yoga,
            '{ productRecommendations(id: "p1") { name recommendedItemId recommendationType { value displayValue } } }',
            'USD'
        );
        expect(body.data?.productRecommendations).toEqual([
            { name: 'Belt', recommendedItemId: 'p9', recommendationType: { value: 1, displayValue: 'cross-sell' } },
        ]);
        expect(clients.shopperProducts.getProduct).toHaveBeenCalledWith({
            params: { path: { id: 'p1' }, query: { expand: ['recommendations'], currency: 'USD' } },
        });
    });

    test('returns an empty list for a product with no recommendations or no product', async () => {
        const { clients, yoga } = stub();
        expect((await run(yoga, '{ productRecommendations(id: "p1") { name } }')).data).toEqual({
            productRecommendations: [],
        });
        clients.shopperProducts.getProduct.mockResolvedValueOnce({ data: undefined as never });
        expect((await run(yoga, '{ productRecommendations(id: "p1") { name } }')).data).toEqual({
            productRecommendations: [],
        });
    });
});

describe('Query.productSearch', () => {
    test('keeps the q/limit/offset form', async () => {
        const { clients, yoga } = stub();
        await run(yoga, '{ productSearch(q: "shirt", limit: 3) { total } }');
        expect(clients.shopperSearch.productSearch).toHaveBeenCalledWith({
            params: { query: { q: 'shirt', limit: 3, offset: 0, currency: 'USD', expand: ['none'] } },
        });
    });

    test('forwards q, sort, refinements and orderableOnly as SCAPI refine strings', async () => {
        const { clients, yoga } = stub();
        const body = await run(
            yoga,
            `{ productSearch(
                q: "shirt", sort: "price-low-to-high", expand: ["availability"],
                refine: [{ attributeId: "cgid", values: ["men"] }, { attributeId: "c_color", values: ["red", " blue "] }],
                orderableOnly: true, limit: 5, offset: 10
            ) { total limit offset query hits { productId productName price }
                refinements { attributeId label values { value label hitCount } }
                sortingOptions { id label } } }`,
            'USD'
        );
        expect(body.errors).toBeUndefined();
        expect(clients.shopperSearch.productSearch).toHaveBeenCalledWith({
            params: {
                query: {
                    q: 'shirt',
                    sort: 'price-low-to-high',
                    currency: 'USD',
                    expand: ['availability', 'prices'],
                    refine: ['c_color=blue|red', 'cgid=men', 'orderable_only=true'],
                    limit: 5,
                    offset: 10,
                },
            },
        });
        expect(body.data?.productSearch.refinements[0].values).toEqual([{ value: 'red', label: 'Red', hitCount: 2 }]);
        expect(body.data?.productSearch.sortingOptions).toEqual([{ id: 'price-low-to-high', label: 'Price' }]);
    });

    test.each([
        [
            'merges repeated attribute ids and sorts ids and values',
            '[{ attributeId: "c_size", values: ["M"] }, { attributeId: "c_color", values: ["red"] }, { attributeId: "c_size", values: ["L", "M"] }]',
            ['c_color=red', 'c_size=L|M'],
        ],
        [
            'treats system ids case-insensitively and lowercases them',
            '[{ attributeId: "CGID", values: ["men"] }, { attributeId: "Price", values: ["(0..50)"] }]',
            ['cgid=men', 'price=(0..50)'],
        ],
        ['keeps custom attribute ids case-sensitive', '[{ attributeId: "c_Color", values: ["red"] }]', ['c_Color=red']],
    ])('%s', async (_name, refine, expected) => {
        const { clients, yoga } = stub();
        await run(yoga, `{ productSearch(q: "a", refine: ${refine}) { total } }`);
        const call = clients.shopperSearch.productSearch.mock.calls[0]?.[0] as {
            params: { query: { refine: string[] } };
        };
        expect(call.params.query.refine).toEqual(expected);
    });

    test('sends no q when the search has none', async () => {
        const { clients, yoga } = stub();
        await run(yoga, '{ productSearch(orderableOnly: true) { total } }');
        const call = clients.shopperSearch.productSearch.mock.calls[0]?.[0] as { params: { query: { q?: string } } };
        expect(call.params.query.q).toBeUndefined();
    });

    test('resolves a refinement without values to an empty list', async () => {
        const { clients, yoga } = stub();
        clients.shopperSearch.productSearch.mockResolvedValueOnce({
            data: { total: 0, refinements: [{ attributeId: 'c_size', label: 'Size' }] },
        });

        const body = await run(yoga, '{ productSearch(q: "a") { refinements { attributeId values { value } } } }');

        expect(body.data?.productSearch.refinements).toEqual([{ attributeId: 'c_size', values: [] }]);
    });

    test('omits refine when neither refinements nor orderableOnly are requested', async () => {
        const { clients, yoga } = stub();
        await run(yoga, '{ productSearch(q: "a", orderableOnly: false) { total } }');
        const call = clients.shopperSearch.productSearch.mock.calls[0]?.[0] as { params: { query: object } };
        expect(call.params.query).not.toHaveProperty('refine');
    });

    test.each([
        [
            'a refinement with no values',
            '[{ attributeId: "c_color", values: [] }]',
            'c_color must contain at least one value',
        ],
        ['a blank attribute id', '[{ attributeId: "  ", values: ["x"] }]', 'Refinement attributeId must not be empty'],
        ['a blank value', '[{ attributeId: "c_color", values: ["red", "  "] }]', 'c_color values must not be empty'],
        [
            'an attribute id containing =',
            '[{ attributeId: "a=b", values: ["x"] }]',
            'Refinement attributeId must not contain = or |',
        ],
        [
            'a value containing |',
            '[{ attributeId: "c_color", values: ["a|b"] }]',
            'Refinement values must not contain = or |',
        ],
        [
            'an orderable_only refinement',
            '[{ attributeId: "orderable_only", values: ["true"] }]',
            'Use the orderableOnly argument instead of an orderable_only refinement',
        ],
        [
            'cgid combined with cgslug',
            '[{ attributeId: "cgid", values: ["a"] }, { attributeId: "cgslug", values: ["b"] }]',
            'cgid and cgslug cannot be combined',
        ],
        ['cgid with several values', '[{ attributeId: "cgid", values: ["a", "b"] }]', 'cgid accepts exactly one value'],
        [
            'cgslug with several values across entries',
            '[{ attributeId: "cgslug", values: ["a"] }, { attributeId: "CGSLUG", values: ["b"] }]',
            'cgslug accepts exactly one value',
        ],
        [
            'price with several values',
            '[{ attributeId: "price", values: ["(0..5)", "(5..9)"] }]',
            'price accepts exactly one value',
        ],
    ])('rejects %s without calling SCAPI', async (_name, refine, message) => {
        const { clients, yoga } = stub();
        const body = await run(yoga, `{ productSearch(q: "a", refine: ${refine}) { total } }`);
        expect(body.errors?.[0]?.message).toBe(message);
        expect(clients.shopperSearch.productSearch).not.toHaveBeenCalled();
    });

    test('normalizes missing lists to empty lists and a missing result to an empty result', async () => {
        const { clients, yoga } = stub();
        clients.shopperSearch.productSearch.mockResolvedValueOnce({ data: { total: 0 } });
        expect(
            (
                await run(
                    yoga,
                    '{ productSearch(q: "none") { total hits { productId } refinements { attributeId } sortingOptions { id } } }'
                )
            ).data
        ).toEqual({ productSearch: { total: 0, hits: [], refinements: [], sortingOptions: [] } });
        clients.shopperSearch.productSearch.mockResolvedValueOnce({ data: undefined as never });
        expect((await run(yoga, '{ productSearch(q: "none") { total hits { productId } } }')).data).toEqual({
            productSearch: { total: 0, hits: [] },
        });
    });

    test('masks a SCAPI failure', async () => {
        const { clients, yoga } = stub();
        clients.shopperSearch.productSearch.mockRejectedValueOnce(new Error('upstream secret'));
        const body = await run(yoga, '{ productSearch(q: "a") { total } }');
        expect(JSON.stringify(body)).not.toContain('upstream secret');
    });
});

describe('Query.category and Query.categories', () => {
    test('loads one category with its levels', async () => {
        const { clients, yoga } = stub();
        const body = await run(
            yoga,
            '{ category(id: "men", levels: 1) { id name parentCategoryId categories { id name } } }'
        );
        expect(body.data?.category).toEqual(CATEGORY);
        expect(clients.shopperProducts.getCategory).toHaveBeenCalledWith({
            params: { path: { id: 'men' }, query: { levels: 1 } },
        });
    });

    test('defaults levels to 0 and returns null for a missing category', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getCategory.mockResolvedValueOnce({ data: undefined as never });
        expect((await run(yoga, '{ category(id: "men") { id } }')).data).toEqual({ category: null });
        expect(clients.shopperProducts.getCategory).toHaveBeenCalledWith({
            params: { path: { id: 'men' }, query: { levels: 0 } },
        });
    });

    test('returns null for a category whose id is blank (SCAPI placeholder)', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getCategory.mockResolvedValueOnce({ data: { id: ' ' } });
        expect((await run(yoga, '{ category(id: "x") { id } }')).data).toEqual({ category: null });
    });

    test('treats null levels as 0', async () => {
        const { clients, yoga } = stub();

        await run(yoga, '{ category(id: "men", levels: null) { id } }');
        await run(yoga, '{ categories(ids: ["men"], levels: null) { id } }');

        expect(clients.shopperProducts.getCategory).toHaveBeenCalledWith({
            params: { path: { id: 'men' }, query: { levels: 0 } },
        });
        expect(clients.shopperProducts.getCategories).toHaveBeenCalledWith({
            params: { query: { ids: ['men'], levels: 0 } },
        });
    });

    test('rejects levels outside 0..2 and blank ids without calling SCAPI', async () => {
        const { clients, yoga } = stub();
        expect((await run(yoga, '{ category(id: "men", levels: 3) { id } }')).errors?.[0]?.message).toBe(
            'Category levels must be 0, 1 or 2'
        );
        expect((await run(yoga, '{ category(id: " ") { id } }')).errors?.[0]?.message).toBe(
            'Category id must not be blank'
        );
        expect((await run(yoga, '{ categories(ids: [], levels: 5) { id } }')).errors?.[0]?.message).toBe(
            'Category levels must be 0, 1 or 2'
        );
        expect((await run(yoga, '{ categories(ids: [" "]) { id } }')).errors?.[0]?.message).toBe(
            'Category ids must include at least one non-blank id'
        );
        expect(clients.shopperProducts.getCategory).not.toHaveBeenCalled();
        expect(clients.shopperProducts.getCategories).not.toHaveBeenCalled();
    });

    test('loads several categories in the requested order and drops missing ones', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getCategories.mockResolvedValueOnce({
            data: {
                data: [
                    { id: 'b', name: 'B' },
                    { id: 'a', name: 'A' },
                ],
            },
        });
        const body = await run(yoga, '{ categories(ids: ["a", "zzz", "b"], levels: 2) { id } }');
        expect(body.data?.categories).toEqual([{ id: 'a' }, { id: 'b' }]);
        expect(clients.shopperProducts.getCategories).toHaveBeenCalledWith({
            params: { query: { ids: ['a', 'zzz', 'b'], levels: 2 } },
        });
    });

    test('matches requested slugs as well as ids, in the requested order', async () => {
        const { yoga, clients } = stub();
        clients.shopperProducts.getCategories.mockResolvedValueOnce({
            data: {
                data: [
                    { id: 'cat-1', slug: 'mens/clothing' },
                    { id: 'cat-2', slug: 'womens' },
                ],
            },
        });
        const body = await run(yoga, '{ categories(ids: ["womens", "mens/clothing", "nope"]) { id } }');
        expect(body.data?.categories).toEqual([{ id: 'cat-2' }, { id: 'cat-1' }]);
        expect(clients.shopperProducts.getCategories).toHaveBeenCalledWith({
            params: { query: { ids: ['womens', 'mens/clothing', 'nope'], levels: 0 } },
        });
    });

    test('returns an empty list when SCAPI returns no categories', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getCategories.mockResolvedValueOnce({ data: {} as never });
        expect((await run(yoga, '{ categories(ids: ["a"]) { id } }')).data).toEqual({ categories: [] });
    });
});

/** The SCAPI `expand` values the last call of `mock` carried. */
function expandOf(mock: { mock: { calls: unknown[][] } }, call = 0): unknown {
    const [argument] = mock.mock.calls[call] as [{ params: { query: { expand?: unknown } } }];
    return argument.params.query.expand;
}

describe('product expansion planning', () => {
    test('requests no expansion when only base fields are selected', async () => {
        const { clients, yoga } = stub();
        await run(yoga, '{ product(id: "p1") { id name brand } }');
        expect(expandOf(clients.shopperProducts.getProduct)).toEqual(['none']);
    });

    test.each([
        ['images', 'imageGroups { viewType }', ['images']],
        ['prices', 'price currency', ['prices']],
        ['currency alone', 'currency', ['prices']],
        ['maximum price', 'priceMax', ['prices']],
        ['price ranges', 'priceRanges { minPrice }', ['prices']],
        ['tiered prices', 'tieredPrices { price }', ['prices']],
        ['promotions', 'productPromotions { promotionId }', ['promotions']],
        ['page meta tags', 'pageMetaTags { id }', ['page_meta_tags']],
        ['slug', 'slug', ['slug']],
        ['primary category', 'primaryCategory { id }', ['primary_category']],
        ['inventories', 'inventories { ats }', ['availability']],
        ['availability', 'inventory { orderable }', ['availability']],
        ['variations', 'variationAttributes { id } variants { productId }', ['variations']],
        ['variant prices', 'variants { price }', ['prices', 'variations']],
        ['variant tiered prices', 'variants { tieredPrices { price } }', ['prices', 'variations']],
        ['variant promotions', 'variants { productPromotions { promotionId } }', ['variations']],
        ['variant orderability', 'variants { orderable }', ['availability', 'variations']],
        [
            'attribute value orderability',
            'variationAttributes { values { orderable } }',
            ['availability', 'variations'],
        ],
        [
            'everything at once',
            'imageGroups { viewType } inventory { ats } variants { price orderable }',
            ['availability', 'images', 'prices', 'variations'],
        ],
    ])('expands %s', async (_name, selection, expected) => {
        const { clients, yoga } = stub();
        await run(yoga, `{ product(id: "p1") { ${selection} } }`);
        expect(expandOf(clients.shopperProducts.getProduct)).toEqual(expected);
    });

    test('sorts expansions alphabetically whatever the selection order', async () => {
        const { clients, yoga } = stub();
        await run(
            yoga,
            '{ product(id: "p1") { variants { productId } price inventory { ats } imageGroups { viewType } } }'
        );
        expect(expandOf(clients.shopperProducts.getProduct)).toEqual([
            'availability',
            'images',
            'prices',
            'variations',
        ]);
    });

    test('plans through aliases, variables, fragments and @skip/@include', async () => {
        const { clients, yoga } = stub();
        const response = await yoga.fetch(
            'http://localhost/en-US/api/graphql',
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({
                    query: `query ($withPrice: Boolean!, $skipVariants: Boolean!) {
                        product(id: "p1") { ...Fields @include(if: $withPrice) }
                    }
                    fragment Fields on Product {
                        cost: price
                        variants @skip(if: $skipVariants) { productId }
                        inventory @include(if: false) { ats }
                        ... on Product { imageGroups { viewType } }
                    }`,
                    variables: { withPrice: true, skipVariants: true },
                }),
            },
            { routerContext: createRouterContext() }
        );
        expect(((await response.json()) as { errors?: unknown }).errors).toBeUndefined();
        expect(expandOf(clients.shopperProducts.getProduct)).toEqual(['images', 'prices']);
    });

    test('applies one selection to every id of products and unions it with an explicit expand', async () => {
        const { clients, yoga } = stub();
        await run(yoga, '{ products(ids: ["p1", "p2"], expand: ["promotions"]) { variants { price } } }');
        expect(expandOf(clients.shopperProducts.getProducts)).toEqual(['prices', 'promotions', 'variations']);
    });

    test('keeps the selections of different root fields separate', async () => {
        const { clients, yoga } = stub();
        await run(yoga, '{ a: product(id: "p1") { price } b: product(id: "p2") { inventory { ats } } }');
        expect(expandOf(clients.shopperProducts.getProduct, 0)).toEqual(['prices']);
        expect(expandOf(clients.shopperProducts.getProduct, 1)).toEqual(['availability']);
    });

    test('merges repeated selections of one root field', async () => {
        const { clients, yoga } = stub();
        await run(yoga, '{ product(id: "p1") { price } product(id: "p1") { inventory { ats } } }');
        expect(expandOf(clients.shopperProducts.getProduct)).toEqual(['availability', 'prices']);
    });

    test('ignores introspection fields', async () => {
        const { clients, yoga } = stub();
        await run(yoga, '{ product(id: "p1") { __typename id } }');
        expect(expandOf(clients.shopperProducts.getProduct)).toEqual(['none']);
    });

    describe('with @defer', () => {
        const execute = (yoga: ReturnType<typeof stub>['yoga'], source: string, variables = {}) =>
            createExecutor(yoga)(
                {
                    request: new Request('http://localhost/products/p1'),
                    context: createRouterContext(),
                },
                { query: parse(source) as InProcessDocument<any, any, any>, variables }
            );

        test('keeps fields selected only inside @defer out of the first request and fetches them separately', async () => {
            const { clients, yoga } = stub();
            clients.shopperProducts.getProduct
                .mockResolvedValueOnce({ data: { id: 'p1' } })
                .mockResolvedValueOnce({ data: { id: 'p1', variants: [{ productId: 'v1', price: 5 }] } });

            const { data, deferred } = await execute(
                yoga,
                '{ product(id: "p1") { id ... @defer(label: "details") { variants { price } } } }'
            );

            expect(data.product.id).toBe('p1');
            expect(expandOf(clients.shopperProducts.getProduct, 0)).toEqual(['none']);
            expect((await deferred.product.details).variants).toEqual([{ price: 5 }]);
            expect(expandOf(clients.shopperProducts.getProduct, 1)).toEqual(['prices', 'variations']);
            expect(clients.shopperProducts.getProduct).toHaveBeenCalledTimes(2);
        });

        describe('with a field computed from other product data', () => {
            const points: SchemaExtension = {
                name: 'points',
                typeDefs: /* GraphQL */ `
                    extend type Product {
                        pointsEarned: Int! @expand(product: ["prices"])
                    }
                `,
                resolvers: { Product: { pointsEarned: ({ price }: { price?: number }) => Math.floor(price ?? 0) } },
            };
            const withPoints = () => {
                const { clients } = stub();
                clients.shopperProducts.getProduct.mockImplementation(((arg: { params: { query: any } }) =>
                    Promise.resolve({
                        data: arg.params.query.expand.includes('prices') ? PRODUCT : { id: 'p1', name: 'Shirt' },
                    })) as never);
                const yoga = runWithInjectedExtensions([catalogExtension, points], () =>
                    serveEngine({ createClients: () => asApiClients(clients) })
                );
                return { clients, yoga };
            };
            const expands = (clients: ReturnType<typeof stub>['clients']) =>
                clients.shopperProducts.getProduct.mock.calls.map((_, call) =>
                    expandOf(clients.shopperProducts.getProduct, call)
                );

            test('computes it from the first response when it is selected up front', async () => {
                const { clients, yoga } = withPoints();
                const { data } = await execute(yoga, '{ product(id: "p1") { pointsEarned } }');
                expect(data.product.pointsEarned).toBe(19);
                expect(expands(clients)).toEqual([['prices']]);
            });

            test('computes it from the second response when it is selected only inside @defer', async () => {
                const { clients, yoga } = withPoints();
                const { deferred } = await execute(
                    yoga,
                    '{ product(id: "p1") { id ... @defer(label: "details") { pointsEarned } } }'
                );
                expect(expands(clients)).toEqual([['none']]);
                expect((await deferred.product.details).pointsEarned).toBe(19);
                expect(expands(clients)).toEqual([['none'], ['prices']]);
            });

            test('computes it from the second response next to a field that is deferred with it', async () => {
                const { clients, yoga } = withPoints();
                const { deferred } = await execute(
                    yoga,
                    '{ product(id: "p1") { id ... @defer(label: "details") { price pointsEarned } } }'
                );
                expect([(await deferred.product.details).price, (await deferred.product.details).pointsEarned]).toEqual(
                    [19.5, 19]
                );
                expect(expands(clients)).toEqual([['none'], ['prices']]);
            });
        });

        test('resolves deferred fields to nothing when the follow-up finds no product', async () => {
            const { clients, yoga } = stub();
            clients.shopperProducts.getProduct.mockResolvedValueOnce({ data: { id: 'p1' } }).mockRejectedValueOnce(
                new ApiError({
                    status: 404,
                    statusText: 'Not Found',
                    headers: new Headers(),
                    body: { type: '', title: '', detail: '' },
                    rawBody: '',
                    url: 'https://scapi.example/products/p1',
                    method: 'GET',
                })
            );

            const { deferred } = await execute(
                yoga,
                '{ product(id: "p1") { id ... @defer(label: "details") { variants { price } } } }'
            );

            expect((await deferred.product.details).variants).toEqual([]);
        });

        test('returns a plain product with separate pricing and availability fragments', async () => {
            const { clients, yoga } = stub();
            clients.shopperProducts.getProduct.mockResolvedValue({
                data: { id: 'p1', name: 'Shoes', price: 89.95, currency: 'EUR', inventory: { orderable: true } },
            });
            const { data, deferred, completed } = await execute(
                yoga,
                `{
                product(id:"p1") {
                    id name
                    ... @defer(label:"pricing") { price currency }
                    ... @defer(label:"availability") { inventory { orderable } }
                }
            }`
            );
            expect(data.product).toEqual({ id: 'p1', name: 'Shoes' });
            expect(await deferred.product.availability).toEqual({ inventory: { orderable: true } });
            expect(await deferred.product.pricing).toEqual({ price: 89.95, currency: 'EUR' });
            expect(await completed).toEqual([]);
            expect(data.product).toEqual({ id: 'p1', name: 'Shoes' });
        });

        test('serves several deferred fields from one follow-up request', async () => {
            const { clients, yoga } = stub();
            clients.shopperProducts.getProduct.mockResolvedValue({
                data: { id: 'p1', price: 9, inventory: { ats: 3 } },
            });

            const { deferred } = await execute(
                yoga,
                '{ product(id: "p1") { id ... @defer(label: "details") { price inventory { ats } } } }'
            );
            expect([(await deferred.product.details).price, (await deferred.product.details).inventory]).toEqual([
                9,
                { ats: 3 },
            ]);
            expect(clients.shopperProducts.getProduct).toHaveBeenCalledTimes(2);
            expect(expandOf(clients.shopperProducts.getProduct, 1)).toEqual(['availability', 'prices']);
        });

        test('widens the first request when a nested @defer sits inside a field selected up front', async () => {
            const { clients, yoga } = stub();
            await execute(yoga, '{ product(id: "p1") { variants { productId ... @defer { price } } } }');
            expect(clients.shopperProducts.getProduct).toHaveBeenCalledTimes(1);
            expect(expandOf(clients.shopperProducts.getProduct)).toEqual(['prices', 'variations']);
        });

        test('does not issue a follow-up when the first request already carries the expansions', async () => {
            const { clients, yoga } = stub();
            const { deferred } = await execute(
                yoga,
                '{ product(id: "p1") { price ... @defer(label: "details") { currency } } }'
            );
            expect((await deferred.product.details).currency).toBe('USD');
            expect(clients.shopperProducts.getProduct).toHaveBeenCalledTimes(1);
            expect(expandOf(clients.shopperProducts.getProduct)).toEqual(['prices']);
        });

        test.each([true, false])('honors @defer(if: %s)', async (defer) => {
            const { clients, yoga } = stub();
            await execute(
                yoga,
                'query ($defer: Boolean!) { product(id: "p1") { id ... @defer(if: $defer) { price } } }',
                { defer }
            );
            expect(expandOf(clients.shopperProducts.getProduct, 0)).toEqual(defer ? ['none'] : ['prices']);
        });

        test('plans a deferred root field on its own selection', async () => {
            const { clients, yoga } = stub();
            const { deferred } = await execute(
                yoga,
                '{ product(id: "p1") { id } ... @defer(label: "details") { items: products(ids: ["p1", "p2"]) { variants { productId } } } }'
            );
            await deferred.details;
            expect(expandOf(clients.shopperProducts.getProduct)).toEqual(['none']);
            expect(expandOf(clients.shopperProducts.getProducts)).toEqual(['variations']);
        });

        test('serves deferred fields of every product in a list by id', async () => {
            const { clients, yoga } = stub();
            clients.shopperProducts.getProducts
                .mockResolvedValueOnce({ data: { data: [{ id: 'p1' }, { id: 'p2' }] } })
                .mockResolvedValueOnce({
                    data: {
                        data: [
                            { id: 'p2', price: 2 },
                            { id: 'p1', price: 1 },
                        ],
                    },
                });
            const { deferred } = await execute(
                yoga,
                '{ products(ids: ["p1", "p2"]) { id ... @defer(label: "details") { price } } }'
            );
            expect(
                await Promise.all(
                    deferred.products.map(async (p: { details: Promise<{ price: number }> }) => (await p.details).price)
                )
            ).toEqual([1, 2]);
            expect(clients.shopperProducts.getProducts).toHaveBeenCalledTimes(2);
        });
    });
});

describe('search expansion planning', () => {
    test('requests no expansion when only base hit fields are selected', async () => {
        const { clients, yoga } = stub();
        await run(yoga, '{ productSearch(q: "a") { total hits { productId productName } } }');
        expect(expandOf(clients.shopperSearch.productSearch)).toEqual(['none']);
    });

    test('sorts expansions alphabetically whatever the selection order', async () => {
        const { clients, yoga } = stub();
        await run(yoga, '{ productSearch(q: "a") { hits { variants { productPromotions { promotionId } } price } } }');
        expect(expandOf(clients.shopperSearch.productSearch)).toEqual(['prices', 'promotions', 'variations']);
    });

    test.each([
        ['image', 'image { link }', ['images']],
        ['price', 'price currency', ['prices']],
        ['currency alone', 'currency', ['prices']],
        ['maximum price', 'priceMax', ['prices']],
        ['price ranges', 'priceRanges { minPrice }', ['prices']],
        ['tiered prices', 'tieredPrices { price }', ['prices']],
        ['promotions', 'productPromotions { promotionId }', ['promotions']],
        ['slug', 'slug', ['slug']],
        ['custom attributes', 'customAttributes', ['custom_properties']],
        ['represented products', 'representedProducts { id }', ['represented_products']],
        ['image groups', 'imageGroups { viewType }', ['images']],
        ['variation attributes', 'variationAttributes { id }', ['variations']],
        ['variants', 'variants { productId }', ['variations']],
        ['variant prices', 'variants { price }', ['prices', 'variations']],
        ['variant orderability', 'variants { orderable }', ['availability', 'variations']],
        ['variant tiered prices', 'variants { tieredPrices { price } }', ['prices', 'variations']],
        ['variant promotions', 'variants { productPromotions { promotionId } }', ['promotions', 'variations']],
        [
            'attribute value orderability',
            'variationAttributes { values { orderable } }',
            ['availability', 'variations'],
        ],
        ['orderability', 'orderable', ['availability']],
        ['all of them', 'orderable image { link } price', ['availability', 'images', 'prices']],
    ])('expands hit %s', async (_name, selection, expected) => {
        const { clients, yoga } = stub();
        await run(yoga, `{ productSearch(q: "a") { hits { ${selection} } } }`);
        expect(expandOf(clients.shopperSearch.productSearch)).toEqual(expected);
    });

    test('plans through fragments and unions with an explicit expand', async () => {
        const { clients, yoga } = stub();
        await run(
            yoga,
            `{ productSearch(q: "a", expand: ["promotions"]) { ...Result } }
             fragment Result on ProductSearchResult { hits { ...Hit } }
             fragment Hit on ProductHit { image { link } price }`
        );
        expect(expandOf(clients.shopperSearch.productSearch)).toEqual(['images', 'prices', 'promotions']);
    });

    describe('with @defer', () => {
        const execute = (yoga: ReturnType<typeof stub>['yoga'], source: string) =>
            createExecutor(yoga)(
                { request: new Request('http://localhost/search'), context: createRouterContext() },
                { query: parse(source) as InProcessDocument<any, any, any>, variables: {} }
            );

        test('keeps availability selected only inside @defer out of the initial request', async () => {
            const { clients, yoga } = stub();
            clients.shopperSearch.productSearch
                .mockResolvedValueOnce({ data: { total: 1, hits: [{ productId: 'p1', price: 5 }] } })
                .mockResolvedValueOnce({ data: { total: 1, hits: [{ productId: 'p1', orderable: true }] } });

            const { deferred } = await execute(
                yoga,
                '{ productSearch(q: "a") { hits { productId price ... @defer(label: "details") { orderable } } } }'
            );

            expect(expandOf(clients.shopperSearch.productSearch, 0)).toEqual(['prices']);
            expect((await deferred.productSearch.hits[0].details).orderable).toBe(true);
            expect(expandOf(clients.shopperSearch.productSearch, 1)).toEqual(['availability', 'prices']);
        });

        test('resolves deferred availability to null when the follow-up has no hits', async () => {
            const { clients, yoga } = stub();
            clients.shopperSearch.productSearch
                .mockResolvedValueOnce({ data: { total: 1, hits: [{ productId: 'p1' }] } })
                .mockResolvedValueOnce({ data: { total: 0 } });

            const { deferred } = await execute(
                yoga,
                '{ productSearch(q: "a") { hits { productId ... @defer(label: "details") { orderable } } } }'
            );

            expect((await deferred.productSearch.hits[0].details).orderable).toBeNull();
            expect(clients.shopperSearch.productSearch).toHaveBeenCalledTimes(2);
        });

        test('sends no follow-up when availability is also selected up front', async () => {
            const { clients, yoga } = stub();
            await execute(yoga, '{ productSearch(q: "a") { hits { orderable ... @defer { orderable } } } }');
            expect(clients.shopperSearch.productSearch).toHaveBeenCalledTimes(1);
            expect(expandOf(clients.shopperSearch.productSearch)).toEqual(['availability']);
        });

        test.each([
            ['variant', 'variants { orderable }', { variants: [{ productId: 'v1', orderable: true }] }],
            [
                'attribute value',
                'variationAttributes { values { orderable } }',
                { variationAttributes: [{ id: 'color', values: [{ value: 'red', orderable: true }] }] },
            ],
        ])('serves %s availability selected only inside @defer from the initial request', async (_name, selection, hit) => {
            const { clients, yoga } = stub();
            clients.shopperSearch.productSearch.mockResolvedValue({
                data: { total: 1, hits: [{ productId: 'p1', ...hit }] },
            });

            const { deferred } = await execute(
                yoga,
                `{ productSearch(q: "a") { hits { productId ... @defer(label: "details") { ${selection} } } } }`
            );
            await deferred.productSearch.hits[0].details;

            expect(expandOf(clients.shopperSearch.productSearch)).toEqual(['availability', 'variations']);
            expect(clients.shopperSearch.productSearch).toHaveBeenCalledTimes(1);
        });

        test('sends no follow-up for an empty result', async () => {
            const { clients, yoga } = stub();
            clients.shopperSearch.productSearch.mockResolvedValueOnce({ data: { total: 0 } });
            await execute(yoga, '{ productSearch(q: "a") { hits { productId ... @defer { orderable } } } }');
            expect(clients.shopperSearch.productSearch).toHaveBeenCalledTimes(1);
        });
    });
});

describe('request-scoped product batching', () => {
    test('batches aliased product lookups into one getProducts call', async () => {
        const { clients, yoga } = stub();
        const body = await run(yoga, '{ a: product(id: "p1") { id } b: product(id: "p2") { id } }');
        expect(body.data).toEqual({ a: { id: 'p1' }, b: { id: 'p2' } });
        expect(clients.shopperProducts.getProducts).toHaveBeenCalledTimes(1);
        expect(clients.shopperProducts.getProducts).toHaveBeenCalledWith({
            params: { query: { ids: ['p1', 'p2'], expand: ['none'], currency: 'USD' } },
        });
        expect(clients.shopperProducts.getProduct).not.toHaveBeenCalled();
    });

    test('returns null for a product SCAPI does not know', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getProduct.mockRejectedValueOnce(
            new ApiError({
                status: 404,
                statusText: 'Not Found',
                headers: new Headers(),
                body: { type: '', title: '', detail: '' },
                rawBody: '',
                url: 'https://scapi.example/products/zzz',
                method: 'GET',
            })
        );
        expect((await run(yoga, '{ product(id: "zzz") { id } }')).data).toEqual({ product: null });
    });

    test('merges the id lists of several products() fields into SCAPI-sized requests', async () => {
        const { clients, yoga } = stub();
        const list = (from: number, to: number) =>
            Array.from({ length: to - from }, (_, index) => `"p${from + index}"`).join(', ');
        clients.shopperProducts.getProducts.mockImplementation((options: unknown) =>
            Promise.resolve({
                data: {
                    data: (options as { params: { query: { ids: string[] } } }).params.query.ids.map((id) => ({ id })),
                },
            })
        );
        const body = await run(
            yoga,
            `{ a: products(ids: [${list(0, 20)}]) { id } b: products(ids: [${list(20, 30)}]) { id } }`
        );
        expect(body.errors).toBeUndefined();
        expect(body.data?.a).toHaveLength(20);
        expect(body.data?.b).toHaveLength(10);
        expect(
            clients.shopperProducts.getProducts.mock.calls.map(
                ([call]) => (call as { params: { query: { ids: string[] } } }).params.query.ids.length
            )
        ).toEqual([24, 6]);
    });
});

describe('SCAPI client errors', () => {
    const scapiError = (status: number, body: Record<string, string>) =>
        new ApiError({
            status,
            statusText: 'Status',
            headers: new Headers(),
            body: { type: '', title: '', detail: '', ...body },
            rawBody: '',
            url: 'https://scapi.example/x',
            method: 'GET',
        });

    test('exposes a 4xx with a stable code, a fixed message and only the status', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getCategory.mockRejectedValueOnce(
            scapiError(404, {
                type: 'https://x/CategoryNotFound',
                title: 'Category not found',
                detail: 'No such category',
            })
        );
        const response = await yoga.fetch(
            'http://localhost/api/graphql',
            {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ query: '{ category(id: "zz") { id } }' }),
            },
            { routerContext: createRouterContext() }
        );
        const body = (await response.json()) as { errors: { message: string; extensions: object }[] };
        expect(body.errors[0]).toMatchObject({
            message: 'Not found.',
            extensions: { code: 'NOT_FOUND', scapi: { status: 404 } },
        });
        expect(JSON.stringify(body)).not.toContain('No such category');
        expect(JSON.stringify(body)).not.toContain('CategoryNotFound');
    });

    test('keeps masking a 5xx', async () => {
        const { clients, yoga } = stub();
        clients.shopperProducts.getCategory.mockRejectedValueOnce(
            scapiError(503, { detail: 'secret upstream detail' })
        );
        const body = await run(yoga, '{ category(id: "zz") { id } }');
        expect(JSON.stringify(body)).not.toContain('secret upstream detail');
        expect(body.errors).toHaveLength(1);
    });
});

describe('argument caps', () => {
    const limits = ARGUMENT_LIMITS;
    const ids = (count: number, prefix = 'id') => Array.from({ length: count }, (_, i) => `${prefix}${i}`);
    const literal = (values: readonly string[]) => `[${values.map((value) => JSON.stringify(value)).join(', ')}]`;

    /** Runs a query and expects it to be rejected as invalid input before any SCAPI call. */
    async function expectRejected(query: string, message: string) {
        const { clients, yoga } = stub();
        const body = await run(yoga, query);
        expect(body.errors).toHaveLength(1);
        expect(body.errors?.[0]?.message).toBe(message);
        expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        for (const client of Object.values(clients)) {
            for (const method of Object.values(client)) {
                if (vi.isMockFunction(method)) expect(method).not.toHaveBeenCalled();
            }
        }
    }

    describe('Query.products', () => {
        test(`serves ${limits.productIds} ids with one SCAPI call`, async () => {
            const { clients, yoga } = stub();
            const body = await run(yoga, `{ products(ids: ${literal(ids(limits.productIds))}) { id } }`);
            expect(body.errors).toBeUndefined();
            expect(clients.shopperProducts.getProducts).toHaveBeenCalledTimes(1);
        });

        test(`rejects ${limits.productIds + 1} ids`, async () => {
            await expectRejected(
                `{ products(ids: ${literal(ids(limits.productIds + 1))}) { id } }`,
                `ids must contain at most ${limits.productIds} items`
            );
        });

        test('counts duplicate ids against the cap', async () => {
            await expectRejected(
                `{ products(ids: ${literal(Array(limits.productIds + 1).fill('same'))}) { id } }`,
                `ids must contain at most ${limits.productIds} items`
            );
        });
    });

    describe('Query.categories and Query.category', () => {
        test(`serves ${limits.categoryIds} ids`, async () => {
            const { clients, yoga } = stub();
            const body = await run(yoga, `{ categories(ids: ${literal(ids(limits.categoryIds))}) { id } }`);
            expect(body.errors).toBeUndefined();
            expect(clients.shopperProducts.getCategories).toHaveBeenCalledTimes(1);
        });

        test(`rejects ${limits.categoryIds + 1} ids`, async () => {
            await expectRejected(
                `{ categories(ids: ${literal(ids(limits.categoryIds + 1))}) { id } }`,
                `ids must contain at most ${limits.categoryIds} items`
            );
        });

        test('serves a category id at the length cap and rejects one above it', async () => {
            const { clients, yoga } = stub();
            const at = await run(yoga, `{ category(id: "${'c'.repeat(limits.categoryIdLength)}") { id } }`);
            expect(at.errors).toBeUndefined();
            expect(clients.shopperProducts.getCategory).toHaveBeenCalledTimes(1);
            await expectRejected(
                `{ category(id: "${'c'.repeat(limits.categoryIdLength + 1)}") { id } }`,
                `id must be at most ${limits.categoryIdLength} characters`
            );
        });

        test('rejects a category id in a list above the length cap', async () => {
            await expectRejected(
                `{ categories(ids: ["ok", "${'c'.repeat(limits.categoryIdLength + 1)}"]) { id } }`,
                `ids must be at most ${limits.categoryIdLength} characters each`
            );
        });
    });

    describe('Query.productRecommendations', () => {
        test('serves a product id at the length cap and rejects one above it', async () => {
            const { clients, yoga } = stub();
            const at = await run(
                yoga,
                `{ productRecommendations(id: "${'p'.repeat(limits.productIdLength)}") { name } }`
            );
            expect(at.errors).toBeUndefined();
            expect(clients.shopperProducts.getProduct).toHaveBeenCalledTimes(1);
            await expectRejected(
                `{ productRecommendations(id: "${'p'.repeat(limits.productIdLength + 1)}") { name } }`,
                `id must be at most ${limits.productIdLength} characters`
            );
        });
    });

    describe('product and products query parameters', () => {
        test(`serves ${limits.inventoryIds} inventoryIds and rejects ${limits.inventoryIds + 1}`, async () => {
            const { clients, yoga } = stub();
            const at = await run(
                yoga,
                `{ product(id: "p1", inventoryIds: ${literal(ids(limits.inventoryIds, 'inv'))}) { id } }`
            );
            expect(at.errors).toBeUndefined();
            expect(clients.shopperProducts.getProduct).toHaveBeenCalledTimes(1);
            await expectRejected(
                `{ product(id: "p1", inventoryIds: ${literal(ids(limits.inventoryIds + 1, 'inv'))}) { id } }`,
                `inventoryIds must contain at most ${limits.inventoryIds} items`
            );
            await expectRejected(
                `{ products(ids: ["p1", "p2"], inventoryIds: ${literal(ids(limits.inventoryIds + 1, 'inv'))}) { id } }`,
                `inventoryIds must contain at most ${limits.inventoryIds} items`
            );
        });

        test(`serves ${limits.expansions} expand values and rejects ${limits.expansions + 1}`, async () => {
            const { clients, yoga } = stub();
            const at = await run(
                yoga,
                `{ product(id: "p1", expand: ${literal(Array(limits.expansions).fill('prices'))}) { id } }`
            );
            expect(at.errors).toBeUndefined();
            expect(clients.shopperProducts.getProduct).toHaveBeenCalledTimes(1);
            await expectRejected(
                `{ product(id: "p1", expand: ${literal(Array(limits.expansions + 1).fill('prices'))}) { id } }`,
                `expand must contain at most ${limits.expansions} items`
            );
        });

        test(`serves imgTypes of ${limits.imgTypesLength} characters and rejects one above`, async () => {
            const { clients, yoga } = stub();
            const at = await run(
                yoga,
                `{ product(id: "p1", imgTypes: "${'a'.repeat(limits.imgTypesLength)}") { id } }`
            );
            expect(at.errors).toBeUndefined();
            expect(clients.shopperProducts.getProduct).toHaveBeenCalledTimes(1);
            await expectRejected(
                `{ product(id: "p1", imgTypes: "${'a'.repeat(limits.imgTypesLength + 1)}") { id } }`,
                `imgTypes must be at most ${limits.imgTypesLength} characters`
            );
        });
    });

    describe('Query.productSearch', () => {
        const searchQuery = (clients: ReturnType<typeof stub>['clients']) => {
            const [call] = clients.shopperSearch.productSearch.mock.calls[0] ?? [];
            return (call as { params: { query: Record<string, unknown> } }).params.query;
        };

        test('serves the storefront page size, 24 hits from offset 0, and the schema defaults', async () => {
            const { clients, yoga } = stub();
            const body = await run(yoga, '{ productSearch(q: "shirt", limit: 24, offset: 0) { total } }');
            expect(body.errors).toBeUndefined();
            expect(searchQuery(clients)).toMatchObject({ limit: 24, offset: 0 });
            await run(yoga, '{ productSearch(q: "shirt") { total } }');
            expect(clients.shopperSearch.productSearch).toHaveBeenCalledTimes(2);
        });

        test.each([
            ['limit', limits.searchLimit.min],
            ['limit', limits.searchLimit.max],
            ['offset', limits.searchOffset.min],
            ['offset', 2_147_483_647],
        ] as const)('serves %s %i', async (name, value) => {
            const { clients, yoga } = stub();
            const body = await run(yoga, `{ productSearch(q: "a", ${name}: ${value}) { total } }`);
            expect(body.errors).toBeUndefined();
            expect(clients.shopperSearch.productSearch).toHaveBeenCalledTimes(1);
        });

        test.each([
            ['limit', limits.searchLimit.min - 1],
            ['limit', limits.searchLimit.max + 1],
        ] as const)('rejects %s %i', async (name, value) => {
            await expectRejected(
                `{ productSearch(q: "a", ${name}: ${value}) { total } }`,
                `${name} must be between ${limits.searchLimit.min} and ${limits.searchLimit.max}`
            );
        });

        test('rejects a negative offset', async () => {
            await expectRejected(
                `{ productSearch(q: "a", offset: ${limits.searchOffset.min - 1}) { total } }`,
                `offset must be at least ${limits.searchOffset.min}`
            );
        });

        test(`serves q of ${limits.searchText} characters and rejects one above`, async () => {
            const { clients, yoga } = stub();
            const at = await run(yoga, `{ productSearch(q: "${'q'.repeat(limits.searchText)}") { total } }`);
            expect(at.errors).toBeUndefined();
            expect(clients.shopperSearch.productSearch).toHaveBeenCalledTimes(1);
            await expectRejected(
                `{ productSearch(q: "${'q'.repeat(limits.searchText + 1)}") { total } }`,
                `q must be at most ${limits.searchText} characters`
            );
        });

        test(`serves sort of ${limits.sortLength} characters and rejects one above`, async () => {
            const { clients, yoga } = stub();
            const at = await run(yoga, `{ productSearch(q: "a", sort: "${'s'.repeat(limits.sortLength)}") { total } }`);
            expect(at.errors).toBeUndefined();
            expect(clients.shopperSearch.productSearch).toHaveBeenCalledTimes(1);
            await expectRejected(
                `{ productSearch(q: "a", sort: "${'s'.repeat(limits.sortLength + 1)}") { total } }`,
                `sort must be at most ${limits.sortLength} characters`
            );
        });

        test(`serves imgTypes of ${limits.imgTypesLength} characters and rejects one above`, async () => {
            const { clients, yoga } = stub();
            const at = await run(
                yoga,
                `{ productSearch(q: "a", imgTypes: "${'a'.repeat(limits.imgTypesLength)}") { total } }`
            );
            expect(at.errors).toBeUndefined();
            expect(clients.shopperSearch.productSearch).toHaveBeenCalledTimes(1);
            await expectRejected(
                `{ productSearch(q: "a", imgTypes: "${'a'.repeat(limits.imgTypesLength + 1)}") { total } }`,
                `imgTypes must be at most ${limits.imgTypesLength} characters`
            );
        });

        test(`serves ${limits.expansions} expand values and rejects ${limits.expansions + 1}`, async () => {
            const { clients, yoga } = stub();
            const at = await run(
                yoga,
                `{ productSearch(q: "a", expand:${literal(Array(limits.expansions).fill('prices'))}) { total } }`
            );
            expect(at.errors).toBeUndefined();
            expect(clients.shopperSearch.productSearch).toHaveBeenCalledTimes(1);
            await expectRejected(
                `{ productSearch(q: "a", expand: ${literal(Array(limits.expansions + 1).fill('prices'))}) { total } }`,
                `expand must contain at most ${limits.expansions} items`
            );
        });

        const refinements = (count: number) =>
            `[${ids(count, 'c_a')
                .map((attributeId) => `{ attributeId: "${attributeId}", values: ["v"] }`)
                .join(', ')}]`;

        test(`serves ${limits.refinements} refinements and rejects ${limits.refinements + 1}`, async () => {
            const { clients, yoga } = stub();
            const at = await run(
                yoga,
                `{ productSearch(q: "a", refine: ${refinements(limits.refinements)}) { total } }`
            );
            expect(at.errors).toBeUndefined();
            expect(clients.shopperSearch.productSearch).toHaveBeenCalledTimes(1);
            await expectRejected(
                `{ productSearch(q: "a", refine: ${refinements(limits.refinements + 1)}) { total } }`,
                `refine must produce at most ${limits.refinements} refinements`
            );
        });

        test('counts orderableOnly as a refinement', async () => {
            const { yoga } = stub();
            const at = await run(
                yoga,
                `{ productSearch(q: "a", orderableOnly: true, refine: ${refinements(limits.refinements - 1)}) { total } }`
            );
            expect(at.errors).toBeUndefined();
            await expectRejected(
                `{ productSearch(q: "a", orderableOnly: true, refine: ${refinements(limits.refinements)}) { total } }`,
                `refine must produce at most ${limits.refinements} refinements`
            );
        });

        test(`serves a refinement of ${limits.refinementLength} characters and rejects one above`, async () => {
            const { clients, yoga } = stub();
            const room = limits.refinementLength - 'c_a='.length;
            const refine = (length: number) => `[{ attributeId: "c_a", values: ["${'v'.repeat(length)}"] }]`;
            const at = await run(yoga, `{ productSearch(q: "a", refine: ${refine(room)}) { total } }`);
            expect(at.errors).toBeUndefined();
            expect(clients.shopperSearch.productSearch).toHaveBeenCalledTimes(1);
            await expectRejected(
                `{ productSearch(q: "a", refine: ${refine(room + 1)}) { total } }`,
                `Each refinement must be at most ${limits.refinementLength} characters`
            );
        });
    });
});
