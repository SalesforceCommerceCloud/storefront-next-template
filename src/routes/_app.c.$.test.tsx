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

import 'reflect-metadata';
import { StrictMode } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { getPageMetaTags } from '@/lib/api/shopper-seo.server';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { ApiError, type ShopperExperience, type ShopperProducts, type ShopperSearch } from '@/scapi';
import { NormalizedApiError } from '@/lib/api/normalized-api-error';
import CategoryPage, { clientLoader, loader, ProductListingPageMetadata, shouldRevalidate } from './_app.c.$';
import { shouldRevalidate as sharedShouldRevalidate } from '@/lib/revalidation/routes/category';
import { createTestContext } from '@/lib/test-utils';
import { peekResolved, resolvedPromise } from '@/lib/history-cache';
import { fetchCategory } from '@/lib/api/categories.server';
import { fetchSearchProducts } from '@/lib/api/search.server';
import { recordReturnedHitCount } from '@/lib/api/search-returned-count.server';
import { fetchPageWithComponentData } from '@/lib/page-designer/page-loader.server';
import { getConfig, useConfig } from '@salesforce/storefront-next-runtime/config';
import type { AppConfig } from '@/types/config';
import { getRegionDefinition } from '@/lib/decorators/region-definition';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { SiteProvider, siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { mockSiteObject } from '@/test-utils/config';
import { generateCategorySchema } from '@/utils/category-schema';
import { useAnalytics } from '@/hooks/use-analytics';
import type { Route } from './+types/_app.c.$';

const mockAttemptRouteSeoFallback = vi.hoisted(() => vi.fn());
const mockNavigation = vi.hoisted(() => vi.fn(() => ({ state: 'idle', location: undefined })));

vi.mock('@/lib/api/shopper-seo.server', () => ({
    getPageMetaTags: vi.fn(() =>
        Promise.resolve({
            status: 'success',
            result: { scope: 'home', locale: 'en-GB', data: [{ id: 'title', type: 'title', value: 'Shopper SEO' }] },
        })
    ),
}));

vi.mock('@/lib/seo/route-fallback.server', () => ({
    attemptRouteSeoFallback: mockAttemptRouteSeoFallback,
}));

vi.mock('react-router', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router')>();
    return {
        ...actual,
        useNavigation: mockNavigation,
        // CategoryJsonLd reads `nonce` from the root loader. Tests render the page
        // outside a real data router, so stub the lookup with a deterministic value.
        useRouteLoaderData: (id: string) => (id === 'root' ? { nonce: undefined } : undefined),
    };
});

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));

type CategoryPageData = Awaited<ReturnType<typeof loader>>;

// Mock data
const mockCategory: ShopperProducts.schemas['Category'] = {
    id: 'electronics',
    name: 'Electronics',
    pageDescription: 'Shop the latest electronics',
    parentCategoryTree: [
        { id: 'root', name: 'Home' },
        { id: 'tech', name: 'Technology' },
    ],
};

const mockSearchResult: ShopperSearch.schemas['ProductSearchResult'] = {
    hits: [
        {
            productId: 'product-1',
            productName: 'Product 1',
            image: { alt: 'Product 1', link: '/product1.jpg' },
            price: 29.99,
            currency: 'USD',
            inventory: { ats: 10 },
            representedProduct: {
                id: 'product-1',
                imageGroups: [],
                variants: [],
                type: { master: true },
            } as any,
        },
        {
            productId: 'product-2',
            productName: 'Product 2',
            image: { alt: 'Product 2', link: '/product2.jpg' },
            price: 49.99,
            currency: 'USD',
            inventory: { ats: 5 },
            representedProduct: {
                id: 'product-2',
                imageGroups: [],
                variants: [],
                type: { master: true },
            } as any,
        },
    ],
    total: 25,
    refinements: [],
    searchPhraseSuggestions: { suggestedTerms: [] },
    sortingOptions: [
        { id: 'best-matches', label: 'Best Matches' },
        { id: 'price-low-to-high', label: 'Price: Low to High' },
    ],
    selectedSortingOption: 'best-matches',
    selectedRefinements: {},
    offset: 0,
    limit: 10,
    query: '',
};

// Helper function to create mock Page objects
const createMockPage = (regions: any[] = []): ShopperExperience.schemas['Page'] =>
    ({
        id: 'plp',
        typeId: 'plp',
        designMetadata: {
            regionDefinitions: regions.map((region) => ({ id: region.id })),
        } as never,
        regions,
    }) as ShopperExperience.schemas['Page'];

const mockRegion = vi.hoisted(() => vi.fn((_props: Record<string, unknown>) => null));

// Mock the Region component while retaining its props for route-level integration assertions.
vi.mock('@/components/region', () => ({
    Region: mockRegion,
}));

// Mock DeferredProductGrid component
vi.mock('@/components/product-grid', () => ({
    default: function DeferredProductGridMock({ critical, nonCritical, nonCriticalCount, handleProductClick }: any) {
        return (
            <div data-testid="product-grid">
                <div data-testid="non-critical-settled" style={{ display: 'none' }}>
                    {peekResolved(nonCritical) ? 'settled' : 'pending'}
                </div>
                <div data-testid="critical-count" style={{ display: 'none' }}>
                    {critical?.length ?? 0}
                </div>
                <div data-testid="non-critical-skeleton-count" style={{ display: 'none' }}>
                    {nonCriticalCount ?? 0}
                </div>
                {critical?.map((product: any) => (
                    <div
                        key={product.productId}
                        data-testid="product-item"
                        onClick={() => handleProductClick?.(product)}>
                        {product.productName}
                    </div>
                ))}
            </div>
        );
    },
}));

// Mock other components
vi.mock('@/components/category-breadcrumbs', () => ({
    default: ({ category }: any) => <div data-testid="category-breadcrumbs">{category.name}</div>,
}));

// Mock the "Load more" hook: no fetcher (which needs a data router), just derive hasMore from the
// initial page vs total so behavior-driven tests still exercise the show/hide logic.
const mockUseLoadMoreProducts = vi.hoisted(() =>
    vi.fn(({ initialCount, total }: any) => ({
        appended: [],
        loadedCount: initialCount,
        total,
        hasMore: initialCount < total,
        capReached: false,
        isLoading: false,
        hasError: false,
        firstNewIndex: null,
        loadMore: vi.fn(),
    }))
);

vi.mock('@/hooks/use-load-more-products', () => ({
    useLoadMoreProducts: mockUseLoadMoreProducts,
}));

// Mock the "Load more" control: mirror the real component's terminal-state logic — it renders whenever
// there are products (button, end-of-catalog message, or cap prompt) and nothing only when total is 0.
vi.mock('@/components/product-grid/load-more', () => ({
    default: ({ loadedCount, total }: any) =>
        total > 0 ? (
            <div data-testid="load-more">
                Showing {loadedCount} of {total}
            </div>
        ) : null,
}));

vi.mock('@/components/category-refinements', () => ({
    default: () => <div data-testid="category-refinements" />,
}));

vi.mock('@/components/category-refinements/active-filters', () => ({
    default: () => <div data-testid="active-filters" />,
}));

vi.mock('@/components/category-refinements/filters-button', () => ({
    default: ({ onClick }: any) => (
        <button data-testid="filters-button" onClick={onClick}>
            Filters
        </button>
    ),
}));

vi.mock('@/components/category-sorting', () => ({
    default: () => <div data-testid="category-sorting" />,
}));

vi.mock('@/components/quick-filters', () => ({
    default: () => <div data-testid="quick-filters" />,
}));

vi.mock('@/components/json-ld', () => ({
    JsonLd: ({ id }: any) => <script data-testid={id} type="application/ld+json" />,
}));

// Mock API functions
vi.mock('@/lib/api/categories.server', () => ({
    fetchCategory: vi.fn(),
}));

vi.mock('@/lib/api/search.server', () => ({
    fetchSearchProducts: vi.fn(),
}));

vi.mock('@/lib/page-designer/page-loader.server', () => ({
    fetchPageWithComponentData: vi.fn(),
}));

vi.mock('@/utils/category-schema', () => ({
    generateCategorySchema: vi.fn(),
}));

vi.mock('@/middlewares/auth.server', () => ({
    getAuth: vi.fn(() => ({ customerId: null })),
}));

// Mock analytics with controllable mock functions
const mockTrackViewCategory = vi.fn();
const mockTrackClickProductInCategory = vi.fn();

vi.mock('@/hooks/use-analytics', () => ({
    useAnalytics: vi.fn(() => ({
        trackViewCategory: mockTrackViewCategory,
        trackClickProductInCategory: mockTrackClickProductInCategory,
    })),
}));

// Mock config
vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => {
    const actual = await importOriginal<object>();
    return {
        ...actual,
        getConfig: vi.fn(),
        useConfig: vi.fn(),
    };
});

