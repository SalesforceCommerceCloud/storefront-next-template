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

import { getPageMetaTags } from '@/lib/api/shopper-seo.server';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import type { RouterContextProvider } from 'react-router';
import type { ShopperProducts } from '@/scapi';
import { loader } from './_app.p.$';
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { authContext } from '@/middlewares/auth.utils';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { mockAltSiteObject } from '@/test-utils/config';
// @sfdc-extension-block-start SFDC_EXT_RATINGS_REVIEWS
// @sfdc-extension-line SFDC_EXT_BOPIS
import { getReviewsSummary } from '@/extensions/ratings-reviews/lib/api/reviews.server';
vi.mock('@/extensions/ratings-reviews/lib/api/reviews.server', () => ({
    getReviewsSummary: vi.fn(() => Promise.resolve({})),
    getReviews: vi.fn(() => Promise.resolve({})),
    getWriteReviewForm: vi.fn(() => Promise.resolve({})),
}));
// @sfdc-extension-block-end SFDC_EXT_RATINGS_REVIEWS
// @sfdc-extension-block-start SFDC_EXT_BOPIS
import { resolveSelectedStore } from '@/extensions/store-locator/lib/resolve-selected-store.server';
vi.mock('@/extensions/store-locator/lib/resolve-selected-store.server', () => ({ resolveSelectedStore: vi.fn() }));
// @sfdc-extension-block-end SFDC_EXT_BOPIS

// Mock fetchProductById directly
const mockFetchProductById = vi.hoisted(() => vi.fn());
const mockFetchProductsByIds = vi.hoisted(() => vi.fn(() => Promise.resolve([])));
const mockFetchAvailabilityByIds = vi.hoisted(() => vi.fn(() => Promise.resolve([])));
const mockAttemptRouteSeoFallback = vi.hoisted(() => vi.fn());
// @sfdc-extension-block-start SFDC_EXT_SHIPPING_DELIVERY
const mockGetInitialDeliveryDestination = vi.hoisted(() =>
    vi.fn<() => Promise<{ postalCode: string; countryCode?: string } | null>>(() => Promise.resolve(null))
);
// @sfdc-extension-block-end SFDC_EXT_SHIPPING_DELIVERY

vi.mock('@/lib/api/shopper-seo.server', () => ({
    getPageMetaTags: vi.fn(() =>
        Promise.resolve({
            status: 'success',
            result: { scope: 'home', locale: 'en-GB', data: [{ id: 'title', type: 'title', value: 'Shopper SEO' }] },
        })
    ),
}));

vi.mock('@/lib/api/products.server', () => ({
    fetchProductById: mockFetchProductById,
    fetchProductsByIds: mockFetchProductsByIds,
}));
vi.mock('@/lib/api/availability.server', () => ({ fetchAvailabilityByIds: mockFetchAvailabilityByIds }));
vi.mock('@/lib/api/search.server', () => ({
    fetchSearchProducts: vi.fn(() => Promise.resolve({ hits: [] })),
}));

vi.mock('@/lib/seo/route-fallback.server', () => ({
    attemptRouteSeoFallback: mockAttemptRouteSeoFallback,
}));

// @sfdc-extension-block-start SFDC_EXT_SHIPPING_DELIVERY
vi.mock('@/extensions/shipping-delivery/lib/api/delivery-destination-cookie.server', () => ({
    getInitialDeliveryDestination: mockGetInitialDeliveryDestination,
}));
// @sfdc-extension-block-end SFDC_EXT_SHIPPING_DELIVERY

vi.mock('@/middlewares/auth.server', () => ({
    getAuth: vi.fn(() => ({ customerId: null })),
}));

// Mock Page Designer functions - use vi.hoisted to avoid hoisting issues
const mockFetchPageWithComponentData = vi.hoisted(() =>
    vi.fn(() =>
        Promise.resolve({
            id: 'pdp',
            typeId: 'page',
            aspectTypeId: 'pdp',
            name: 'Product Detail Page',
            regions: [],
            componentData: {},
        })
    )
);

vi.mock('@/lib/page-designer/page-loader.server', () => ({
    fetchPageWithComponentData: mockFetchPageWithComponentData,
}));

// @sfdc-extension-block-start SFDC_EXT_PRODUCT_CONTENT
import type { PdpSection } from '@/extensions/product-content/lib/pdp-sections';
const { mockResolvePdpSections, mockSectionApi, mockReturnsWarranty, mockLogError } = vi.hoisted(() => {
    return {
        mockResolvePdpSections: vi.fn<(product: ShopperProducts.schemas['Product']) => PdpSection[]>(() => []),
        mockSectionApi: {
            getIngredientsData: vi.fn(),
            getUsageInstructions: vi.fn(),
            getCareInstructions: vi.fn(),
            getTechSpecs: vi.fn(),
        },
        mockReturnsWarranty: vi.fn(() => Promise.resolve({})),
        mockLogError: vi.fn(),
    };
});
vi.mock('@/extensions/product-content/lib/pdp-sections', () => ({
    resolvePdpSections: mockResolvePdpSections,
}));
vi.mock('@/extensions/product-content/lib/api/product-content.server', () => ({
    pdpSectionApi: mockSectionApi,
    getReturnsAndWarranty: mockReturnsWarranty,
}));
vi.mock('@/lib/logger.server', () => ({
    getLogger: () => ({ debug: vi.fn(), error: mockLogError }),
}));
// @sfdc-extension-block-end SFDC_EXT_PRODUCT_CONTENT