describe('CategoryPage', () => {
    const mockContext = createTestContext();
    const activeSiteContext = mockContext.get(siteContext);
    if (!activeSiteContext) throw new Error('Test site context is not available');
    const activeSiteId = activeSiteContext.site.id;
    const otherSiteId = `${activeSiteId}-other`;
    const mockConfig: AppConfig = {
        pages: { category: {} },
        commerce: {
            sites: [
                {
                    ...activeSiteContext.site,
                    id: activeSiteId,
                    defaultLocale: 'en-US',
                    supportedLocales: [
                        ...activeSiteContext.site.supportedLocales,
                        { id: 'en-US', preferredCurrency: 'USD' },
                    ],
                    supportedCurrencies: [...activeSiteContext.site.supportedCurrencies, 'USD'],
                },
            ],
        },
        search: {
            products: {
                hits: {
                    limit: 10,
                    critical: 2,
                },
            },
        },
    } as AppConfig;
    const mockSlugConfig = {
        ...mockConfig,
        url: {
            seoRoutes: {
                [activeSiteId]: {
                    product: { prefix: 'p' },
                    category: { prefix: 'catalog', mode: 'slug-path' as const },
                },
            },
        },
    } as AppConfig;
    const mockIdSuffixConfig = {
        ...mockConfig,
        url: {
            seoRoutes: {
                [activeSiteId]: {
                    product: { prefix: 'p' },
                    category: { prefix: 'c', mode: 'id-suffix' as const },
                },
            },
        },
    } as AppConfig;

    const createLoaderArgs = (url: string, overrides?: { params?: Record<string, string> }): Route.LoaderArgs => ({
        request: new Request(url),
        url: new URL(url),
        context: mockContext,
        params: { siteId: activeSiteId, localeId: 'en-US', '*': 'electronics', ...overrides?.params },
        pattern: '/c/*',
    });

    beforeEach(() => {
        vi.clearAllMocks();
        mockNavigation.mockReturnValue({ state: 'idle', location: undefined });
        mockTrackViewCategory.mockReset().mockResolvedValue(true);
        vi.mocked(useAnalytics).mockReturnValue({
            consentKey: 'accepted',
            trackViewCategory: mockTrackViewCategory,
            trackClickProductInCategory: mockTrackClickProductInCategory,
        } as never);
        (getConfig as any).mockReturnValue(mockConfig);
        vi.mocked(useConfig).mockReturnValue(mockConfig);
        (fetchCategory as any).mockResolvedValue(mockCategory);
        (fetchSearchProducts as any).mockResolvedValue(mockSearchResult);
        (fetchPageWithComponentData as any).mockResolvedValue({
            ...createMockPage(),
            componentData: {},
        });
        (generateCategorySchema as any).mockReturnValue({
            '@context': 'https://schema.org',
            '@type': 'CollectionPage',
            name: 'Electronics',
        });
        mockAttemptRouteSeoFallback.mockResolvedValue(undefined);
    });

    describe('Decorators', () => {
        test('should have PageType decorator', () => {
            const metadata = Reflect.getMetadata('page:type', ProductListingPageMetadata);
            expect(metadata).toBeDefined();
            expect(metadata.name).toBe('Product Listing Page');
            expect(metadata.description).toBe('Product listing page with product listings and personalized content');
            expect(metadata.supportedAspectTypes).toEqual(['plp']);
        });

        test('should have RegionDefinition decorator with three regions', () => {
            const topFullWidthRegion = getRegionDefinition(ProductListingPageMetadata, 'plpTopFullWidth');
            expect(topFullWidthRegion).toBeDefined();
            expect(topFullWidthRegion?.id).toBe('plpTopFullWidth');
            expect(topFullWidthRegion?.name).toBe('Top Full Width Region');
            expect(topFullWidthRegion?.maxComponents).toBe(5);

            const topContentRegion = getRegionDefinition(ProductListingPageMetadata, 'plpTopContent');
            expect(topContentRegion).toBeDefined();
            expect(topContentRegion?.id).toBe('plpTopContent');
            expect(topContentRegion?.name).toBe('Top Content Region');

            const bottomRegion = getRegionDefinition(ProductListingPageMetadata, 'plpBottom');
            expect(bottomRegion).toBeDefined();
            expect(bottomRegion?.id).toBe('plpBottom');
            expect(bottomRegion?.name).toBe('Bottom Region');
        });
    });

    describe('loader', () => {
        describe('meta description', () => {
            async function loadDescription(category: Partial<ShopperProducts.schemas['Category']>) {
                vi.mocked(fetchCategory).mockResolvedValue({ ...mockCategory, ...category });
                const result = await loader(createLoaderArgs('https://example.com/c/electronics'));
                return result.seoDescription;
            }

            test('prefers the page description, as plain text', async () => {
                expect(await loadDescription({ pageDescription: '<p>TVs &amp; audio</p>' })).toBe('TVs & audio');
            });

            test('falls back to the category description', async () => {
                expect(await loadDescription({ pageDescription: '', description: 'All <em>electronics</em>' })).toBe(
                    'All electronics'
                );
            });

            test('falls back to generated copy when the category has no descriptions', async () => {
                const description = await loadDescription({
                    name: 'Electronics',
                    pageDescription: undefined,
                    description: undefined,
                });
                expect(description).toContain('Electronics');
            });
        });

        test('should fetch category data and search results with correct parameters', async () => {
            const args = createLoaderArgs('https://example.com/c/electronics');

            const result = await loader(args);

            expect(fetchCategory).toHaveBeenCalledWith(mockContext, 'electronics', 1);
            expect(getPageMetaTags).toHaveBeenCalledWith(expect.anything(), {
                scope: 'product_listing',
                categoryId: 'electronics',
            });
            expect(result.pageSeo?.primarySource).toBe('generic');
            expect(result.pageSeo?.meta).toContainEqual({ title: 'Shopper SEO' });
            expect(fetchSearchProducts).toHaveBeenCalledWith(mockContext, {
                limit: 2,
                offset: 0,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });
            expect(fetchSearchProducts).toHaveBeenCalledWith(mockContext, {
                limit: 8,
                offset: 2,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });
            expect(fetchPageWithComponentData).toHaveBeenCalledWith(args, {
                aspectType: 'plp',
                categoryId: 'electronics',
            });
            expect(result.categoryId).toBe('electronics');
            expect(result.category).toEqual(mockCategory);
            expect(result.searchResultCritical).toEqual(mockSearchResult);
            expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
        });

        test('passes an .html category ID unchanged to the authoritative lookup', async () => {
            vi.mocked(fetchCategory).mockResolvedValue({ ...mockCategory, id: 'legacy.html' });

            await loader(createLoaderArgs('https://example.com/c/legacy.html'));

            expect(fetchCategory).toHaveBeenCalledWith(mockContext, 'legacy.html', 1);
            expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
        });

        test('resolves the category ID from the final raw path segment before canonicalizing', async () => {
            // Under the SEO route alias the id-suffix URL routes through a pathless parent whose
            // `{prefix}/*` alias child owns the splat, so the authoritative category ID is the final
            // raw path segment, not the `:categoryId` route param (stale/undefined on aliased URLs).
            // The `createLoaderArgs` default leaves a stale `electronics` param to prove it's ignored.
            const args = createLoaderArgs('https://example.com/c/womens/shoes/mens-clothing');
            vi.mocked(fetchCategory).mockResolvedValue({ ...mockCategory, id: 'mens-clothing' });

            const response = await loader(args).then(
                () => undefined,
                (error: unknown) => error as Response
            );

            expect(fetchCategory).toHaveBeenCalledWith(mockContext, 'mens-clothing', 1);
            expect(response?.status).toBe(301);
            expect(response?.headers.get('Location')).toBe('/c/mens-clothing');
        });

        test('301-redirects extra default-route segments to the category ID path', async () => {
            const response = await loader(
                createLoaderArgs('https://example.com/c/anything/electronics?refine=color%3Dblue', {
                    params: { '*': 'anything/electronics' },
                })
            ).then(
                () => undefined,
                (error: unknown) => error as Response
            );

            expect(response?.status).toBe(301);
            expect(response?.headers.get('Location')).toBe('/c/electronics?refine=color%3Dblue');
        });

        test('301-redirects a stale ID-suffix hierarchy without URL Mapping', async () => {
            (getConfig as any).mockReturnValue(mockIdSuffixConfig);
            vi.mocked(fetchCategory).mockResolvedValue({
                ...mockCategory,
                id: 'day-moisturiser',
                slug: 'skincare/moisturisers/day-moisturiser',
            });

            const response = await loader(
                createLoaderArgs('https://example.com/c/old/day/day-moisturiser?refine=color%3Dblue', {
                    params: { '*': 'day-moisturiser' },
                })
            ).then(
                () => undefined,
                (error: unknown) => error as Response
            );

            expect(response?.status).toBe(301);
            expect(response?.headers.get('Location')).toBe(
                '/c/skincare/moisturisers/day-moisturiser/day-moisturiser?refine=color%3Dblue'
            );
            expect(fetchCategory).toHaveBeenCalledOnce();
            // The critical and non-critical searches start with the category lookup, before the redirect is known.
            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
        });

        test('redirects a stale ID-suffix hierarchy to the slugless canonical path when the slug is missing', async () => {
            (getConfig as any).mockReturnValue(mockIdSuffixConfig);
            vi.mocked(fetchCategory).mockResolvedValue({ ...mockCategory, id: 'electronics', slug: undefined });

            const response = await loader(createLoaderArgs('https://example.com/c/old/electronics')).then(
                () => undefined,
                (error: unknown) => error as Response
            );

            expect(response?.status).toBe(301);
            expect(response?.headers.get('Location')).toBe('/c/electronics');
            expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
        });

        test('keeps slug-path mismatch handling on the existing fallback path', async () => {
            (getConfig as any).mockReturnValue(mockSlugConfig);
            vi.mocked(fetchCategory).mockResolvedValue({ ...mockCategory, id: 'sale', slug: 'clearance/sale' });
            mockAttemptRouteSeoFallback.mockResolvedValueOnce(
                new Response(null, { status: 302, headers: { Location: '/catalog/sale-category' } })
            );

            const response = (await loader(
                createLoaderArgs('https://example.com/catalog/sale')
            )) as unknown as Response;

            expect(response.headers.get('Location')).toBe('/catalog/sale-category');
            expect(fetchCategory).toHaveBeenCalledExactlyOnceWith(mockContext, 'sale', 1);
            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                limit: 2,
                offset: 0,
                sort: '',
                refine: ['cgslug=sale'],
                currency: 'GBP',
            });
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                limit: 8,
                offset: 2,
                sort: '',
                refine: ['cgslug=sale'],
                currency: 'GBP',
            });
            expect(mockAttemptRouteSeoFallback).toHaveBeenCalledOnce();
        });

        test('resolves a complete slug path without adding a serial product search', async () => {
            (getConfig as any).mockReturnValue(mockSlugConfig);
            vi.mocked(fetchCategory).mockResolvedValue({
                ...mockCategory,
                id: 'day-moisturiser',
                slug: 'skincare/moisturisers/day-moisturiser',
            });

            const args = createLoaderArgs(
                'https://example.com/catalog/skincare/moisturisers/day-moisturiser?refine=cgid%3Dstale&refine=cgslug%3Dstale%2Fpath&refine=color%3Dblue'
            );
            const result = await loader(args);

            expect(fetchCategory).toHaveBeenCalledWith(mockContext, 'skincare/moisturisers/day-moisturiser', 1);
            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(
                1,
                mockContext,
                expect.objectContaining({
                    refine: ['color=blue', 'cgslug=skincare/moisturisers/day-moisturiser'],
                })
            );
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(
                2,
                mockContext,
                expect.objectContaining({
                    refine: ['color=blue', 'cgslug=skincare/moisturisers/day-moisturiser'],
                })
            );
            expect(fetchPageWithComponentData).toHaveBeenCalledWith(args, {
                aspectType: 'plp',
                categoryId: 'day-moisturiser',
            });
            expect(result.categoryId).toBe('day-moisturiser');
            expect(result.refine).toEqual(['color=blue', 'cgslug=skincare/moisturisers/day-moisturiser']);
            expect(result.seoPagination?.nextUrl).toBe(
                'http://localhost:3000/catalog/skincare/moisturisers/day-moisturiser?refine=color%3Dblue&page=2'
            );
        });

        test('does not resolve an alias configured for a different site', async () => {
            (getConfig as any).mockReturnValue({
                ...mockConfig,
                url: {
                    seoRoutes: {
                        [activeSiteId]: {
                            product: { prefix: 'p' },
                            category: { prefix: 'c', mode: 'id-suffix' },
                        },
                        [otherSiteId]: {
                            product: { prefix: 'product' },
                            category: { prefix: 'catalog', mode: 'slug-path' },
                        },
                    },
                },
            } as AppConfig);
            const redirect = new Response(null, { status: 302, headers: { Location: '/current-category' } });
            mockAttemptRouteSeoFallback.mockResolvedValueOnce(redirect);

            const result = await loader(createLoaderArgs('https://example.com/catalog/womens/shoes'));

            expect(result).toBe(redirect);
            expect(fetchCategory).not.toHaveBeenCalled();
            expect(fetchSearchProducts).not.toHaveBeenCalled();
            expect(fetchPageWithComponentData).not.toHaveBeenCalled();
        });

        test('rejects an ID-precedence collision instead of rendering the wrong slug category', async () => {
            (getConfig as any).mockReturnValue(mockSlugConfig);
            vi.mocked(fetchCategory).mockResolvedValue({
                ...mockCategory,
                id: 'sale',
                slug: 'clearance/sale',
            });
            const redirect = new Response(null, { status: 302, headers: { Location: '/catalog/sale-category' } });
            mockAttemptRouteSeoFallback.mockResolvedValueOnce(redirect);

            const result = await loader(createLoaderArgs('https://example.com/catalog/sale'));

            expect(result).toBe(redirect);
            expect(fetchCategory).toHaveBeenCalledExactlyOnceWith(mockContext, 'sale', 1);
            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                limit: 2,
                offset: 0,
                sort: '',
                refine: ['cgslug=sale'],
                currency: 'GBP',
            });
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                limit: 8,
                offset: 2,
                sort: '',
                refine: ['cgslug=sale'],
                currency: 'GBP',
            });
            expect(mockAttemptRouteSeoFallback).toHaveBeenCalledOnce();
            expect(fetchPageWithComponentData).not.toHaveBeenCalled();
        });

        test('starts slug category lookup and product search together, then uses the resolved ID for Page Designer', async () => {
            (getConfig as any).mockReturnValue(mockSlugConfig);
            let resolveCategory!: (category: ShopperProducts.schemas['Category']) => void;
            vi.mocked(fetchCategory).mockReturnValue(
                new Promise((resolve) => {
                    resolveCategory = resolve;
                })
            );

            const args = createLoaderArgs('https://example.com/catalog/womens/shoes');
            const resultPromise = loader(args);

            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(fetchPageWithComponentData).not.toHaveBeenCalled();

            resolveCategory({ ...mockCategory, id: 'womens-shoes', slug: 'womens/shoes' });
            await resultPromise;

            expect(fetchPageWithComponentData).toHaveBeenCalledWith(args, {
                aspectType: 'plp',
                categoryId: 'womens-shoes',
            });
        });

        test('uses SEO fallback for a classified Shopper Search cgslug resolution miss', async () => {
            (getConfig as any).mockReturnValue(mockSlugConfig);
            vi.mocked(fetchCategory).mockResolvedValue({
                ...mockCategory,
                id: 'womens-shoes',
                slug: 'womens/shoes',
            });
            const resolutionMiss = new ApiError({
                status: 400,
                statusText: 'Bad Request',
                headers: new Headers(),
                body: {
                    type: 'https://api.commercecloud.salesforce.com/documentation/error/v1/errors/invalid-category-slug-refinement',
                    title: 'Category slug cannot be resolved',
                    detail: 'The cgslug refinement does not resolve to a category',
                },
                rawBody: '{}',
                url: 'https://api.example.com/product-search',
                method: 'GET',
            });
            vi.mocked(fetchSearchProducts).mockRejectedValue(new NormalizedApiError(resolutionMiss));
            const redirect = new Response(null, { status: 302, headers: { Location: '/catalog/current-shoes' } });
            mockAttemptRouteSeoFallback.mockResolvedValueOnce(redirect);

            const result = await loader(createLoaderArgs('https://example.com/catalog/womens/shoes'));

            expect(result).toBe(redirect);
            expect(fetchCategory).toHaveBeenCalledExactlyOnceWith(mockContext, 'womens/shoes', 1);
            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                limit: 2,
                offset: 0,
                sort: '',
                refine: ['cgslug=womens/shoes'],
                currency: 'GBP',
            });
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                limit: 8,
                offset: 2,
                sort: '',
                refine: ['cgslug=womens/shoes'],
                currency: 'GBP',
            });
            expect(mockAttemptRouteSeoFallback).toHaveBeenCalledOnce();
        });

        test('throws 404 for a cgslug resolution miss with no SEO fallback', async () => {
            (getConfig as any).mockReturnValue(mockSlugConfig);
            vi.mocked(fetchCategory).mockResolvedValue({
                ...mockCategory,
                id: 'womens-shoes',
                slug: 'womens/shoes',
            });
            const resolutionMiss = new ApiError({
                status: 400,
                statusText: 'Bad Request',
                headers: new Headers(),
                body: {
                    type: 'https://api.commercecloud.salesforce.com/documentation/error/v1/errors/invalid-category-slug-refinement',
                    title: 'Category slug cannot be resolved',
                    detail: 'The cgslug refinement does not resolve to a category',
                },
                rawBody: '{}',
                url: 'https://api.example.com/product-search',
                method: 'GET',
            });
            vi.mocked(fetchSearchProducts).mockRejectedValue(new NormalizedApiError(resolutionMiss));

            const thrown = await loader(createLoaderArgs('https://example.com/catalog/womens/shoes')).catch(
                (error: unknown) => error
            );

            expect(thrown).toBeInstanceOf(Response);
            expect((thrown as Response).status).toBe(404);
            // Both searches started in parallel; the failed critical search still decides the response.
            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(mockAttemptRouteSeoFallback).toHaveBeenCalledOnce();
        });

        test('does not remap an unrelated Shopper Search 400', async () => {
            (getConfig as any).mockReturnValue(mockSlugConfig);
            vi.mocked(fetchCategory).mockResolvedValue({
                ...mockCategory,
                id: 'womens-shoes',
                slug: 'womens/shoes',
            });
            const invalidSort = new ApiError({
                status: 400,
                statusText: 'Bad Request',
                headers: new Headers(),
                body: {
                    type: 'InvalidParameter',
                    title: 'Invalid request parameter',
                    detail: 'The requested sorting option does not exist',
                },
                rawBody: '{}',
                url: 'https://api.example.com/product-search',
                method: 'GET',
            });
            const error = new NormalizedApiError(invalidSort);
            vi.mocked(fetchSearchProducts).mockRejectedValue(error);

            await expect(loader(createLoaderArgs('https://example.com/catalog/womens/shoes'))).rejects.toBe(error);
            expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
        });

        test('does not remap an operational Shopper Search failure', async () => {
            (getConfig as any).mockReturnValue(mockSlugConfig);
            vi.mocked(fetchCategory).mockResolvedValue({
                ...mockCategory,
                id: 'womens-shoes',
                slug: 'womens/shoes',
            });
            const operationalError = Object.assign(Object.create(NormalizedApiError.prototype), {
                status: 503,
                message: 'Shopper Search unavailable',
            });
            vi.mocked(fetchSearchProducts).mockRejectedValue(operationalError);

            await expect(loader(createLoaderArgs('https://example.com/catalog/womens/shoes'))).rejects.toBe(
                operationalError
            );
            expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
        });

        test('starts independent loader requests before the category resolves', async () => {
            let resolveCategory!: (category: ShopperProducts.schemas['Category']) => void;
            vi.mocked(fetchCategory).mockReturnValue(
                new Promise((resolve) => {
                    resolveCategory = resolve;
                })
            );

            const resultPromise = loader(createLoaderArgs('https://example.com/c/electronics'));

            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(fetchPageWithComponentData).toHaveBeenCalledTimes(1);

            resolveCategory(mockCategory);
            await resultPromise;
        });

        test('starts the non-critical search before the critical result resolves', async () => {
            let resolveCriticalSearch!: (result: ShopperSearch.schemas['ProductSearchResult']) => void;
            const nonCriticalResult = { ...mockSearchResult, offset: 2 };
            vi.mocked(fetchSearchProducts)
                .mockReturnValueOnce(
                    new Promise((resolve) => {
                        resolveCriticalSearch = resolve;
                    })
                )
                .mockResolvedValueOnce(nonCriticalResult);

            const resultPromise = loader(createLoaderArgs('https://example.com/c/electronics'));

            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                limit: 8,
                offset: 2,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });

            resolveCriticalSearch(mockSearchResult);
            const result = await resultPromise;

            await expect(result.searchResultNonCritical).resolves.toBe(nonCriticalResult);
            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
        });

        test('rejects the non-critical search with the critical failure without an unhandled rejection', async () => {
            const criticalError = new Error('Search request failed');
            vi.mocked(fetchSearchProducts)
                .mockRejectedValueOnce(criticalError)
                .mockRejectedValueOnce(new Error('Non-critical request failed'));
            const unhandled = vi.fn();
            process.on('unhandledRejection', unhandled);

            try {
                await expect(loader(createLoaderArgs('https://example.com/c/electronics'))).rejects.toBe(criticalError);
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(unhandled).not.toHaveBeenCalled();
            } finally {
                process.off('unhandledRejection', unhandled);
            }
        });

        test('waits for Page Designer data before resolving the loader', async () => {
            const page = { ...createMockPage(), componentData: {} };
            let resolvePage!: (resolvedPage: typeof page) => void;
            vi.mocked(fetchPageWithComponentData).mockReturnValue(
                new Promise((resolve) => {
                    resolvePage = resolve;
                })
            );
            let loaderResolved = false;

            const resultPromise = loader(createLoaderArgs('https://example.com/c/electronics')).then((result) => {
                loaderResolved = true;
                return result;
            });

            await vi.waitFor(() => expect(fetchSearchProducts).toHaveBeenCalledTimes(2));
            expect(loaderResolved).toBe(false);

            resolvePage(page);
            await expect(resultPromise).resolves.toEqual(expect.objectContaining({ page }));
        });

        test('maps a category failure when concurrent loader requests also reject', async () => {
            vi.mocked(fetchCategory).mockRejectedValue(new Error('Category request failed'));
            vi.mocked(fetchSearchProducts).mockRejectedValue(new Error('Search request failed'));
            vi.mocked(fetchPageWithComponentData).mockRejectedValue(new Error('Page request failed'));

            const response = await loader(createLoaderArgs('https://example.com/c/electronics')).catch(
                (error: unknown) => error
            );

            expect(response).toBeInstanceOf(Response);
            expect((response as Response).status).toBe(500);
            await expect((response as Response).text()).resolves.toBe('Internal Server Error');
        });

        test('should handle query parameters correctly', async () => {
            await loader(
                createLoaderArgs(
                    'https://example.com/c/electronics?offset=20&sort=price-low-to-high&refine=color:red&refine=size:large'
                )
            );

            expect(fetchSearchProducts).toHaveBeenCalledWith(
                mockContext,
                expect.objectContaining({
                    offset: 20,
                    sort: 'price-low-to-high',
                    refine: ['color:red', 'size:large', 'cgid=electronics'],
                })
            );
        });

        test('treats a negative offset as the first page', async () => {
            await loader(createLoaderArgs('https://example.com/c/electronics?offset=-5'));

            expect(fetchSearchProducts).toHaveBeenCalledWith(mockContext, expect.objectContaining({ offset: 0 }));
            expect(fetchSearchProducts).not.toHaveBeenCalledWith(mockContext, expect.objectContaining({ offset: -5 }));
        });

        test('returns the positions the critical search consumed, counting hidden products', async () => {
            vi.mocked(fetchSearchProducts).mockResolvedValueOnce(
                recordReturnedHitCount({ ...mockSearchResult, hits: mockSearchResult.hits?.slice(0, 1) }, 2)
            );

            const result = await loader(createLoaderArgs('https://example.com/c/electronics'));

            expect(result.searchResultCritical.hits).toHaveLength(1);
            expect(result.criticalReturnedCount).toBe(2);
        });

        test('preserves the legacy cgid selection when SEO routes are not configured', async () => {
            const result = await loader(
                createLoaderArgs(
                    'https://example.com/c/electronics?refine=cgid%3Dwomens&refine=cgslug%3Dwomens%2Fshoes&refine=color%3Dblue'
                )
            );

            expect(fetchSearchProducts).toHaveBeenCalledWith(
                mockContext,
                expect.objectContaining({
                    refine: ['color=blue', 'cgid=womens'],
                })
            );
            expect(result.refine).toEqual(['color=blue', 'cgid=womens']);
            expect(result.seoPagination?.nextUrl).toBe(
                'http://localhost:3000/c/electronics?refine=cgid%3Dwomens&refine=color%3Dblue&page=2'
            );
        });

        test('replaces inbound category refinements for a configured deterministic route', async () => {
            (getConfig as any).mockReturnValue(mockSlugConfig);
            vi.mocked(fetchCategory).mockResolvedValue({
                ...mockCategory,
                id: 'electronics',
                slug: 'electronics',
            });

            const result = await loader(
                createLoaderArgs(
                    'https://example.com/catalog/electronics?refine=cgid%3Dwomens&refine=cgslug%3Dwomens%2Fshoes&refine=color%3Dblue'
                )
            );

            expect(result.refine).toEqual(['color=blue', 'cgslug=electronics']);
        });

        test('should return effectiveRefine as refine in loader result', async () => {
            const result = await loader(createLoaderArgs('https://example.com/c/electronics'));

            expect(result.refine).toEqual(['cgid=electronics']);
        });

        test('should parse filters query param into initialFiltersOpen', async () => {
            const openResult = await loader(createLoaderArgs('https://example.com/c/electronics?filters=open'));
            const closedResult = await loader(createLoaderArgs('https://example.com/c/electronics?filters=closed'));

            expect(openResult.initialFiltersOpen).toBe(true);
            expect(closedResult.initialFiltersOpen).toBe(false);
        });

        test('should throw 404 when category fetch fails with NormalizedApiError 404', async () => {
            const mockApiError = new ApiError({
                status: 404,
                statusText: 'Not Found',
                headers: new Headers({ 'content-type': 'application/json' }),
                body: {
                    type: 'https://api.example.com/errors/not-found',
                    title: 'Category Not Found',
                    detail: 'The requested category does not exist',
                },
                rawBody: JSON.stringify({
                    type: 'https://api.example.com/errors/not-found',
                    title: 'Category Not Found',
                    detail: 'The requested category does not exist',
                }),
                url: 'https://api.example.com/categories/invalid',
                method: 'GET',
            });

            (fetchCategory as any).mockRejectedValue(new NormalizedApiError(mockApiError));

            try {
                await loader(
                    createLoaderArgs('https://example.com/c/invalid', {
                        params: { '*': 'invalid' },
                    })
                );
                expect.fail('Expected loader to throw');
            } catch (error: any) {
                expect(error).toBeInstanceOf(Response);
                expect(error.status).toBe(404);
                expect(await error.text()).toBe('The requested category does not exist');
                expect(mockAttemptRouteSeoFallback).toHaveBeenCalledOnce();
            }
        });

        test('returns the fallback redirect for an authoritative category lookup 404', async () => {
            const mockApiError = new ApiError({
                status: 404,
                statusText: 'Not Found',
                headers: new Headers(),
                body: { type: 'Not Found', title: 'Not Found', detail: 'missing' },
                rawBody: '{}',
                url: 'https://api.example.com/categories/missing',
                method: 'GET',
            });
            vi.mocked(fetchCategory).mockRejectedValue(new NormalizedApiError(mockApiError));
            const redirect = new Response(null, { status: 302, headers: { Location: '/category/current' } });
            mockAttemptRouteSeoFallback.mockResolvedValueOnce(redirect);

            const result = await loader(createLoaderArgs('https://example.com/c/legacy'));

            expect(result).toBe(redirect);
            expect(mockAttemptRouteSeoFallback).toHaveBeenCalledOnce();
        });

        test('should throw 500 when category fetch fails with NormalizedApiError 500', async () => {
            const mockApiError = new ApiError({
                status: 500,
                statusText: 'Internal Server Error',
                headers: new Headers({ 'content-type': 'application/json' }),
                body: {
                    type: 'https://api.example.com/errors/server-error',
                    title: 'Internal Server Error',
                    detail: 'An unexpected error occurred while processing the request',
                },
                rawBody: JSON.stringify({
                    type: 'https://api.example.com/errors/server-error',
                    title: 'Internal Server Error',
                    detail: 'An unexpected error occurred while processing the request',
                }),
                url: 'https://api.example.com/categories/electronics',
                method: 'GET',
            });

            (fetchCategory as any).mockRejectedValue(new NormalizedApiError(mockApiError));

            try {
                await loader(createLoaderArgs('https://example.com/c/electronics'));
                expect.fail('Expected loader to throw');
            } catch (error: any) {
                expect(error).toBeInstanceOf(Response);
                expect(error.status).toBe(500);
                expect(await error.text()).toBe('An unexpected error occurred while processing the request');
                expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
            }
        });

        test('should throw 403 when category fetch fails with NormalizedApiError 403', async () => {
            const mockApiError = new ApiError({
                status: 403,
                statusText: 'Forbidden',
                headers: new Headers({ 'content-type': 'application/json' }),
                body: {
                    type: 'https://api.example.com/errors/forbidden',
                    title: 'Access Denied',
                    detail: 'You do not have permission to access this category',
                },
                rawBody: JSON.stringify({
                    type: 'https://api.example.com/errors/forbidden',
                    title: 'Access Denied',
                    detail: 'You do not have permission to access this category',
                }),
                url: 'https://api.example.com/categories/restricted',
                method: 'GET',
            });

            (fetchCategory as any).mockRejectedValue(new NormalizedApiError(mockApiError));

            try {
                await loader(
                    createLoaderArgs('https://example.com/c/restricted', {
                        params: { '*': 'restricted' },
                    })
                );
                expect.fail('Expected loader to throw');
            } catch (error: any) {
                expect(error).toBeInstanceOf(Response);
                expect(error.status).toBe(403);
                expect(await error.text()).toBe('You do not have permission to access this category');
                expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
            }
        });

        test('should use body.detail as message when NormalizedApiError body.title is missing', async () => {
            const mockApiError = new ApiError({
                status: 404,
                statusText: 'Not Found',
                headers: new Headers({ 'content-type': 'application/json' }),
                body: {
                    type: 'https://api.example.com/errors/not-found',
                    title: '',
                    detail: 'Category not available',
                },
                rawBody: '{}',
                url: 'https://api.example.com/categories/invalid',
                method: 'GET',
            });

            (fetchCategory as any).mockRejectedValue(new NormalizedApiError(mockApiError));

            try {
                await loader(
                    createLoaderArgs('https://example.com/c/invalid', {
                        params: { '*': 'invalid' },
                    })
                );
                expect.fail('Expected loader to throw');
            } catch (error: any) {
                expect(error).toBeInstanceOf(Response);
                expect(error.status).toBe(404);
                expect(await error.text()).toBe('Category not available');
            }
        });

        test('should use statusText as fallback when NormalizedApiError body.detail is missing', async () => {
            const mockApiError = new ApiError({
                status: 404,
                statusText: 'Not Found',
                headers: new Headers({ 'content-type': 'application/json' }),
                body: {
                    type: 'https://api.example.com/errors/not-found',
                    title: 'Category Not Found',
                    detail: '',
                },
                rawBody: '{}',
                url: 'https://api.example.com/categories/invalid',
                method: 'GET',
            });

            (fetchCategory as any).mockRejectedValue(new NormalizedApiError(mockApiError));

            try {
                await loader(
                    createLoaderArgs('https://example.com/c/invalid', {
                        params: { '*': 'invalid' },
                    })
                );
                expect.fail('Expected loader to throw');
            } catch (error: any) {
                expect(error).toBeInstanceOf(Response);
                expect(error.status).toBe(404);
                expect(await error.text()).toBe('Not Found');
            }
        });

        test('should throw 500 when category fetch fails with non-ApiError error', async () => {
            (fetchCategory as any).mockRejectedValue(new Error('Unexpected error'));

            try {
                await loader(
                    createLoaderArgs('https://example.com/c/invalid', {
                        params: { '*': 'invalid' },
                    })
                );
                expect.fail('Expected loader to throw');
            } catch (error: any) {
                expect(error).toBeInstanceOf(Response);
                expect(error.status).toBe(500);
                expect(await error.text()).toBe('Internal Server Error');
                expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
            }
        });

        test('should throw 500 when category fetch fails with network error', async () => {
            (fetchCategory as any).mockRejectedValue(new TypeError('Network request failed'));

            try {
                await loader(createLoaderArgs('https://example.com/c/electronics'));
                expect.fail('Expected loader to throw');
            } catch (error: any) {
                expect(error).toBeInstanceOf(Response);
                expect(error.status).toBe(500);
                expect(await error.text()).toBe('Internal Server Error');
                expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
            }
        });

        test('should split search results into critical and non-critical', async () => {
            await loader(createLoaderArgs('https://example.com/c/electronics'));

            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                limit: 2,
                offset: 0,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                limit: 8,
                offset: 2,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });
        });

        test('should generate category schema promise', async () => {
            const result = await loader(createLoaderArgs('https://example.com/c/electronics'));
            const categorySchema = await result.categorySchema;

            expect(categorySchema).toBeDefined();
            expect(generateCategorySchema).toHaveBeenCalledWith({
                category: mockCategory,
                searchResult: expect.objectContaining({
                    ...mockSearchResult,
                    hits: [...(mockSearchResult.hits || []), ...(mockSearchResult.hits || [])],
                }),
                config: mockConfig,
                seoUrlContext: {
                    siteId: activeSiteId,
                    urlPrefix: undefined,
                    seoRoutes: undefined,
                },
                pageUrl: 'http://localhost:3000/c/electronics',
                defaultCurrency: 'GBP',
            });
        });

        test('converges the schema URL onto the canonical page URL, dropping the request origin and tracking params', async () => {
            // The request arrives on example.com carrying a tracking param; structured data must
            // point at the public app origin with the tracking param stripped, matching the
            // canonical <link> and og:url rather than echoing the raw request URL.
            await loader(createLoaderArgs('https://example.com/c/electronics?utm_source=news&sort=price'));

            expect(generateCategorySchema).toHaveBeenCalledWith(
                expect.objectContaining({ pageUrl: 'http://localhost:3000/c/electronics?sort=price' })
            );
        });

        test('301-redirects a trailing-slash category path to the canonical path, preserving the query', async () => {
            try {
                await loader(createLoaderArgs('https://example.com/c/electronics/?sort=price'));
                expect.fail('Expected loader to throw a redirect');
            } catch (error: any) {
                expect(error).toBeInstanceOf(Response);
                expect(error.status).toBe(301);
                expect(error.headers.get('Location')).toBe('/c/electronics?sort=price');
            }
        });

        test('should handle category schema generation errors gracefully', async () => {
            (generateCategorySchema as any).mockImplementation(() => {
                throw new Error('Schema generation failed');
            });

            const result = await loader(createLoaderArgs('https://example.com/c/electronics'));
            const categorySchema = await result.categorySchema;

            expect(categorySchema).toBeNull();
        });

        test('should prevent negative non-critical limit when API returns fewer items than requested', async () => {
            // Setup: Config requests 4 critical, but API only returns 2
            const mockConfigWithCritical = {
                ...mockConfig,
                search: { products: { hits: { limit: 24, critical: 4 } } },
            } as AppConfig;
            (getConfig as any).mockReturnValue(mockConfigWithCritical);

            // Mock API returning only 2 items instead of 4
            const partialResult = { ...mockSearchResult, hits: mockSearchResult.hits?.slice(0, 2) };
            (fetchSearchProducts as any).mockResolvedValue(partialResult);

            await loader(createLoaderArgs('https://example.com/c/electronics'));

            // Verify: Critical request asks for 4
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                limit: 4,
                offset: 0,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });

            // Verify: The non-critical request starts with the critical one, from the requested count (4)
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                limit: 20,
                offset: 4,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });

            // Verify: The critical page came back short before the end (2 of 25), so the window is fetched again from
            // the actual returned count (2), not config (4). This prevents gaps: offset should be 2, not 4
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(3, mockContext, {
                limit: 22, // 24 - 2 (actual) = 22
                offset: 2, // Starts at 2, not 4 - prevents gap!
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });
            expect(fetchSearchProducts).toHaveBeenCalledTimes(3);
        });

        test('should cap critical limit when config.critical > config.limit', async () => {
            // Setup: Config has critical=30 but limit=24
            const mockConfigHighCritical = {
                ...mockConfig,
                search: { products: { hits: { limit: 24, critical: 30 } } },
            } as AppConfig;
            (getConfig as any).mockReturnValue(mockConfigHighCritical);
            (fetchSearchProducts as any).mockResolvedValue(mockSearchResult);

            await loader(createLoaderArgs('https://example.com/c/electronics'));

            // Verify: Critical request is capped at limit (24), not using config.critical (30)
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                limit: 24, // Capped at limit, not 30
                offset: 0,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });

            // Verify: Non-critical request limit should not be negative
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                limit: 22, // 24 - 2 (actual hits) = 22 (not negative!)
                offset: 2,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });
        });

        test('should handle API returning zero items', async () => {
            // Setup: API returns empty result
            const emptyResult = { ...mockSearchResult, hits: [], total: 0 };
            (fetchSearchProducts as any).mockResolvedValue(emptyResult);

            await loader(createLoaderArgs('https://example.com/c/electronics'));

            // Verify: Critical request
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                limit: 2,
                offset: 0,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });

            // Verify: The non-critical request starts with the critical one. No results means the end was reached,
            // so its (empty) result is used and no further request is sent
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                limit: 8,
                offset: 2,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });
            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
        });

        test('should handle small limits correctly', async () => {
            // Setup: Small limit config
            const mockConfigSmallLimit = {
                ...mockConfig,
                search: { products: { hits: { limit: 4, critical: 2 } } },
            } as AppConfig;
            (getConfig as any).mockReturnValue(mockConfigSmallLimit);
            (fetchSearchProducts as any).mockResolvedValue(mockSearchResult);

            await loader(createLoaderArgs('https://example.com/c/electronics'));

            // Verify: Critical request
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                limit: 2,
                offset: 0,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });

            // Verify: Non-critical request with small remaining limit
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                limit: 2, // 4 - 2 = 2
                offset: 2,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });
        });

        test('should never request negative limits', async () => {
            // Setup: Config where critical equals limit
            const mockConfigCriticalEqualsLimit = {
                ...mockConfig,
                search: { products: { hits: { limit: 10, critical: 10 } } },
            } as AppConfig;
            (getConfig as any).mockReturnValue(mockConfigCriticalEqualsLimit);
            (fetchSearchProducts as any).mockResolvedValue(mockSearchResult);

            await loader(createLoaderArgs('https://example.com/c/electronics'));

            // Verify: Non-critical limit should be 0 or positive, never negative
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                limit: 8, // 10 - 2 (actual returned) = 8 (not negative)
                offset: 2,
                sort: '',
                refine: ['cgid=electronics'],
                currency: 'GBP',
            });
        });
    });

    describe('CategoryPage Component', () => {
        test('renders the loader-resolved meta description', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                seoDescription: 'Plain loader copy',
                initialFiltersOpen: false,
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 24,
            };
            render(
                <MemoryRouter initialEntries={['/c/electronics']}>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );
            await waitFor(() => {
                expect(document.head.querySelector('meta[name="description"]')).toHaveAttribute(
                    'content',
                    'Plain loader copy'
                );
            });
        });

        test('should apply initialFiltersOpen from loader data', async () => {
            const openLoaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                initialFiltersOpen: true,
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 24,
            };

            const closedLoaderData: CategoryPageData = {
                ...openLoaderData,
                initialFiltersOpen: false,
            };

            const { unmount } = render(
                <MemoryRouter initialEntries={['/c/electronics?filters=open']}>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={openLoaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('category-refinements')).toBeInTheDocument();
            });

            unmount();

            render(
                <MemoryRouter initialEntries={['/c/electronics?filters=closed']}>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={closedLoaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.queryByTestId('category-refinements')).not.toBeInTheDocument();
            });
        });

        test('should render category page with all elements', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve({
                    '@context': 'https://schema.org',
                    '@type': 'CollectionPage',
                    name: 'Electronics',
                }),
                seoPagination: null,
                initialCount: 24,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('active-filters')).toBeInTheDocument();
                expect(screen.getByTestId('category-breadcrumbs')).toBeInTheDocument();
                expect(screen.getByText('Electronics (25)')).toBeInTheDocument();
                expect(screen.getByTestId('category-sorting')).toBeInTheDocument();
                const filterButtons = screen.getAllByTestId('filters-button');
                // Both mobile and desktop toggle buttons render in JSDOM; responsive visibility is controlled by CSS classes.
                expect(filterButtons).toHaveLength(2);
                expect(filterButtons[0].closest('div')).toHaveClass('lg:hidden');
                expect(filterButtons[1].closest('div')).toHaveClass(
                    'mb-4',
                    'hidden',
                    'lg:flex',
                    'lg:items-center',
                    'lg:gap-4'
                );
                expect(screen.getByTestId('product-grid')).toBeInTheDocument();
                expect(screen.getByTestId('load-more')).toBeInTheDocument();
            });
        });

        test('marks only the above-the-fold Page Designer region as critical', async () => {
            const page = { ...createMockPage(), componentData: {} };
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page,
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 24,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => expect(mockRegion).toHaveBeenCalledTimes(3));
            const regionProps = mockRegion.mock.calls.map(([props]) => props);

            expect(regionProps).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ page, regionId: 'plpTopFullWidth', critical: true }),
                    expect.objectContaining({ page, regionId: 'plpTopContent' }),
                    expect.objectContaining({ page, regionId: 'plpBottom' }),
                ])
            );
            expect(regionProps.filter(({ critical }) => critical)).toHaveLength(1);
        });

        test('should display category name or id as fallback', async () => {
            const categoryWithoutName = { ...mockCategory, name: undefined };
            const loaderData: CategoryPageData = {
                category: categoryWithoutName,
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 24,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByText('electronics (25)')).toBeInTheDocument();
            });
        });

        test('should not render sorting when no sorting options available', async () => {
            const searchResultWithoutSorting = { ...mockSearchResult, sortingOptions: [] };
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: searchResultWithoutSorting,
                searchResultNonCritical: Promise.resolve(searchResultWithoutSorting),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 24,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.queryByTestId('category-sorting')).not.toBeInTheDocument();
            });
        });

        test('renders the load-more control (end-of-catalog state) when all products fit on the first page', async () => {
            const searchResultWithOneItem = { ...mockSearchResult, total: 1 };
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: searchResultWithOneItem,
                searchResultNonCritical: Promise.resolve(searchResultWithOneItem),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 1,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            // Control still renders (it now carries the "Showing X of Y" / end-of-catalog state);
            // the LoadMore component itself decides whether to show a button vs. an end message.
            await waitFor(() => {
                expect(screen.getByTestId('load-more')).toHaveTextContent('Showing 1 of 1');
            });
        });

        test('should remount when currency changes', async () => {
            const loaderData1: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 24,
            };

            const { rerender } = render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData1} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            const loaderData2: CategoryPageData = {
                ...loaderData1,
                currency: 'EUR',
            };

            rerender(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData2} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByText('Electronics (25)')).toBeInTheDocument();
            });
        });

        test('should handle empty hits array', async () => {
            const searchResultWithoutHits = { ...mockSearchResult, hits: [], total: 0 };
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: searchResultWithoutHits,
                searchResultNonCritical: Promise.resolve(searchResultWithoutHits),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 24,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByText('Electronics (0)')).toBeInTheDocument();
                expect(screen.getByTestId('product-grid')).toBeInTheDocument();
            });
        });

        test('should show 0 skeletons when total is 0 (empty results)', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: { ...mockSearchResult, hits: [], total: 0, offset: 0 },
                searchResultNonCritical: Promise.resolve({ ...mockSearchResult, hits: [], total: 0 }),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 0,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('0');
            });
        });

        test('should reserve only the first-page tiles left after many critical hits', async () => {
            const manyHits = Array.from({ length: 8 }, (_, i) => ({
                productId: `product-${i}`,
                productName: `Product ${i}`,
                price: 29.99,
                currency: 'USD',
            }));

            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: { ...mockSearchResult, hits: manyHits as any, total: 100, offset: 0 },
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 10,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('8');
                // initialCount (min(limit 10, 100 - 0)) - 8 critical = 2
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('2');
            });
        });

        test('should reserve every first-page tile that streams in after the critical hits', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: {
                    ...mockSearchResult,
                    hits: mockSearchResult.hits?.slice(0, 2),
                    total: 100,
                    offset: 0,
                },
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 10,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('2');
                // initialCount (min(limit 10, 100 - 0)) - 2 critical = 8
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('8');
            });
        });

        test('should not reserve tiles for products hidden from the critical hits', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: {
                    ...mockSearchResult,
                    hits: mockSearchResult.hits?.slice(0, 2),
                    total: 100,
                    offset: 0,
                },
                // The critical window consumed 3 positions; one product was hidden from search results.
                criticalReturnedCount: 3,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 10,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('2');
                // initialCount 10 - 3 consumed positions = 7 (not 8, which would leave an empty tile)
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('7');
            });
        });

        test('should respect remaining products when fewer than a page is available', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: {
                    ...mockSearchResult,
                    hits: mockSearchResult.hits?.slice(0, 2),
                    total: 6,
                    offset: 0,
                },
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 6,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('2');
                // initialCount (min(limit 10, 6 - 0)) - 2 critical = 4
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('4');
            });
        });

        test('should handle pagination offset correctly', async () => {
            const fourHits = Array.from({ length: 4 }, (_, i) => ({
                productId: `product-${i}`,
                productName: `Product ${i}`,
                price: 29.99,
                currency: 'USD',
            }));

            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: { ...mockSearchResult, hits: fourHits as any, total: 30, offset: 20 },
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 10,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('4');
                // initialCount (min(limit 10, 30 - 20)) - 4 critical = 6
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('6');
            });
        });

        test('should show 0 skeletons when offset >= total', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: {
                    ...mockSearchResult,
                    hits: mockSearchResult.hits?.slice(0, 2),
                    total: 24,
                    offset: 24,
                },
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 0,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('2');
                // initialCount (min(limit 10, 24 - 24)) - 2 critical = 0
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('0');
            });
        });

        test('renders settled (cache-restored) first-page data without placeholders', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: { ...mockSearchResult, hits: mockSearchResult.hits?.slice(0, 1), total: 100 },
                searchResultNonCritical: resolvedPromise(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 10,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('0');
                expect(screen.getByTestId('non-critical-settled')).toHaveTextContent('settled');
            });
        });

        test('keeps streamed first-page data pending until it resolves', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: { ...mockSearchResult, hits: mockSearchResult.hits?.slice(0, 1), total: 100 },
                searchResultNonCritical: new Promise(() => {}),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 10,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('non-critical-settled')).toHaveTextContent('pending');
            });
        });

        test('should never show negative skeleton count', async () => {
            const tenHits = Array.from({ length: 10 }, (_, i) => ({
                productId: `product-${i}`,
                productName: `Product ${i}`,
                price: 29.99,
                currency: 'USD',
            }));

            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: { ...mockSearchResult, hits: tenHits as any, total: 5, offset: 0 },
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 5,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('10');
                // initialCount (min(limit 10, 5 - 0)) - 10 critical = 0
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('0');
            });
        });
    });

    describe('CategoryJsonLd Component', () => {
        test('should render JSON-LD schema when schema is provided', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve({
                    '@context': 'https://schema.org',
                    '@type': 'CollectionPage',
                    name: 'Electronics',
                }),
                seoPagination: null,
                initialCount: 24,
            };

            await act(async () => {
                render(
                    <MemoryRouter>
                        <AllProvidersWrapper>
                            <CategoryPage loaderData={loaderData} />
                        </AllProvidersWrapper>
                    </MemoryRouter>
                );
                await loaderData.categorySchema;
            });

            await waitFor(() => {
                expect(screen.getByTestId('category-schema')).toBeInTheDocument();
            });

            const productGrid = screen.getByTestId('product-grid');
            const categorySchema = screen.getByTestId('category-schema');
            expect(
                Boolean(productGrid.compareDocumentPosition(categorySchema) & Node.DOCUMENT_POSITION_FOLLOWING)
            ).toBe(true);
        });

        test('should not render JSON-LD schema when schema is null', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 24,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.queryByTestId('category-schema')).not.toBeInTheDocument();
            });
        });
    });

    describe('Analytics Integration', () => {
        const flush = (callback: () => unknown) =>
            act(async () => {
                await callback();
            });
        const createAnalyticsData = (): CategoryPageData => ({
            category: mockCategory,
            searchResultCritical: mockSearchResult,
            searchResultNonCritical: Promise.resolve({ ...mockSearchResult, hits: [] }),
            page: { ...createMockPage(), componentData: {} },
            categoryId: 'electronics',
            refine: ['cgid=electronics'],
            currency: 'USD',
            locale: 'en-US',
            pageUrl: 'http://localhost/c/electronics',
            categorySchema: Promise.resolve(null),
            seoPagination: null,
            initialCount: 2,
        });
        const renderAnalyticsPage = (loaderData: CategoryPageData) => (
            <MemoryRouter initialEntries={['/c/electronics']}>
                <AllProvidersWrapper>
                    <CategoryPage loaderData={loaderData} />
                </AllProvidersWrapper>
            </MemoryRouter>
        );

        beforeEach(() => {
            mockTrackViewCategory.mockClear();
            mockTrackClickProductInCategory.mockClear();
        });

        test('recovers a consent-skipped current category once, including zero-result views', async () => {
            const loaderData = createAnalyticsData();
            loaderData.searchResultCritical = { ...mockSearchResult, hits: [], total: 0 };
            let consentKey = 'unknown';
            vi.mocked(useAnalytics).mockImplementation(
                () =>
                    ({
                        consentKey,
                        trackViewCategory: mockTrackViewCategory,
                        trackClickProductInCategory: mockTrackClickProductInCategory,
                    }) as never
            );
            mockTrackViewCategory.mockResolvedValueOnce(false);
            let view!: ReturnType<typeof render>;
            await flush(() => {
                view = render(renderAnalyticsPage(loaderData));
            });
            const { rerender } = view;
            await waitFor(() => expect(mockTrackViewCategory).toHaveBeenCalledTimes(1));

            consentKey = 'accepted';
            await flush(() => rerender(renderAnalyticsPage(loaderData)));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(2);
            expect(mockTrackViewCategory.mock.calls[1][0]).toEqual(
                expect.objectContaining({
                    category: mockCategory,
                    searchResults: [],
                    total: 0,
                    offset: 0,
                    limit: 10,
                })
            );

            consentKey = 'declined';
            await flush(() => rerender(renderAnalyticsPage(loaderData)));
            consentKey = 'accepted';
            await flush(() => rerender(renderAnalyticsPage(loaderData)));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(2);
        });

        test('should call trackClickProductInCategory when product is clicked', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 24,
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('product-grid')).toBeInTheDocument();
            });

            // Click on a product
            const productItems = screen.getAllByTestId('product-item');
            productItems[0].click();

            expect(mockTrackClickProductInCategory).toHaveBeenCalledWith({
                category: mockCategory,
                product: expect.objectContaining({ productId: 'product-1' }),
            });
        });

        test('recovers displayed batches in handoff order after the initial category without navigation pageviews', async () => {
            const loaderData = createAnalyticsData();
            let consentKey = 'unknown';
            vi.mocked(useAnalytics).mockImplementation(
                () =>
                    ({
                        consentKey,
                        trackViewCategory: mockTrackViewCategory,
                        trackClickProductInCategory: mockTrackClickProductInCategory,
                    }) as never
            );
            mockTrackViewCategory.mockResolvedValueOnce(false);
            let view!: ReturnType<typeof render>;
            await flush(() => {
                view = render(renderAnalyticsPage(loaderData));
            });
            const onLoad = mockUseLoadMoreProducts.mock.calls.at(-1)?.[0].onLoad;
            const first = { hits: [{ productId: 'product-3' }], offset: 2, limit: 1, total: 25 };
            const second = { hits: [{ productId: 'product-4' }], offset: 3, limit: 1, total: 25 };
            await flush(() => {
                onLoad(first);
                onLoad(second);
            });
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(1);
            let handoff!: (tracked: boolean) => void;
            mockTrackViewCategory.mockImplementationOnce(
                () =>
                    new Promise<boolean>((resolve) => {
                        handoff = resolve;
                    })
            );
            consentKey = 'accepted';
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(2);
            let batchHandoff!: (tracked: boolean) => void;
            mockTrackViewCategory.mockImplementationOnce(
                () =>
                    new Promise<boolean>((resolve) => {
                        batchHandoff = resolve;
                    })
            );
            await flush(() => handoff(true));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(3);
            await flush(() => batchHandoff(true));
            expect(mockTrackViewCategory.mock.calls.slice(1).map(([data]) => [data.offset, data.isNavigation])).toEqual(
                [
                    [0, undefined],
                    [2, false],
                    [3, false],
                ]
            );
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(4);
        });

        test('aborts pending handoff when navigation starts and does not send retained batches', async () => {
            const loaderData = createAnalyticsData();
            let handoff!: (tracked: boolean) => void;
            mockTrackViewCategory.mockImplementationOnce(
                () =>
                    new Promise<boolean>((resolve) => {
                        handoff = resolve;
                    })
            );
            let view!: ReturnType<typeof render>;
            await flush(() => {
                view = render(renderAnalyticsPage(loaderData));
            });
            const signal = mockTrackViewCategory.mock.calls[0][1] as AbortSignal;
            mockUseLoadMoreProducts.mock.calls.at(-1)?.[0].onLoad({
                hits: [{ productId: 'product-3' }],
                offset: 2,
                limit: 1,
                total: 25,
            });
            mockNavigation.mockReturnValue({
                state: 'loading',
                location: { pathname: '/p/product-1', search: '', hash: '' },
            } as never);
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            expect(signal.aborted).toBe(true);
            await flush(() => handoff(false));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(1);
        });

        test('keeps pending work through analytics identity changes and uses the latest callback', async () => {
            const loaderData = createAnalyticsData();
            let resolveResults!: (result: ShopperSearch.schemas['ProductSearchResult']) => void;
            loaderData.searchResultNonCritical = new Promise((resolve) => {
                resolveResults = resolve;
            });
            let view!: ReturnType<typeof render>;
            await flush(() => {
                view = render(renderAnalyticsPage(loaderData));
            });
            const latest = vi.fn().mockResolvedValue(true);
            vi.mocked(useAnalytics).mockReturnValue({
                consentKey: 'accepted',
                trackViewCategory: latest,
                trackClickProductInCategory: mockTrackClickProductInCategory,
            } as never);
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            await flush(() => resolveResults({ ...mockSearchResult, hits: [] }));
            expect(mockTrackViewCategory).not.toHaveBeenCalled();
            expect(latest).toHaveBeenCalledTimes(1);
            const signal = latest.mock.calls[0][1] as AbortSignal;
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            expect(signal.aborted).toBe(false);
            expect(latest).toHaveBeenCalledTimes(1);
        });

        test('drops deferred obsolete criteria and their batches instead of recovering historical views', async () => {
            const loaderData = createAnalyticsData();
            let resolveResults!: (result: ShopperSearch.schemas['ProductSearchResult']) => void;
            loaderData.searchResultNonCritical = new Promise((resolve) => {
                resolveResults = resolve;
            });
            const router = createMemoryRouter(
                [
                    {
                        path: '*',
                        element: (
                            <AllProvidersWrapper>
                                <CategoryPage loaderData={loaderData} />
                            </AllProvidersWrapper>
                        ),
                    },
                ],
                { initialEntries: ['/c/electronics'] }
            );
            await flush(() => {
                render(<RouterProvider router={router} />);
            });
            const staleOnLoad = mockUseLoadMoreProducts.mock.calls.at(-1)?.[0].onLoad;
            staleOnLoad({ hits: [{ productId: 'obsolete' }], offset: 2, limit: 1, total: 25 });
            await act(async () => router.navigate('/c/electronics?sort=price-low-to-high'));
            await flush(() => {
                staleOnLoad({ hits: [{ productId: 'late-obsolete' }], offset: 3, limit: 1, total: 25 });
                resolveResults({ ...mockSearchResult, hits: [] });
            });
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(1);
            expect(mockTrackViewCategory.mock.calls[0][0].offset).toBe(0);
        });

        test('does not repeat a category handoff when only the filters panel URL changes', async () => {
            const loaderData = createAnalyticsData();
            const router = createMemoryRouter(
                [
                    {
                        path: '*',
                        element: (
                            <AllProvidersWrapper>
                                <CategoryPage loaderData={loaderData} />
                            </AllProvidersWrapper>
                        ),
                    },
                ],
                { initialEntries: ['/c/electronics'] }
            );
            await flush(() => {
                render(<RouterProvider router={router} />);
            });
            await flush(() => router.navigate('/c/electronics?filters=open'));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(1);
        });

        test('recovers pre-consent Load More batches after a hash change without resetting the displayed grid', async () => {
            const loaderData = createAnalyticsData();
            let consentKey = 'unknown';
            vi.mocked(useAnalytics).mockImplementation(
                () =>
                    ({
                        consentKey,
                        trackViewCategory: mockTrackViewCategory,
                        trackClickProductInCategory: mockTrackClickProductInCategory,
                    }) as never
            );
            mockTrackViewCategory.mockImplementation(() => Promise.resolve(consentKey === 'accepted'));
            const router = createMemoryRouter(
                [
                    {
                        path: '*',
                        element: (
                            <AllProvidersWrapper>
                                <CategoryPage loaderData={loaderData} />
                            </AllProvidersWrapper>
                        ),
                    },
                ],
                { initialEntries: ['/c/electronics'] }
            );
            await flush(() => {
                render(<RouterProvider router={router} />);
            });
            const onLoad = mockUseLoadMoreProducts.mock.calls.at(-1)?.[0].onLoad;
            await flush(() => onLoad({ hits: [{ productId: 'product-3' }], offset: 2, limit: 1, total: 25 }));
            await flush(() => router.navigate('/c/electronics#products'));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(1);
            consentKey = 'accepted';
            await flush(() => router.navigate('/c/electronics?filters=open#products'));
            expect(mockTrackViewCategory.mock.calls.slice(1).map(([data]) => [data.offset, data.isNavigation])).toEqual(
                [
                    [0, undefined],
                    [2, false],
                ]
            );
            await flush(() => router.navigate('/c/electronics#more'));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(3);
        });

        test('keeps a pending handoff active through hash navigation and then sends its displayed batch', async () => {
            const loaderData = createAnalyticsData();
            let handoff!: (tracked: boolean) => void;
            mockTrackViewCategory.mockImplementationOnce(
                () =>
                    new Promise<boolean>((resolve) => {
                        handoff = resolve;
                    })
            );
            const router = createMemoryRouter(
                [
                    {
                        path: '*',
                        element: (
                            <AllProvidersWrapper>
                                <CategoryPage loaderData={loaderData} />
                            </AllProvidersWrapper>
                        ),
                    },
                ],
                { initialEntries: ['/c/electronics'] }
            );
            await flush(() => {
                render(<RouterProvider router={router} />);
            });
            const signal = mockTrackViewCategory.mock.calls[0][1] as AbortSignal;
            await flush(() =>
                mockUseLoadMoreProducts.mock.calls.at(-1)?.[0].onLoad({
                    hits: [{ productId: 'product-3' }],
                    offset: 2,
                    limit: 1,
                    total: 25,
                })
            );
            mockNavigation.mockReturnValue({
                state: 'loading',
                location: { pathname: '/c/electronics', search: '', hash: '#products' },
            } as never);
            await flush(() => router.navigate('/c/electronics#products'));
            expect(signal.aborted).toBe(false);
            await flush(() => handoff(true));
            expect(mockTrackViewCategory.mock.calls.map(([data]) => [data.offset, data.isNavigation])).toEqual([
                [0, undefined],
                [2, false],
            ]);
        });

        test('starts a fresh category grid and recovery when the site changes under unchanged criteria', async () => {
            const loaderData = createAnalyticsData();
            const page = (siteId: string) => (
                <MemoryRouter initialEntries={['/c/electronics']}>
                    <AllProvidersWrapper>
                        <SiteProvider
                            site={{ ...mockSiteObject, id: siteId }}
                            locale={mockSiteObject.supportedLocales[0]}
                            language="en-US"
                            currency="USD">
                            <CategoryPage loaderData={loaderData} />
                        </SiteProvider>
                    </AllProvidersWrapper>
                </MemoryRouter>
            );
            mockTrackViewCategory.mockResolvedValueOnce(false);
            let view!: ReturnType<typeof render>;
            await flush(() => {
                view = render(page('first-site'));
            });
            await flush(() =>
                mockUseLoadMoreProducts.mock.calls.at(-1)?.[0].onLoad({
                    hits: [{ productId: 'old-site-product' }],
                    offset: 2,
                    limit: 1,
                    total: 25,
                })
            );
            await flush(() => view.rerender(page('second-site')));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(2);
            expect(mockTrackViewCategory.mock.calls[1][0].offset).toBe(0);
        });

        test('cancels deferred tracking on unmount even under Strict Mode', async () => {
            const loaderData = createAnalyticsData();
            let resolveResults!: (result: ShopperSearch.schemas['ProductSearchResult']) => void;
            loaderData.searchResultNonCritical = new Promise((resolve) => {
                resolveResults = resolve;
            });
            let view!: ReturnType<typeof render>;
            await flush(() => {
                view = render(<StrictMode>{renderAnalyticsPage(loaderData)}</StrictMode>);
            });
            const onLoad = mockUseLoadMoreProducts.mock.calls.at(-1)?.[0].onLoad;
            onLoad({ hits: [{ productId: 'obsolete' }], offset: 2, limit: 1, total: 25 });
            view.unmount();
            await flush(() => {
                onLoad({ hits: [{ productId: 'late-unmounted' }], offset: 3, limit: 1, total: 25 });
                resolveResults(mockSearchResult);
            });
            expect(mockTrackViewCategory).not.toHaveBeenCalled();
        });

        test.each([
            'initialCount',
            'offset',
        ] as const)('drops retained batches when the load-more lifecycle resets on %s', async (field) => {
            const loaderData = createAnalyticsData();
            let consentKey = 'unknown';
            vi.mocked(useAnalytics).mockImplementation(
                () =>
                    ({
                        consentKey,
                        trackViewCategory: mockTrackViewCategory,
                        trackClickProductInCategory: mockTrackClickProductInCategory,
                    }) as never
            );
            mockTrackViewCategory.mockImplementation(() => Promise.resolve(consentKey === 'accepted'));
            let view!: ReturnType<typeof render>;
            await flush(() => {
                view = render(renderAnalyticsPage(loaderData));
            });
            const oldOnLoad = mockUseLoadMoreProducts.mock.calls.at(-1)?.[0].onLoad;
            await flush(() => oldOnLoad({ hits: [{ productId: 'discarded' }], offset: 2, limit: 1, total: 25 }));
            const nextData = { ...loaderData, [field]: 4 };
            await flush(() => view.rerender(renderAnalyticsPage(nextData)));
            await flush(() => oldOnLoad({ hits: [{ productId: 'late-discarded' }], offset: 3, limit: 1, total: 25 }));
            consentKey = 'accepted';
            mockTrackViewCategory.mockClear();
            await flush(() => view.rerender(renderAnalyticsPage(nextData)));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(1);
            expect(mockTrackViewCategory.mock.calls[0][0].searchResults).toEqual(mockSearchResult.hits);
        });

        test('retains a batch arriving during navigation and recovers it when navigation is cancelled', async () => {
            const loaderData = createAnalyticsData();
            let consentKey = 'unknown';
            vi.mocked(useAnalytics).mockImplementation(
                () =>
                    ({
                        consentKey,
                        trackViewCategory: mockTrackViewCategory,
                        trackClickProductInCategory: mockTrackClickProductInCategory,
                    }) as never
            );
            mockTrackViewCategory.mockImplementation(() => Promise.resolve(consentKey === 'accepted'));
            let view!: ReturnType<typeof render>;
            await flush(() => {
                view = render(renderAnalyticsPage(loaderData));
            });
            const onLoad = mockUseLoadMoreProducts.mock.calls.at(-1)?.[0].onLoad;
            mockNavigation.mockReturnValue({
                state: 'loading',
                location: { pathname: '/p/product-1', search: '', hash: '' },
            } as never);
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            await flush(() => onLoad({ hits: [{ productId: 'still-displayed' }], offset: 2, limit: 1, total: 25 }));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(1);
            consentKey = 'accepted';
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(1);
            mockNavigation.mockReturnValue({ state: 'idle', location: undefined });
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            expect(mockTrackViewCategory.mock.calls.slice(1).map(([data]) => [data.offset, data.isNavigation])).toEqual(
                [
                    [0, undefined],
                    [2, false],
                ]
            );
            expect(mockTrackViewCategory.mock.calls[2][0].searchResults).toEqual([{ productId: 'still-displayed' }]);
        });

        test('cancels pending handoff on withdrawal and recovers skipped batches without repeating the initial view', async () => {
            const loaderData = createAnalyticsData();
            let consentKey = 'accepted';
            vi.mocked(useAnalytics).mockImplementation(
                () =>
                    ({
                        consentKey,
                        trackViewCategory: mockTrackViewCategory,
                        trackClickProductInCategory: mockTrackClickProductInCategory,
                    }) as never
            );
            let view!: ReturnType<typeof render>;
            await flush(() => {
                view = render(renderAnalyticsPage(loaderData));
            });
            let handoff!: (tracked: boolean) => void;
            mockTrackViewCategory.mockImplementationOnce(
                () =>
                    new Promise<boolean>((resolve) => {
                        handoff = resolve;
                    })
            );
            await flush(() =>
                mockUseLoadMoreProducts.mock.calls.at(-1)?.[0].onLoad({
                    hits: [{ productId: 'product-3' }],
                    offset: 2,
                    limit: 1,
                    total: 25,
                })
            );
            const signal = mockTrackViewCategory.mock.calls[1][1] as AbortSignal;
            mockTrackViewCategory.mockResolvedValueOnce(false);
            consentKey = 'declined';
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            expect(signal.aborted).toBe(true);
            await flush(() => handoff(false));
            consentKey = 'accepted';
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            expect(mockTrackViewCategory.mock.calls.map(([data]) => [data.offset, data.isNavigation])).toEqual([
                [0, undefined],
                [2, false],
                [2, false],
                [2, false],
            ]);
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(4);
        });

        test('a late cancelled attempt cannot erase a newer successful category handoff', async () => {
            const loaderData = createAnalyticsData();
            let consentKey = 'unknown';
            vi.mocked(useAnalytics).mockImplementation(
                () =>
                    ({
                        consentKey,
                        trackViewCategory: mockTrackViewCategory,
                        trackClickProductInCategory: mockTrackClickProductInCategory,
                    }) as never
            );
            let cancelled!: (tracked: boolean) => void;
            mockTrackViewCategory.mockImplementationOnce(
                () =>
                    new Promise<boolean>((resolve) => {
                        cancelled = resolve;
                    })
            );
            let view!: ReturnType<typeof render>;
            await flush(() => {
                view = render(renderAnalyticsPage(loaderData));
            });
            consentKey = 'accepted';
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            await flush(() => cancelled(false));
            consentKey = 'declined';
            await flush(() => view.rerender(renderAnalyticsPage(loaderData)));
            expect(mockTrackViewCategory).toHaveBeenCalledTimes(2);
        });

        test('should track product impressions after loading more products', async () => {
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 24,
            };
            const loadedProduct = { productId: 'product-25', productName: 'Product 25' };

            await act(async () => {
                render(
                    <MemoryRouter>
                        <AllProvidersWrapper>
                            <CategoryPage loaderData={loaderData} />
                        </AllProvidersWrapper>
                    </MemoryRouter>
                );
                await Promise.resolve();
            });
            await waitFor(() => expect(mockTrackViewCategory).toHaveBeenCalled());
            mockTrackViewCategory.mockClear();
            mockUseLoadMoreProducts.mock.calls.at(-1)?.[0].onLoad({
                hits: [loadedProduct],
                total: 25,
                offset: 24,
                limit: 1,
            });

            await waitFor(() =>
                expect(mockTrackViewCategory).toHaveBeenCalledWith(
                    {
                        category: mockCategory,
                        isNavigation: false,
                        searchResults: [loadedProduct],
                        sort: 'best-matches',
                        refinements: {},
                        offset: 24,
                        limit: 1,
                        total: 25,
                    },
                    expect.any(AbortSignal)
                )
            );
        });

        test('should track initial impressions before loaded products', async () => {
            let resolveNonCritical: (value: ShopperSearch.schemas['ProductSearchResult']) => void;
            const searchResultNonCritical = new Promise<ShopperSearch.schemas['ProductSearchResult']>((resolve) => {
                resolveNonCritical = resolve;
            });
            let resolveInitialTracking: (tracked: boolean) => void;
            const initialTracking = new Promise<boolean>((resolve) => {
                resolveInitialTracking = resolve;
            });
            mockTrackViewCategory.mockReturnValueOnce(initialTracking);
            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: mockSearchResult,
                searchResultNonCritical,
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 24,
            };
            const loadedProduct = { productId: 'product-25', productName: 'Product 25' };

            await act(async () => {
                render(
                    <MemoryRouter>
                        <AllProvidersWrapper>
                            <CategoryPage loaderData={loaderData} />
                        </AllProvidersWrapper>
                    </MemoryRouter>
                );
                await Promise.resolve();
            });
            mockUseLoadMoreProducts.mock.calls.at(-1)?.[0].onLoad({
                hits: [loadedProduct],
                total: 25,
                offset: 24,
                limit: 1,
            });
            expect(mockTrackViewCategory).not.toHaveBeenCalled();

            await act(async () => {
                resolveNonCritical(mockSearchResult);
                await searchResultNonCritical;
            });

            await waitFor(() => expect(mockTrackViewCategory).toHaveBeenCalledTimes(1));
            expect(mockTrackViewCategory.mock.calls[0][0].offset).toBe(0);

            await act(async () => {
                resolveInitialTracking(true);
                await initialTracking;
            });

            await waitFor(() => expect(mockTrackViewCategory).toHaveBeenCalledTimes(2));
            expect(mockTrackViewCategory.mock.calls[1][0]).toEqual(
                expect.objectContaining({ searchResults: [loadedProduct], offset: 24 })
            );
        });

        test('should render without errors when analytics is not available', async () => {
            // Temporarily mock useAnalytics to return null
            vi.mocked(useAnalytics).mockReturnValueOnce(null as any);

            const loaderData: CategoryPageData = {
                category: mockCategory,
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                categoryId: 'electronics',
                refine: ['cgid=electronics'],
                currency: 'USD',
                locale: 'en-US',
                pageUrl: 'http://localhost/category/test',
                categorySchema: Promise.resolve(null),
                seoPagination: null,
                initialCount: 24,
            };

            // Should render without errors even when analytics is null
            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <CategoryPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByText('Electronics (25)')).toBeInTheDocument();
            });
        });
    });
});

describe('CategoryPage clientLoader', () => {
    test('is the listing history cache loader', () => {
        expect(clientLoader).toEqual(expect.any(Function));
        // Document loads keep the server data: a `hydrate` flag would run the client loader on them.
        expect(clientLoader).not.toHaveProperty('hydrate', true);
    });
});

describe('CategoryPage shouldRevalidate', () => {
    // The revalidation policy itself is covered by src/lib/revalidation/routes/category.test.ts. Here we
    // only assert the route wires up that exact function, so the behavior isn't re-tested per route.
    test('re-exports the shared listing revalidation policy', () => {
        expect(shouldRevalidate).toBe(sharedShouldRevalidate);
    });
});