// @sfdc-extension-block-start SFDC_EXT_BOPIS
import { selectedStoreContext } from '@/extensions/store-locator/middlewares/selected-store.server';
// @sfdc-extension-block-end SFDC_EXT_BOPIS

describe('Product Route Loaders', () => {
    test('returns the deferred PDP page after the metadata deadline with an unrelated mapping', async () => {
        vi.useFakeTimers();
        try {
            mockFetchProductById.mockResolvedValue(mockProduct);
            const page = new Promise<never>(() => {});
            mockFetchPageWithComponentData.mockReturnValueOnce(page);
            const context = {
                ...mockContext,
                get: vi.fn((key) =>
                    key === appConfigContext
                        ? {
                              ...mockAppConfig,
                              features: {
                                  pageMetaTags: {
                                      enabled: true,
                                      timeoutMs: 1500,
                                      pageDesignerContentIds: { other: 'other' },
                                  },
                              },
                          }
                        : mockContext.get(key)
                ),
            } as unknown as Readonly<RouterContextProvider>;
            const request = new Request('https://example.com/p/test-product-123');
            const result = loader({
                request,
                context,
                params: { siteId: 'test-site', localeId: 'en-US', '*': 'test-product-123' },
                url: new URL(request.url),
                pattern: '/p/*',
            });
            await vi.advanceTimersByTimeAsync(1500);
            expect((await result).page).toBe(page);
            expect(getPageMetaTags).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
    test('keeps an early noncritical PD failure on the original deferred promise', async () => {
        mockFetchProductById.mockResolvedValue(mockProduct);
        const error = new Error('PD transport failure');
        const page = Promise.reject(error);
        mockFetchPageWithComponentData.mockReturnValueOnce(page);
        const context = {
            ...mockContext,
            get: vi.fn((key) =>
                key === appConfigContext
                    ? {
                          ...mockAppConfig,
                          features: { pageMetaTags: { enabled: true, pageDesignerContentIds: { other: 'other' } } },
                      }
                    : mockContext.get(key)
            ),
        } as unknown as Readonly<RouterContextProvider>;
        const request = new Request('https://example.com/p/test-product-123');
        const data = await loader({
            request,
            context,
            params: { siteId: 'test-site', localeId: 'en-US', '*': 'test-product-123' },
            url: new URL(request.url),
            pattern: '/p/*',
        });
        expect(data.product).toEqual(mockProduct);
        expect(data.page).toBe(page);
        await expect(data.page).rejects.toBe(error);
    });
    const mockProduct: ShopperProducts.schemas['Product'] = {
        id: 'test-product-123',
        name: 'Test Product',
        primaryCategoryId: 'test-category-123',
        shortDescription: 'Test product description',
        longDescription: 'Long test product description',
        master: undefined,
        inventory: { id: 'site', ats: 9, stockLevel: 9, orderable: true },
    };

    const mockAppConfig = {
        commerce: {
            api: {
                organizationId: 'test-org',
                siteId: 'test-site',
                clientId: 'test-client-id',
            },
        },
        sitePreferences: {
            productDetailSitePreferences: {},
        },
    };

    const mockAuthSession = {
        ref: Promise.resolve({
            access_token: 'test-access-token',
            refresh_token: 'test-refresh-token',
            token_type: 'Bearer',
        }),
    };

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    let mockSelectedStoreInfo: { id?: string; name?: string; inventoryId?: string } | null = null;
    // @sfdc-extension-block-end SFDC_EXT_BOPIS

    const mockContext = {
        locale: 'en-US',
        currency: 'USD',
        siteId: 'test-site',
        get: vi.fn((context) => {
            if (context === appConfigContext) {
                return mockAppConfig;
            }
            if (context === authContext) {
                return mockAuthSession;
            }
            if (context === siteContext) {
                return {
                    currency: 'USD',
                    site: { ...mockAltSiteObject, id: 'test-site' },
                    locale: { id: 'en-US', preferredCurrency: 'USD' },
                };
            }
            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            if (context === selectedStoreContext) {
                return mockSelectedStoreInfo;
            }
            // @sfdc-extension-block-end SFDC_EXT_BOPIS
            return undefined;
        }),
        set: vi.fn(),
    } as unknown as Readonly<RouterContextProvider>;

    const configuredContext = {
        ...mockContext,
        get: vi.fn((context) => {
            if (context === appConfigContext) {
                return {
                    ...mockAppConfig,
                    url: {
                        seoRoutes: {
                            'test-site': {
                                product: { prefix: 'p' },
                                category: { prefix: 'c', mode: 'id-suffix' as const },
                            },
                        },
                    },
                };
            }
            return mockContext.get(context);
        }),
    } as unknown as Readonly<RouterContextProvider>;

    beforeEach(() => {
        vi.clearAllMocks();
        mockFetchProductById.mockReset();
        mockFetchProductsByIds.mockReset().mockResolvedValue([]);
        mockFetchAvailabilityByIds.mockReset().mockResolvedValue([]);
        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        vi.mocked(resolveSelectedStore).mockImplementation(() =>
            Promise.resolve({ selectedStoreInfo: mockSelectedStoreInfo as never, store: null, error: null })
        );
        // @sfdc-extension-block-end SFDC_EXT_BOPIS
        mockAttemptRouteSeoFallback.mockResolvedValue(undefined);
        // @sfdc-extension-block-start SFDC_EXT_PRODUCT_CONTENT
        mockResolvePdpSections.mockReturnValue([]);
        Object.values(mockSectionApi).forEach((method) => method.mockReset());
        // @sfdc-extension-block-end SFDC_EXT_PRODUCT_CONTENT
    });

    // @sfdc-extension-block-start SFDC_EXT_PRODUCT_CONTENT
    describe('product content dispatch', () => {
        const content = { contentType: 'plain-text' as const, html: 'Cotton' };
        const runLoader = (query = '') => {
            const request = new Request(`https://example.com/p/test-product-123${query}`);
            return loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', '*': 'test-product-123' },
                context: mockContext,
                url: new URL(request.url),
                pattern: '/p/*',
            });
        };

        test.each([
            '',
            '?pid=variant-123',
        ])('dispatches mixed sections with the exact fetched product (%s)', async (query) => {
            const product = {
                ...mockProduct,
                id: query ? 'variant-123' : mockProduct.id,
                master: { masterId: 'master' },
            };
            mockFetchProductById.mockResolvedValueOnce(product);
            const resolve = vi.fn((resolvedProduct: ShopperProducts.schemas['Product']) =>
                Promise.resolve({ contentType: 'plain-text' as const, html: resolvedProduct.id })
            );
            mockResolvePdpSections.mockReturnValue([
                { apiMethod: 'getIngredientsData', labelKey: 'materials' },
                { resolve, labelKey: 'specifications' },
            ]);
            mockSectionApi.getIngredientsData.mockResolvedValueOnce(content);

            const result = await runLoader(query);

            // Delivery-inventory seeding may return a copy; sections must dispatch with that same returned product.
            expect(result.product).toMatchObject(product);
            await expect(result.pdpCollapsibles).resolves.toEqual([
                content,
                { contentType: 'plain-text', html: product.id },
            ]);
            expect(mockResolvePdpSections).toHaveBeenCalledWith(result.product);
            expect(resolve.mock.calls[0][0]).toBe(result.product);
            expect(resolve).toHaveBeenCalledExactlyOnceWith(result.product);
            expect(mockSectionApi.getIngredientsData).toHaveBeenCalledExactlyOnceWith(product.id);
            expect(mockSectionApi.getUsageInstructions).not.toHaveBeenCalled();
            expect(mockSectionApi.getCareInstructions).not.toHaveBeenCalled();
            expect(mockSectionApi.getTechSpecs).not.toHaveBeenCalled();
            expect(mockReturnsWarranty).toHaveBeenCalledExactlyOnceWith(product.id);
            expect(mockFetchProductById).toHaveBeenCalledTimes(1);
            expect(mockFetchProductById.mock.calls[0][1]).toBe(product.id);
            expect(mockFetchPageWithComponentData).toHaveBeenCalledTimes(1);
        });

        test('isolates synchronous throws and rejected promises in ordered null slots on both paths', async () => {
            mockFetchProductById.mockResolvedValueOnce(mockProduct);
            const syncError = new Error('sync');
            const asyncError = new Error('async');
            mockSectionApi.getIngredientsData.mockImplementationOnce(() => {
                throw syncError;
            });
            mockSectionApi.getTechSpecs.mockRejectedValueOnce(asyncError);
            mockResolvePdpSections.mockReturnValue([
                { apiMethod: 'getIngredientsData', labelKey: 'materials' },
                { resolve: () => Promise.resolve(content), labelKey: 'careInstructions' },
                {
                    resolve: () => {
                        throw syncError;
                    },
                    labelKey: 'specifications',
                },
                { apiMethod: 'getTechSpecs', labelKey: 'specifications' },
                { resolve: () => Promise.reject(asyncError), labelKey: 'materials' },
                { resolve: () => Promise.resolve(null), labelKey: 'careInstructions' },
                { resolve: () => Promise.resolve(content), labelKey: 'materials' },
            ]);

            const result = await runLoader();
            await expect(result.pdpCollapsibles).resolves.toEqual([null, content, null, null, null, null, content]);
            expect(mockLogError).toHaveBeenCalledTimes(4);
            expect(mockLogError).toHaveBeenCalledWith('Error resolving PDP section in loader', {
                error: syncError,
                labelKey: 'materials',
            });
            expect(mockLogError).toHaveBeenCalledWith('Error resolving PDP section in loader', {
                error: asyncError,
                labelKey: 'specifications',
            });
        });

        test('returns before unresolved content on either path settles', async () => {
            mockFetchProductById.mockResolvedValueOnce(mockProduct);
            let finishApi!: (value: typeof content) => void;
            let finishProduct!: (value: typeof content) => void;
            const apiPromise = new Promise<typeof content>((resolve) => {
                finishApi = resolve;
            });
            const productPromise = new Promise<typeof content>((resolve) => {
                finishProduct = resolve;
            });
            mockSectionApi.getIngredientsData.mockReturnValueOnce(apiPromise);
            mockResolvePdpSections.mockReturnValue([
                { apiMethod: 'getIngredientsData', labelKey: 'materials' },
                { resolve: () => productPromise, labelKey: 'careInstructions' },
            ]);
            const result = await runLoader();
            let settled = false;
            const resolved = result.pdpCollapsibles.then((value) => {
                settled = true;
                return value;
            });
            await Promise.resolve();
            expect(settled).toBe(false);
            finishProduct(content);
            await Promise.resolve();
            expect(settled).toBe(false);
            finishApi(content);
            await expect(resolved).resolves.toEqual([content, content]);
        });
    });
    // @sfdc-extension-block-end SFDC_EXT_PRODUCT_CONTENT

    describe('loader function', () => {
        test('returns the resolved product with its primaryCategory expansion', async () => {
            const productWithCategory = {
                ...mockProduct,
                primaryCategory: {
                    id: 'test-category-123',
                    name: 'Test Category',
                    parentCategoryTree: [
                        { id: 'root-cat', name: 'Root' },
                        { id: 'test-category-123', name: 'Test Category' },
                    ],
                },
            };
            mockFetchProductById.mockResolvedValueOnce(productWithCategory);

            const request = new Request('https://example.com/p/test-product-123');
            const context = mockContext;

            const result = await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', '*': 'test-product-123' },
                context,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            expect(result.product).toEqual(productWithCategory);
            expect(getPageMetaTags).not.toHaveBeenCalled();
            expect(result.pageSeo?.primarySource).toBe('defaults');
            // The breadcrumb source is carried on the product — no separate category fetch.
            expect(mockFetchProductById).toHaveBeenCalledTimes(1);
            expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
            // @sfdc-extension-line SFDC_EXT_BOPIS
            expect(resolveSelectedStore).toHaveBeenCalledWith(context);
        });

        test('removes the Commerce-generated .html suffix before the product lookup', async () => {
            mockFetchProductById.mockResolvedValueOnce({
                ...mockProduct,
                id: 'legacy',
            });
            const request = new Request('https://example.com/p/legacy.html');

            const response = await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', '*': 'legacy.html' },
                context: configuredContext,
                url: new URL(request.url),
                pattern: '/p/*',
            }).then(
                () => undefined,
                (error: unknown) => error as Response
            );

            expect(mockFetchProductById.mock.calls[0][1]).toBe('legacy');
            expect(response?.status).toBe(301);
            expect(response?.headers.get('Location')).toBe('/p/legacy');
            expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
        });

        test('redirects a legacy .html route after one suffix-less product lookup', async () => {
            mockFetchProductById.mockResolvedValueOnce({ ...mockProduct, id: 'p1', slug: undefined });
            const request = new Request('https://example.com/p/men/p1.html');

            const response = await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', '*': 'men/p1.html' },
                context: configuredContext,
                url: new URL(request.url),
                pattern: '/p/*',
            }).then(
                () => undefined,
                (error: unknown) => error as Response
            );

            expect(mockFetchProductById.mock.calls.map((call) => call[1])).toEqual(['p1']);
            expect(response?.status).toBe(301);
            expect(response?.headers.get('Location')).toBe('/p/p1');
            expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
        });

        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        test('loads initial SKU site inventory before the held store resolves', async () => {
            const activeLoader = (await import('@/routes/_app.p.$')).loader;
            let release!: (value: Awaited<ReturnType<typeof resolveSelectedStore>>) => void;
            vi.mocked(resolveSelectedStore).mockReturnValue(
                new Promise((resolve) => {
                    release = resolve;
                })
            );
            const skuInventory = { id: 'sku-site', ats: 7, stockLevel: 7, orderable: true };
            mockFetchProductById.mockResolvedValueOnce({
                ...mockProduct,
                type: { master: true },
                variationAttributes: [{ id: 'size', values: [{ value: 'S' }, { value: 'L' }] }],
                variants: [
                    { productId: 'small', variationValues: { size: 'S' } },
                    { productId: 'large', variationValues: { size: 'L' } },
                ],
            });
            mockFetchAvailabilityByIds.mockResolvedValueOnce([{ id: 'small', inventories: [skuInventory] }] as never);
            const request = new Request('https://example.com/p/test-product-123?size=S');
            try {
                const result = await activeLoader({
                    request,
                    params: { siteId: 'test-site', localeId: 'en-US', '*': 'test-product-123' },
                    context: mockContext,
                    url: new URL(request.url),
                    pattern: '/p/*',
                });
                expect(result.product.variants?.[0]).toEqual(
                    expect.objectContaining({ productId: 'small', inventory: skuInventory })
                );
                expect(mockFetchAvailabilityByIds).toHaveBeenCalledWith(mockContext, ['small']);
                expect(mockFetchProductById).toHaveBeenCalledTimes(1);
            } finally {
                release({ selectedStoreInfo: null, store: null, error: null });
            }
        });
        // @sfdc-extension-block-end SFDC_EXT_BOPIS

        // @sfdc-extension-block-start SFDC_EXT_SHIPPING_DELIVERY
        test('does not include the shopper delivery destination in cacheable PDP loader data', async () => {
            mockFetchProductById.mockResolvedValueOnce(mockProduct);

            const request = new Request('https://example.com/p/test-product-123');
            const result = await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', '*': 'test-product-123' },
                context: mockContext,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            expect(result).not.toHaveProperty('initialDestinationPromise');
            expect(mockGetInitialDeliveryDestination).not.toHaveBeenCalled();
        });
        // @sfdc-extension-block-end SFDC_EXT_SHIPPING_DELIVERY

        test('does not fetch the master product for a variant (breadcrumbs come from the expansion)', async () => {
            const variantProduct = {
                ...mockProduct,
                id: 'variant-product-123',
                primaryCategoryId: null,
                master: { masterId: 'master-product-123' },
                primaryCategory: {
                    id: 'variant-cat',
                    name: 'Variant Cat',
                    parentCategoryTree: [{ id: 'variant-cat', name: 'Variant Cat' }],
                },
            };
            mockFetchProductById.mockResolvedValueOnce(variantProduct);

            const request = new Request('https://example.com/p/variant-product-123');
            const result = await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', '*': 'variant-product-123' },
                context: mockContext,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            expect(result.product).toEqual(variantProduct);
            expect(mockFetchProductById).toHaveBeenCalledTimes(1);
        });

        test('throws Response with original status when product fetch fails with NormalizedApiError', async () => {
            const { NormalizedApiError } = await import('@/lib/api/normalized-api-error');
            const { ApiError } = await import('@/scapi');

            const apiError = new ApiError({
                status: 404,
                statusText: 'Not Found',
                headers: new Headers(),
                body: { type: 'Not Found', title: 'Not Found', detail: 'Product not found' },
                rawBody: JSON.stringify({ detail: 'Product not found' }),
                url: 'https://api.example.com/products/nonexistent',
                method: 'GET',
            });
            mockFetchProductById.mockRejectedValueOnce(new NormalizedApiError(apiError));

            const request = new Request('https://example.com/p/nonexistent');
            const params = { '*': 'nonexistent' };
            const context = mockContext;

            const error = await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context,
                url: new URL(request.url),
                pattern: '/p/*',
            }).then(
                () => {
                    throw new Error('expected loader to throw a Response');
                },
                (e: unknown) => e
            );

            expect(error).toBeInstanceOf(Response);
            const response = error as Response;
            expect(response.status).toBe(404);
            expect(await response.text()).toBe('Product not found');
            expect(mockAttemptRouteSeoFallback).toHaveBeenCalledOnce();
            expect(mockAttemptRouteSeoFallback).toHaveBeenCalledWith(context, request);
        });

        test('returns the fallback redirect for an authoritative path lookup 404', async () => {
            const { NormalizedApiError } = await import('@/lib/api/normalized-api-error');
            const { ApiError } = await import('@/scapi');
            mockFetchProductById.mockRejectedValueOnce(
                new NormalizedApiError(
                    new ApiError({
                        status: 404,
                        statusText: 'Not Found',
                        headers: new Headers(),
                        body: { type: 'Not Found', title: 'Not Found', detail: 'missing' },
                        rawBody: '{}',
                        url: 'https://api.example.com/products/missing',
                        method: 'GET',
                    })
                )
            );
            const redirect = new Response(null, { status: 302, headers: { Location: '/product/current' } });
            mockAttemptRouteSeoFallback.mockResolvedValueOnce(redirect);
            const request = new Request('https://example.com/p/legacy');

            const result = await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', '*': 'legacy' },
                context: mockContext,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            expect(result).toBe(redirect);
            expect(mockAttemptRouteSeoFallback).toHaveBeenCalledOnce();
        });

        test.each([401, 403, 429, 500])('does not attempt fallback for product fetch status %s', async (status) => {
            const { NormalizedApiError } = await import('@/lib/api/normalized-api-error');
            const { ApiError } = await import('@/scapi');
            mockFetchProductById.mockRejectedValueOnce(
                new NormalizedApiError(
                    new ApiError({
                        status,
                        statusText: 'Failure',
                        headers: new Headers(),
                        body: { type: 'Failure', title: 'Failure', detail: 'failure' },
                        rawBody: '{}',
                        url: 'https://api.example.com/products/failure',
                        method: 'GET',
                    })
                )
            );
            const request = new Request('https://example.com/p/failure');

            await expect(
                loader({
                    request,
                    params: { siteId: 'test-site', localeId: 'en-US', '*': 'failure' },
                    context: mockContext,
                    url: new URL(request.url),
                    pattern: '/p/*',
                })
            ).rejects.toBeInstanceOf(Response);

            expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
        });

        test('throws Response 500 when product fetch fails with non-API error', async () => {
            const { NormalizedApiError } = await import('@/lib/api/normalized-api-error');
            mockFetchProductById.mockRejectedValueOnce(new NormalizedApiError(new TypeError('Network failure')));

            const request = new Request('https://example.com/p/sku-network');
            const params = { '*': 'sku-network' };
            const context = mockContext;

            const error = await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context,
                url: new URL(request.url),
                pattern: '/p/*',
            }).then(
                () => {
                    throw new Error('expected loader to throw a Response');
                },
                (e: unknown) => e
            );

            expect(error).toBeInstanceOf(Response);
            expect((error as Response).status).toBe(500);
            expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
        });

        test('throws Response 404 when fetchProductById returns null', async () => {
            mockFetchProductById.mockResolvedValueOnce(null);

            const request = new Request('https://example.com/p/empty-result');
            const params = { '*': 'empty-result' };
            const context = mockContext;

            const error = await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context,
                url: new URL(request.url),
                pattern: '/p/*',
            }).then(
                () => {
                    throw new Error('expected loader to throw a Response');
                },
                (e: unknown) => e
            );

            expect(error).toBeInstanceOf(Response);
            expect((error as Response).status).toBe(404);
        });

        test('handles product with variant ID in search params', async () => {
            mockFetchProductById.mockResolvedValueOnce(mockProduct);

            const request = new Request('https://example.com/p/test-product-123?pid=variant-123');
            const params = { '*': 'test-product-123' };
            const context = mockContext;

            await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            // Should use the pid parameter instead of productId
            expect(mockFetchProductById.mock.calls[0][1]).toBe('variant-123');
        });

        test('does not attempt fallback when a pid variation lookup returns 404', async () => {
            const { NormalizedApiError } = await import('@/lib/api/normalized-api-error');
            const { ApiError } = await import('@/scapi');
            mockFetchProductById.mockRejectedValueOnce(
                new NormalizedApiError(
                    new ApiError({
                        status: 404,
                        statusText: 'Not Found',
                        headers: new Headers(),
                        body: { type: 'Not Found', title: 'Not Found', detail: 'Variant not found' },
                        rawBody: '{}',
                        url: 'https://api.example.com/products/variant',
                        method: 'GET',
                    })
                )
            );
            const request = new Request('https://example.com/p/master?pid=variant');

            await expect(
                loader({
                    request,
                    params: { siteId: 'test-site', localeId: 'en-US', '*': 'master' },
                    context: mockContext,
                    url: new URL(request.url),
                    pattern: '/p/*',
                })
            ).rejects.toBeInstanceOf(Response);

            expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
        });

        test('resolves the product ID from the final raw path segment, not the route param', async () => {
            mockFetchProductById.mockResolvedValueOnce(mockProduct);

            // Under the SEO route aliases the product ID arrives on the alias splat, so the
            // route param no longer carries it. The final raw path segment is authoritative.
            const request = new Request('https://example.com/en-US/p/mens/shirts/test-product-123');

            const response = await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', '*': 'stale-route-param' },
                context: mockContext,
                url: new URL(request.url),
                pattern: '/p/*',
            }).then(
                () => undefined,
                (error: unknown) => error as Response
            );

            expect(mockFetchProductById.mock.calls[0][1]).toBe('test-product-123');
            expect(response?.status).toBe(301);
            expect(response?.headers.get('Location')).toBe('/p/test-product-123');
        });
    });

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    describe('loader function with BOPIS extension', () => {
        test.each([
            'set',
            'bundle',
        ] as const)('returns seeded %s delivery children before held selection', async (kind) => {
            const route = await import('@/routes/_app.p.$');
            let release!: (value: Awaited<ReturnType<typeof resolveSelectedStore>>) => void;
            vi.mocked(resolveSelectedStore).mockReturnValueOnce(
                new Promise((resolve) => {
                    release = resolve;
                })
            );
            const child = {
                id: 'child',
                type: { master: true },
                variationAttributes: [{ id: 'size', values: [{ value: 'S' }] }],
                variants: [{ productId: 'sku', variationValues: { size: 'S' } }],
            };
            const product = {
                ...mockProduct,
                type: { [kind]: true },
                ...(kind === 'set'
                    ? { setProducts: [child] }
                    : { bundledProducts: [{ id: child.id, quantity: 1, product: child }] }),
            };
            mockFetchProductById.mockResolvedValueOnce(product);
            mockFetchAvailabilityByIds.mockResolvedValueOnce([
                { id: 'sku', inventories: [mockProduct.inventory] },
            ] as never);
            const request = new Request('https://example.com/p/test-product-123');
            let returned = false;
            const pending = route
                .loader({
                    request,
                    params: { siteId: 'test-site', localeId: 'en-US', '*': mockProduct.id },
                    context: mockContext,
                    url: new URL(request.url),
                    pattern: '/p/*',
                })
                .then((result) => {
                    returned = true;
                    return result;
                });
            try {
                await vi.waitFor(() => expect(returned).toBe(true), { timeout: 500 });
                const result = await pending;
                const seeded = result.product.setProducts?.[0] ?? result.product.bundledProducts?.[0].product;
                expect(seeded?.inventory).toEqual(mockProduct.inventory);
                expect(mockFetchAvailabilityByIds).toHaveBeenCalledExactlyOnceWith(mockContext, ['sku']);
            } finally {
                release({ selectedStoreInfo: null, store: null, error: null });
                const result = await pending;
                await result.pickupInventory;
                expect(mockFetchAvailabilityByIds).toHaveBeenCalledTimes(1);
                expect(mockFetchProductsByIds).not.toHaveBeenCalled();
            }
        });
        test('keeps the parent usable on a supplemental delivery failure and preserves auth recovery', async () => {
            const { AuthTokenInvalidError } = await import('@/scapi');
            const route = await import('@/routes/_app.p.$');
            const product = {
                ...mockProduct,
                type: { master: true },
                variationAttributes: [{ id: 'size', values: [{ value: 'S' }] }],
                variants: [{ productId: 'sku', variationValues: { size: 'S' } }],
            };
            const request = new Request('https://example.com/p/test-product-123');
            const args = {
                request,
                params: { siteId: 'test-site', localeId: 'en-US', '*': mockProduct.id },
                context: mockContext,
                url: new URL(request.url),
                pattern: '/p/*',
            };
            mockFetchProductById.mockResolvedValue(product);
            mockFetchAvailabilityByIds.mockRejectedValueOnce(new Error('network'));
            expect((await route.loader(args)).product).toBe(product);
            mockFetchAvailabilityByIds.mockRejectedValueOnce(new AuthTokenInvalidError('expired'));
            await expect(route.loader(args)).rejects.toBeInstanceOf(AuthTokenInvalidError);
        });
        test('returns critical data before selected-store resolution', async () => {
            let release!: (value: Awaited<ReturnType<typeof resolveSelectedStore>>) => void;
            const selection = new Promise<Awaited<ReturnType<typeof resolveSelectedStore>>>((resolve) => {
                release = resolve;
            });
            vi.mocked(resolveSelectedStore).mockReturnValueOnce(selection);
            mockFetchProductById.mockResolvedValueOnce(mockProduct);
            const route = await import('@/routes/_app.p.$');
            const request = new Request('https://example.com/p/test-product-123');
            let returned = false;
            const pending = route
                .loader({
                    request,
                    params: { siteId: 'test-site', localeId: 'en-US', '*': mockProduct.id },
                    context: mockContext,
                    url: new URL(request.url),
                    pattern: '/p/*',
                })
                .then((result: Awaited<ReturnType<typeof loader>>) => {
                    returned = true;
                    return result;
                });
            try {
                await vi.waitFor(() => expect(returned).toBe(true), { timeout: 500 });
                const result = await pending;
                expect(result.product?.id).toBe(mockProduct.id);
                expect(result.pickupInventory).toBeInstanceOf(Promise);
                expect(mockFetchProductById.mock.calls[0][2]).not.toHaveProperty('inventoryIds');
                expect(mockFetchProductsByIds).not.toHaveBeenCalled();
            } finally {
                release({ selectedStoreInfo: null, store: null, error: null });
                await pending;
            }
        });
        // @sfdc-extension-block-start SFDC_EXT_RATINGS_REVIEWS
        test('starts critical product loading while store resolution is pending', async () => {
            let resolveStore!: (value: Awaited<ReturnType<typeof resolveSelectedStore>>) => void;
            const storeResolution = new Promise<Awaited<ReturnType<typeof resolveSelectedStore>>>((resolve) => {
                resolveStore = resolve;
            });
            vi.mocked(resolveSelectedStore).mockReturnValueOnce(storeResolution);
            mockFetchProductById.mockResolvedValueOnce(mockProduct);
            const request = new Request('https://example.com/p/test-product-123?pid=variant-123');
            const pending = loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', '*': 'test-product-123' },
                context: mockContext,
                url: new URL(request.url),
                pattern: '/p/*',
            });
            try {
                expect(getReviewsSummary).toHaveBeenCalledExactlyOnceWith('variant-123');
                expect(mockFetchProductById).toHaveBeenCalledWith(
                    mockContext,
                    'variant-123',
                    expect.objectContaining({ expand: expect.arrayContaining(['availability']), currency: 'USD' })
                );
                expect(mockFetchProductById.mock.calls[0][2]).not.toHaveProperty('inventoryIds');
            } finally {
                resolveStore({
                    selectedStoreInfo: { id: 'store-123', inventoryId: 'inventory-123' },
                    store: null,
                    error: null,
                });
                await pending;
            }
        });
        // @sfdc-extension-block-end SFDC_EXT_RATINGS_REVIEWS

        test('includes inventoryIds only in deferred availability when a store is selected', async () => {
            mockFetchProductById.mockResolvedValueOnce(mockProduct);

            mockSelectedStoreInfo = {
                id: 'store-123',
                inventoryId: 'inventory-123',
                name: 'Test Store',
            };

            const request = new Request('https://example.com/p/test-product-123');
            const params = { '*': 'test-product-123' };
            const context = mockContext;

            const result = await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            await result.pickupInventory;
            expect(mockFetchProductById.mock.calls[0][2]).not.toHaveProperty('inventoryIds');
            expect(mockFetchProductsByIds).toHaveBeenCalledWith(context, ['test-product-123'], {
                expand: ['availability'],
                inventoryIds: ['inventory-123'],
            });

            mockSelectedStoreInfo = null;
        });

        test('does not include inventoryIds when store is not selected', async () => {
            mockFetchProductById.mockResolvedValueOnce(mockProduct);
            mockSelectedStoreInfo = null;

            const request = new Request('https://example.com/p/test-product-123');
            const params = { '*': 'test-product-123' };
            const context = mockContext;

            await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            // Verify fetchProductById was called without inventoryIds parameter
            expect(mockFetchProductById.mock.calls[0][2]).not.toHaveProperty('inventoryIds');
        });

        test('handles store info without inventoryId', async () => {
            mockFetchProductById.mockResolvedValueOnce(mockProduct);

            mockSelectedStoreInfo = {
                id: 'store-123',
                name: 'Test Store',
                // No inventoryId
            };

            const request = new Request('https://example.com/p/test-product-123');
            const params = { '*': 'test-product-123' };
            const context = mockContext;

            await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            // Verify fetchProductById was called without inventoryIds parameter
            expect(mockFetchProductById.mock.calls[0][2]).not.toHaveProperty('inventoryIds');

            mockSelectedStoreInfo = null;
        });
    });
    // @sfdc-extension-block-end SFDC_EXT_BOPIS

    describe('getPageData helper function', () => {
        test('uses pid parameter when present in URL', async () => {
            mockFetchProductById.mockResolvedValueOnce(mockProduct);

            const request = new Request('https://example.com/p/test-product-123?pid=variant-456');
            const params = { '*': 'test-product-123' };
            const context = mockContext;

            await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            // Should use the pid parameter instead of productId
            expect(mockFetchProductById.mock.calls[0][1]).toBe('variant-456');
        });

        test('uses productId when pid parameter is not present', async () => {
            mockFetchProductById.mockResolvedValueOnce(mockProduct);

            const request = new Request('https://example.com/p/test-product-123');
            const params = { '*': 'test-product-123' };
            const context = mockContext;

            await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            // Should use the productId from params
            expect(mockFetchProductById.mock.calls[0][1]).toBe('test-product-123');
        });

        test('includes all required expand parameters', async () => {
            mockFetchProductById.mockResolvedValueOnce(mockProduct);

            const request = new Request('https://example.com/p/test-product-123');
            const params = { '*': 'test-product-123' };
            const context = mockContext;

            await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            const callOptions = mockFetchProductById.mock.calls[0][2];
            expect(callOptions.expand).toContain('availability');
            expect(callOptions.expand).toContain('bundled_products');
            expect(callOptions.expand).toContain('images');
            expect(callOptions.expand).toContain('options');
            expect(callOptions.expand).toContain('page_meta_tags');
            expect(callOptions.expand).toContain('prices');
            expect(callOptions.expand).toContain('promotions');
            expect(callOptions.expand).toContain('set_products');
            expect(callOptions.expand).toContain('variations');
            expect(callOptions.allImages).toBe(true);
            expect(callOptions.perPricebook).toBe(true);
        });

        test('passes primaryCategoryId to fetchPageWithComponentData as the category fallback', async () => {
            mockFetchProductById.mockResolvedValueOnce(mockProduct);

            const request = new Request('https://example.com/p/test-product-123');
            const params = { '*': 'test-product-123' };

            await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context: mockContext,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            expect(mockFetchPageWithComponentData).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    aspectType: 'pdp',
                    productId: 'test-product-123',
                    categoryId: 'test-category-123',
                })
            );
        });

        test('prefers primaryCategory.id over primaryCategoryId for the Page Designer categoryId', async () => {
            const productWithBoth = {
                ...mockProduct,
                primaryCategoryId: 'legacy-cat-id',
                primaryCategory: { id: 'expansion-cat-id', name: 'Expansion Cat' },
            };
            mockFetchProductById.mockResolvedValueOnce(productWithBoth);

            const request = new Request('https://example.com/p/test-product-123');
            await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', '*': 'test-product-123' },
                context: mockContext,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            expect(mockFetchPageWithComponentData).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    aspectType: 'pdp',
                    productId: 'test-product-123',
                    categoryId: 'expansion-cat-id',
                })
            );
        });

        test('omits categoryId from fetchPageWithComponentData when product has no primaryCategoryId', async () => {
            const productWithoutCategory = {
                ...mockProduct,
                primaryCategoryId: null,
            };
            mockFetchProductById.mockResolvedValueOnce(productWithoutCategory);

            const request = new Request('https://example.com/p/test-product-123');
            const params = { '*': 'test-product-123' };

            await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context: mockContext,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            expect(mockFetchPageWithComponentData).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ aspectType: 'pdp', productId: 'test-product-123' })
            );
            expect(mockFetchPageWithComponentData).not.toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ categoryId: expect.anything() })
            );
        });

        test('uses variant pid as productId for fetchPageWithComponentData', async () => {
            const variantProduct = { ...mockProduct, id: 'variant-pid-123', primaryCategoryId: 'variant-cat-123' };
            mockFetchProductById.mockResolvedValueOnce(variantProduct);

            const request = new Request('https://example.com/p/test-product-123?pid=variant-pid-123');
            const params = { '*': 'test-product-123' };

            await loader({
                request,
                params: { siteId: 'test-site', localeId: 'en-US', ...params },
                context: mockContext,
                url: new URL(request.url),
                pattern: '/p/*',
            });

            expect(mockFetchPageWithComponentData).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    aspectType: 'pdp',
                    productId: 'variant-pid-123',
                    categoryId: 'variant-cat-123',
                })
            );
        });
    });
});
