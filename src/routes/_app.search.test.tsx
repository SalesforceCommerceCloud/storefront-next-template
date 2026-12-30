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
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createMemoryRouter, MemoryRouter, RouterProvider, useLocation } from 'react-router';
import type { ShopperExperience, ShopperSearch } from '@/scapi';
import SearchPage, {
    clientLoader,
    loader,
    shouldRevalidate,
    type SearchPageData,
    SearchPageMetadata,
} from './_app.search';
import { shouldRevalidate as sharedShouldRevalidate } from '@/lib/revalidation/routes/category';
import { createLoaderArgs, createTestContext } from '@/lib/test-utils';
import { fetchSearchProducts } from '@/lib/api/search.server';
import { recordReturnedHitCount } from '@/lib/api/search-returned-count.server';
import { peekResolved, resolvedPromise } from '@/lib/history-cache';
import { fetchPageWithComponentData } from '@/lib/page-designer/page-loader.server';
import { getConfig, useConfig } from '@salesforce/storefront-next-runtime/config';
import type { AppConfig } from '@/types/config';
import { getRegionDefinition } from '@/lib/decorators/region-definition';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { useAnalytics } from '@/hooks/use-analytics';
import type { Route } from './+types/_app.search';

const mockNavigation = vi.hoisted(() =>
    vi.fn<() => { state: string; location?: { pathname: string; search: string; hash: string } }>(() => ({
        state: 'idle',
    }))
);

vi.mock('react-router', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router')>();
    return {
        ...actual,
        useNavigation: mockNavigation,
    };
});

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => ({
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
    })),
}));

// Mock data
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
    query: 'shoes',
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

/** Rebuilds loader data from in-memory navigation for route analytics tests. */
function SearchAnalyticsHarness({ loaderData }: { loaderData: SearchPageData }) {
    const location = useLocation();
    const searchParams = new URLSearchParams(location.search);
    const offset = Number(searchParams.get('offset') ?? 0);
    const sort = searchParams.get('sort') ?? loaderData.searchResultCritical.selectedSortingOption;
    const pageData = React.useMemo(
        () => ({
            ...loaderData,
            searchResultCritical: { ...loaderData.searchResultCritical, offset, selectedSortingOption: sort },
            searchResultNonCritical: Promise.resolve({ ...loaderData.searchResultCritical, hits: [], offset }),
            pageUrl: `http://localhost${location.pathname}${location.search}`,
        }),
        [loaderData, location.pathname, location.search, offset, sort]
    );

    return (
        <AllProvidersWrapper>
            <SearchPage loaderData={pageData} />
        </AllProvidersWrapper>
    );
}

// Mock Page Designer mode - must be before Region mock
vi.mock('@salesforce/storefront-next-runtime/design/mode', () => ({
    isDesignModeActive: vi.fn(() => false),
}));

const mockRegionProps = vi.hoisted(() => vi.fn());

// Mock the Region component
vi.mock('@/components/region', async () => {
    const { isDesignModeActive } = await import('@salesforce/storefront-next-runtime/design/mode');

    return {
        Region: (props: any) => {
            mockRegionProps(props);
            const { page, regionId } = props;
            const region = page.regions?.find((candidate: any) => candidate.id === regionId);
            if (!region) return null;

            // Don't render if no components and not in design mode
            if (!region.components?.length && !isDesignModeActive()) return null;

            return <div data-testid="region" data-region-id={regionId} />;
        },
    };
});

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
vi.mock('@/components/category-skeleton', () => ({
    ProductTileSkeleton: () => <div data-testid="product-tile-skeleton" />,
    default: () => <div data-testid="category-skeleton" />,
}));

vi.mock('@/components/category-pagination', () => ({
    default: () => <div data-testid="category-pagination" />,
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
vi.mock('@/lib/api/search.server', () => ({
    fetchSearchProducts: vi.fn(),
}));

vi.mock('@/lib/page-designer/page-loader.server', () => ({
    fetchPageWithComponentData: vi.fn(),
}));

vi.mock('@/middlewares/auth.server', () => ({
    getAuth: vi.fn(() => ({ customerId: null })),
}));

// Mock analytics with controllable mock functions
const mockTrackViewSearch = vi.fn();
const mockTrackClickProductInSearch = vi.fn();
let mockConsentKey = 'accepted';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
// Analytics UUID fixtures exclude the unrelated mutation transport instance.
vi.mock('@/extensions/store-locator/providers/selection', () => ({
    default: ({ children }: { children: React.ReactNode }) => children,
}));
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
let uuidCounter = 0;
Object.defineProperty(globalThis.crypto, 'randomUUID', {
    value: vi.fn(() => `search-result-${++uuidCounter}` as `${string}-${string}-${string}-${string}-${string}`),
    writable: true,
});

vi.mock('@/hooks/use-analytics', () => ({
    useAnalytics: vi.fn(() => ({
        consentKey: mockConsentKey,
        trackViewSearch: mockTrackViewSearch,
        trackClickProductInSearch: mockTrackClickProductInSearch,
    })),
}));

// Mock config
vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => {
    const actual = await importOriginal<object>();
    const mockConfigValue = {
        pages: { category: {} },
        commerce: {
            sites: [
                {
                    id: 'test-site',
                    defaultLocale: 'en-US',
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
    return {
        ...actual,
        getConfig: vi.fn(() => mockConfigValue),
        useConfig: vi.fn(() => mockConfigValue),
    };
});

describe('SearchPage', () => {
    const mockContext = createTestContext();
    const mockConfig: AppConfig = {
        pages: { category: {} },
        commerce: {
            sites: [
                {
                    id: 'test-site',
                    defaultLocale: 'en-US',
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

    beforeEach(() => {
        vi.clearAllMocks();
        mockNavigation.mockReturnValue({ state: 'idle' });
        mockConsentKey = 'accepted';
        mockTrackViewSearch.mockReset().mockResolvedValue(true);
        uuidCounter = 0;
        (getConfig as any).mockReturnValue(mockConfig);
        vi.mocked(useConfig).mockReturnValue(mockConfig);
        (fetchSearchProducts as any).mockResolvedValue(mockSearchResult);
        (fetchPageWithComponentData as any).mockResolvedValue({
            ...createMockPage(),
            componentData: {},
        });
    });

    describe('Decorators', () => {
        test('should have PageType decorator', () => {
            const metadata = Reflect.getMetadata('page:type', SearchPageMetadata);
            expect(metadata).toBeDefined();
            expect(metadata.name).toBe('Search Results Page');
            expect(metadata.description).toBe('Search results page with product listings and personalized content');
        });

        test('should have RegionDefinition decorator with three regions', () => {
            const topFullWidthRegion = getRegionDefinition(SearchPageMetadata, 'searchTopFullWidth');
            expect(topFullWidthRegion).toBeDefined();
            expect(topFullWidthRegion?.id).toBe('searchTopFullWidth');
            expect(topFullWidthRegion?.name).toBe('Top Full Width Region');
            expect(topFullWidthRegion?.maxComponents).toBe(5);

            const topContentRegion = getRegionDefinition(SearchPageMetadata, 'searchTopContent');
            expect(topContentRegion).toBeDefined();
            expect(topContentRegion?.id).toBe('searchTopContent');
            expect(topContentRegion?.name).toBe('Top Content Region');

            const bottomRegion = getRegionDefinition(SearchPageMetadata, 'searchBottom');
            expect(bottomRegion).toBeDefined();
            expect(bottomRegion?.id).toBe('searchBottom');
            expect(bottomRegion?.name).toBe('Bottom Region');
        });
    });

    describe('loader', () => {
        test('should fetch search data and page with correct parameters', async () => {
            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes&offset=0'),
                mockContext,
                {
                    pattern: '/search',
                }
            );

            const result = await loader(args);

            expect(fetchSearchProducts).toHaveBeenCalledWith(mockContext, {
                q: 'shoes',
                limit: 2,
                offset: 0,
                sort: '',
                refine: [],
                currency: 'GBP',
            });

            expect(fetchSearchProducts).toHaveBeenCalledWith(mockContext, {
                q: 'shoes',
                limit: 8,
                offset: 2,
                sort: '',
                refine: [],
                currency: 'GBP',
            });

            expect(fetchPageWithComponentData).toHaveBeenCalledWith(args, { pageId: 'search' });
            expect(result.searchTerm).toBe('shoes');
        });

        test('treats a non-numeric offset as the first page', async () => {
            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes&offset=abc'),
                mockContext,
                { pattern: '/search' }
            );

            await loader(args);

            expect(fetchSearchProducts).toHaveBeenCalledWith(
                mockContext,
                expect.objectContaining({ limit: 2, offset: 0 })
            );
            expect(fetchSearchProducts).toHaveBeenCalledWith(
                mockContext,
                expect.objectContaining({ limit: 8, offset: 2 })
            );
        });

        test('treats a negative offset as the first page', async () => {
            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes&offset=-5'),
                mockContext,
                { pattern: '/search' }
            );

            await loader(args);

            expect(fetchSearchProducts).toHaveBeenCalledWith(
                mockContext,
                expect.objectContaining({ limit: 2, offset: 0 })
            );
            expect(fetchSearchProducts).toHaveBeenCalledWith(
                mockContext,
                expect.objectContaining({ limit: 8, offset: 2 })
            );
        });

        test('returns the positions the critical search consumed, counting hidden products', async () => {
            // One of the two critical positions held a product hidden from search results.
            vi.mocked(fetchSearchProducts).mockResolvedValueOnce(
                recordReturnedHitCount({ ...mockSearchResult, hits: mockSearchResult.hits?.slice(0, 1) }, 2)
            );
            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes'),
                mockContext,
                { pattern: '/search' }
            );

            const result = await loader(args);

            expect(result.searchResultCritical.hits).toHaveLength(1);
            expect(result.criticalReturnedCount).toBe(2);
        });

        test('starts Page Designer and the non-critical search before the critical search resolves', async () => {
            let resolveCriticalSearch!: (result: ShopperSearch.schemas['ProductSearchResult']) => void;
            const nonCriticalResult = { ...mockSearchResult, offset: 2 };
            vi.mocked(fetchSearchProducts)
                .mockReturnValueOnce(
                    new Promise((resolve) => {
                        resolveCriticalSearch = resolve;
                    })
                )
                .mockResolvedValueOnce(nonCriticalResult);
            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes'),
                mockContext,
                { pattern: '/search' }
            );

            const resultPromise = loader(args);

            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                q: 'shoes',
                limit: 8,
                offset: 2,
                sort: '',
                refine: [],
                currency: 'GBP',
            });
            expect(fetchPageWithComponentData).toHaveBeenCalledTimes(1);

            resolveCriticalSearch(mockSearchResult);
            const result = await resultPromise;

            await expect(result.searchResultNonCritical).resolves.toBe(nonCriticalResult);
            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
        });

        test('waits for Page Designer data before resolving the loader', async () => {
            const page = { ...createMockPage(), componentData: {} };
            let resolvePage!: (resolvedPage: typeof page) => void;
            vi.mocked(fetchPageWithComponentData).mockReturnValue(
                new Promise((resolve) => {
                    resolvePage = resolve;
                })
            );
            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes'),
                mockContext,
                { pattern: '/search' }
            );
            let loaderResolved = false;

            const resultPromise = loader(args).then((result) => {
                loaderResolved = true;
                return result;
            });

            await vi.waitFor(() => expect(fetchSearchProducts).toHaveBeenCalledTimes(2));
            expect(loaderResolved).toBe(false);

            resolvePage(page);
            await expect(resultPromise).resolves.toEqual(expect.objectContaining({ page }));
        });

        test('propagates a critical search failure when the concurrent Page Designer request also rejects', async () => {
            vi.mocked(fetchSearchProducts).mockRejectedValue(new Error('Search request failed'));
            vi.mocked(fetchPageWithComponentData).mockRejectedValue(new Error('Page request failed'));
            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes'),
                mockContext,
                { pattern: '/search' }
            );

            await expect(loader(args)).rejects.toThrow('Search request failed');
        });

        test('observes the non-critical search promise immediately so a late rejection cannot go unhandled', async () => {
            // Mirrors entry.server.tsx's stream-timeout abort, which force-rejects any deferred
            // promise still pending once the SSR stream times out. searchResultNonCritical must be
            // part of the loader's Promise.allSettled observer alongside the other concurrent requests.
            const allSettledSpy = vi.spyOn(Promise, 'allSettled');

            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes'),
                mockContext,
                { pattern: '/search' }
            );

            const result = await loader(args);

            expect(allSettledSpy).toHaveBeenCalledWith(expect.arrayContaining([result.searchResultNonCritical]));
            allSettledSpy.mockRestore();

            // The observer must not swallow the rejection: it should still surface to any
            // consumer that awaits/subscribes to the returned promise.
            vi.mocked(fetchSearchProducts)
                .mockResolvedValueOnce(mockSearchResult)
                .mockRejectedValueOnce(new Error('Search request failed'));
            const secondArgs = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=boots'),
                mockContext,
                { pattern: '/search' }
            );
            const secondResult = await loader(secondArgs);
            await expect(secondResult.searchResultNonCritical).rejects.toThrow('Search request failed');
        });

        test('should handle query parameters correctly', async () => {
            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request(
                    'https://example.com/search?q=boots&offset=20&sort=price-low-to-high&refine=color:red&refine=size:10'
                ),
                mockContext,
                { pattern: '/search' }
            );

            await loader(args);

            expect(fetchSearchProducts).toHaveBeenCalledWith(
                mockContext,
                expect.objectContaining({
                    q: 'boots',
                    offset: 20,
                    sort: 'price-low-to-high',
                    refine: ['color:red', 'size:10'],
                })
            );
        });

        test('should parse filters query param into initialFiltersOpen', async () => {
            const openArgs: Route.LoaderArgs = {
                request: new Request('https://example.com/search?q=shoes&filters=open'),
                url: new URL('https://example.com/search?q=shoes&filters=open'),
                context: mockContext,
                params: { siteId: 'test-site', localeId: 'en-US' },
                pattern: '/search',
            };
            const closedArgs: Route.LoaderArgs = {
                request: new Request('https://example.com/search?q=shoes&filters=closed'),
                url: new URL('https://example.com/search?q=shoes&filters=closed'),
                context: mockContext,
                params: { siteId: 'test-site', localeId: 'en-US' },
                pattern: '/search',
            };

            const openResult = await loader(openArgs);
            const closedResult = await loader(closedArgs);

            expect(openResult.initialFiltersOpen).toBe(true);
            expect(closedResult.initialFiltersOpen).toBe(false);
        });

        test('should split search results into critical and non-critical', async () => {
            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes'),
                mockContext,
                {
                    pattern: '/search',
                }
            );

            await loader(args);

            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                q: 'shoes',
                limit: 2,
                offset: 0,
                sort: '',
                refine: [],
                currency: 'GBP',
            });
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                q: 'shoes',
                limit: 8,
                offset: 2,
                sort: '',
                refine: [],
                currency: 'GBP',
            });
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

            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes'),
                mockContext,
                {
                    pattern: '/search',
                }
            );
            await loader(args);

            // Verify: Critical request asks for 4
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                q: 'shoes',
                limit: 4,
                offset: 0,
                sort: '',
                refine: [],
                currency: 'GBP',
            });

            // Verify: The non-critical request starts with the critical one, from the requested count (4)
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                q: 'shoes',
                limit: 20,
                offset: 4,
                sort: '',
                refine: [],
                currency: 'GBP',
            });

            // Verify: The critical page came back short before the end (2 of 25), so the window is fetched again from
            // the actual returned count (2), not config (4). This prevents gaps: offset should be 2, not 4
            expect(fetchSearchProducts).toHaveBeenCalledTimes(3);
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(3, mockContext, {
                q: 'shoes',
                limit: 22, // 24 - 2 (actual) = 22
                offset: 2, // Starts at 2, not 4 - prevents gap!
                sort: '',
                refine: [],
                currency: 'GBP',
            });
        });

        test('should cap critical limit when config.critical > config.limit', async () => {
            // Setup: Config has critical=30 but limit=24
            const mockConfigHighCritical = {
                ...mockConfig,
                search: { products: { hits: { limit: 24, critical: 30 } } },
            } as AppConfig;
            (getConfig as any).mockReturnValue(mockConfigHighCritical);
            (fetchSearchProducts as any).mockResolvedValue(mockSearchResult);

            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes'),
                mockContext,
                {
                    pattern: '/search',
                }
            );
            await loader(args);

            // Verify: Critical request is capped at limit (24), not using config.critical (30)
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                q: 'shoes',
                limit: 24, // Capped at limit, not 30
                offset: 0,
                sort: '',
                refine: [],
                currency: 'GBP',
            });

            // Verify: Non-critical request limit should not be negative
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                q: 'shoes',
                limit: 22, // 24 - 2 (actual hits) = 22 (not negative!)
                offset: 2,
                sort: '',
                refine: [],
                currency: 'GBP',
            });
        });

        test('should handle API returning zero items', async () => {
            // Setup: API returns empty result
            const emptyResult = { ...mockSearchResult, hits: [], total: 0 };
            (fetchSearchProducts as any).mockResolvedValue(emptyResult);

            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes'),
                mockContext,
                {
                    pattern: '/search',
                }
            );
            await loader(args);

            // Verify: Critical request
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                q: 'shoes',
                limit: 2,
                offset: 0,
                sort: '',
                refine: [],
                currency: 'GBP',
            });

            // Verify: The non-critical request starts with the critical one. No results means the end was reached,
            // so its (empty) result is used and no further request is sent
            expect(fetchSearchProducts).toHaveBeenCalledTimes(2);
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                q: 'shoes',
                limit: 8,
                offset: 2,
                sort: '',
                refine: [],
                currency: 'GBP',
            });
        });

        test('should handle small limits correctly', async () => {
            // Setup: Small limit config
            const mockConfigSmallLimit = {
                ...mockConfig,
                search: { products: { hits: { limit: 4, critical: 2 } } },
            } as AppConfig;
            (getConfig as any).mockReturnValue(mockConfigSmallLimit);
            (fetchSearchProducts as any).mockResolvedValue(mockSearchResult);

            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes'),
                mockContext,
                {
                    pattern: '/search',
                }
            );
            await loader(args);

            // Verify: Critical request
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(1, mockContext, {
                q: 'shoes',
                limit: 2,
                offset: 0,
                sort: '',
                refine: [],
                currency: 'GBP',
            });

            // Verify: Non-critical request with small remaining limit
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                q: 'shoes',
                limit: 2, // 4 - 2 = 2
                offset: 2,
                sort: '',
                refine: [],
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

            const args = createLoaderArgs<Route.LoaderArgs>(
                new Request('https://example.com/search?q=shoes'),
                mockContext,
                {
                    pattern: '/search',
                }
            );
            await loader(args);

            // Verify: Non-critical limit should be 0 or positive, never negative
            expect(fetchSearchProducts).toHaveBeenNthCalledWith(2, mockContext, {
                q: 'shoes',
                limit: 8, // 10 - 2 (actual returned) = 8 (not negative)
                offset: 2,
                sort: '',
                refine: [],
                currency: 'GBP',
            });
        });
    });

    describe('SearchPage Component', () => {
        test('should apply initialFiltersOpen from loader data', async () => {
            const openLoaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                initialFiltersOpen: true,
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            const closedLoaderData: SearchPageData = {
                ...openLoaderData,
                initialFiltersOpen: false,
            };

            const { unmount } = render(
                <MemoryRouter initialEntries={['/search?q=shoes&filters=open']}>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={openLoaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('category-refinements')).toBeInTheDocument();
            });

            unmount();

            render(
                <MemoryRouter initialEntries={['/search?q=shoes&filters=closed']}>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={closedLoaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.queryByTestId('category-refinements')).not.toBeInTheDocument();
            });
        });

        test('should render search results', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('active-filters')).toBeInTheDocument();
                expect(screen.getByText('shoes (25)')).toBeInTheDocument();
                expect(screen.getByTestId('product-grid')).toBeInTheDocument();
            });
        });

        test('observes the derived hits promise immediately so a late rejection cannot go unhandled', () => {
            // DeferredProductGrid never mounts <Await> on the render pass that creates this
            // promise (its idle callback only fires from a useEffect), so without its own
            // Promise.allSettled guard, the .then()-derived promise below has no consumer yet.
            const allSettledSpy = vi.spyOn(Promise, 'allSettled');

            let rejectNonCritical: (reason: unknown) => void = () => {};
            const searchResultNonCritical = new Promise<ShopperSearch.schemas['ProductSearchResult']>(
                (_resolve, reject) => {
                    rejectNonCritical = reject;
                }
            );

            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical,
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            const derivedPromises = allSettledSpy.mock.calls
                .map(([promises]) => Array.from(promises))
                .find((promises) => promises.length === 1 && promises[0] !== searchResultNonCritical);
            expect(derivedPromises).toBeDefined();
            const derivedPromise = derivedPromises?.[0];

            allSettledSpy.mockRestore();

            // The observer must not swallow the rejection: it should still surface to any
            // real consumer (here, our own assertion) that awaits/subscribes to it.
            rejectNonCritical(new Error('Search request failed'));
            return expect(derivedPromise).rejects.toThrow('Search request failed');
        });

        test('marks only the top full-width Page Designer region as critical', () => {
            const page = { ...createMockPage(), componentData: {} };
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page,
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            const regionProps = new Map(mockRegionProps.mock.calls.map(([props]) => [props.regionId, props]));
            expect(regionProps.get('searchTopFullWidth')).toEqual(expect.objectContaining({ page, critical: true }));
            expect(regionProps.get('searchTopContent')?.critical).toBeUndefined();
            expect(regionProps.get('searchBottom')?.critical).toBeUndefined();
        });

        test('should render region when it has components', async () => {
            const mockRegion = {
                id: 'searchTopContent',
                components: [
                    {
                        id: 'hero-1',
                        typeId: 'Content.hero',
                        data: {},
                    },
                ],
            };

            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage([mockRegion]), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                const regions = screen.queryAllByTestId('region');
                expect(regions.length).toBe(1);
                expect(regions[0]).toHaveAttribute('data-region-id', 'searchTopContent');
            });
        });

        test('should not render regions when no components', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage([]), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.queryByTestId('region')).not.toBeInTheDocument();
            });
        });

        test('should render pagination when results total is greater than 1', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: { ...mockSearchResult, total: 50 },
                searchResultNonCritical: Promise.resolve({ ...mockSearchResult, total: 50 }),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('category-pagination')).toBeInTheDocument();
            });
        });

        test('should not render pagination when total is 1 or less', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: { ...mockSearchResult, total: 1 },
                searchResultNonCritical: Promise.resolve({ ...mockSearchResult, total: 1 }),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.queryByTestId('category-pagination')).not.toBeInTheDocument();
            });
        });

        test('should render refinements and sorting', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                const filterButtons = screen.getAllByTestId('filters-button');
                expect(filterButtons).toHaveLength(2);
                expect(screen.getByTestId('category-sorting')).toBeInTheDocument();
            });
        });

        test('should render empty regions in design mode', async () => {
            const { isDesignModeActive } = await import('@salesforce/storefront-next-runtime/design/mode');
            vi.mocked(isDesignModeActive).mockReturnValue(true);

            const mockRegion = {
                id: 'searchTopContent',
                components: [],
            };

            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage([mockRegion]), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                const regions = screen.queryAllByTestId('region');
                expect(regions.length).toBeGreaterThan(0);
                const searchTopContentRegion = regions.find(
                    (r) => r.getAttribute('data-region-id') === 'searchTopContent'
                );
                expect(searchTopContentRegion).toBeInTheDocument();
            });
        });

        test('should not render empty regions in normal mode', async () => {
            const { isDesignModeActive } = await import('@salesforce/storefront-next-runtime/design/mode');
            vi.mocked(isDesignModeActive).mockReturnValue(false);

            const mockRegion = {
                id: 'searchTopContent',
                components: [],
            };

            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage([mockRegion]), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.queryByTestId('region')).not.toBeInTheDocument();
            });
        });

        test('should not render sorting when no sorting options available', async () => {
            const searchResultWithoutSorting = { ...mockSearchResult, sortingOptions: [] };
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: searchResultWithoutSorting,
                searchResultNonCritical: Promise.resolve(searchResultWithoutSorting),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.queryByTestId('category-sorting')).not.toBeInTheDocument();
            });
        });

        test('should remount when currency changes', async () => {
            const loaderData1: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            const { rerender } = render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData1} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            const loaderData2: SearchPageData = {
                ...loaderData1,
                currency: 'EUR',
            };

            rerender(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData2} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByText('shoes (25)')).toBeInTheDocument();
            });
        });

        test('should handle empty hits array', async () => {
            const searchResultWithoutHits = { ...mockSearchResult, hits: [], total: 0 };
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: searchResultWithoutHits,
                searchResultNonCritical: Promise.resolve(searchResultWithoutHits),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByText('shoes (0)')).toBeInTheDocument();
                expect(screen.getByTestId('product-grid')).toBeInTheDocument();
            });
        });

        test('renders settled (cache-restored) first-page data without placeholders', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: {
                    ...mockSearchResult,
                    hits: mockSearchResult.hits?.slice(0, 1),
                    total: 100,
                    offset: 0,
                },
                searchResultNonCritical: resolvedPromise(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('0');
                expect(screen.getByTestId('non-critical-settled')).toHaveTextContent('settled');
            });
        });

        test('keeps streamed first-page data pending until it resolves', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: {
                    ...mockSearchResult,
                    hits: mockSearchResult.hits?.slice(0, 1),
                    total: 100,
                    offset: 0,
                },
                searchResultNonCritical: new Promise(() => {}),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(Number(screen.getByTestId('non-critical-skeleton-count').textContent)).toBeGreaterThan(0);
                expect(screen.getByTestId('non-critical-settled')).toHaveTextContent('pending');
            });
        });

        test('should show 0 skeletons when total is 0 (empty results)', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: { ...mockSearchResult, hits: [], total: 0, offset: 0 },
                searchResultNonCritical: Promise.resolve({ ...mockSearchResult, hits: [], total: 0 }),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('0');
            });
        });

        test('should show 0 skeletons when total and offset are undefined', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: {
                    ...mockSearchResult,
                    hits: [],
                    total: undefined,
                    offset: undefined,
                } as unknown as SearchPageData['searchResultCritical'],
                searchResultNonCritical: Promise.resolve({ ...mockSearchResult, hits: [], total: 0 }),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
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

            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: { ...mockSearchResult, hits: manyHits as any, total: 100, offset: 0 },
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('8');
                // Math.max(0, Math.min(limit 10, 100 - 0) - 8) = 2
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('2');
            });
        });

        test('should reserve every first-page tile that streams in after the critical hits', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: {
                    ...mockSearchResult,
                    hits: mockSearchResult.hits?.slice(0, 2),
                    total: 100,
                    offset: 0,
                },
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('2');
                // Math.max(0, Math.min(limit 10, 100 - 0) - 2) = 8
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('8');
            });
        });

        test('should respect remaining products when fewer than a page is available', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: {
                    ...mockSearchResult,
                    hits: mockSearchResult.hits?.slice(0, 2),
                    total: 6,
                    offset: 0,
                },
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('2');
                // Math.max(0, Math.min(limit 10, 6 - 0) - 2) = 4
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

            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: { ...mockSearchResult, hits: fourHits as any, total: 30, offset: 20 },
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('4');
                // Math.max(0, Math.min(limit 10, 30 - 20) - 4) = 6
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('6');
            });
        });

        test('should show 0 skeletons when offset >= total', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: {
                    ...mockSearchResult,
                    hits: mockSearchResult.hits?.slice(0, 2),
                    total: 24,
                    offset: 24,
                },
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('2');
                // Math.max(0, Math.min(limit 10, 24 - 24) - 2) = 0
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('0');
            });
        });

        test('should never show negative skeleton count', async () => {
            const tenHits = Array.from({ length: 10 }, (_, i) => ({
                productId: `product-${i}`,
                productName: `Product ${i}`,
                price: 29.99,
                currency: 'USD',
            }));

            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: { ...mockSearchResult, hits: tenHits as any, total: 5, offset: 0 },
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('critical-count')).toHaveTextContent('10');
                // Math.max(0, Math.min(limit 10, 5 - 0) - 10) = 0
                expect(screen.getByTestId('non-critical-skeleton-count')).toHaveTextContent('0');
            });
        });
    });

    describe('Analytics Integration', () => {
        const recoveryData: SearchPageData = {
            searchTerm: 'shoes',
            searchResultCritical: mockSearchResult,
            searchResultNonCritical: Promise.resolve({ ...mockSearchResult, hits: [] }),
            page: { ...createMockPage(), componentData: {} },
            currency: 'USD',
            locale: 'en-US',
            refine: [],
            pageUrl: 'http://localhost/search?q=shoes',
        };

        beforeEach(() => {
            mockTrackViewSearch.mockClear();
            mockTrackClickProductInSearch.mockClear();
        });

        function searchView(loaderData = recoveryData) {
            return (
                <MemoryRouter initialEntries={['/search?q=shoes']}>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );
        }

        test('recovers the unchanged search after consent without consuming a skipped execution', async () => {
            mockConsentKey = 'unknown';
            mockTrackViewSearch.mockResolvedValueOnce(false);
            const { rerender } = render(searchView());
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));

            mockConsentKey = 'accepted';
            rerender(searchView());
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(2));
            expect(mockTrackViewSearch.mock.calls[1][0]).toEqual(
                expect.objectContaining({ searchResultId: 'search-result-1', startsSearchExecution: true })
            );

            mockConsentKey = 'other-consent';
            rerender(searchView());
            await act(() => Promise.resolve());
            expect(mockTrackViewSearch).toHaveBeenCalledTimes(2);
        });

        test.each([
            '/product/shoes',
            '/search?q=boots',
            '/search?q=shoes#next',
        ])('cancels analytics while navigation to %s is pending', async (destination) => {
            mockTrackViewSearch.mockReturnValueOnce(new Promise<boolean>(() => {}));
            const { rerender } = render(searchView());
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));
            const signal = mockTrackViewSearch.mock.calls[0][1] as AbortSignal;
            const url = new URL(destination, 'http://localhost');
            mockNavigation.mockReturnValue({ state: 'loading', location: url });
            rerender(searchView());
            expect(signal.aborted).toBe(true);
            mockConsentKey = 'changed';
            rerender(searchView());
            await act(() => Promise.resolve());
            expect(mockTrackViewSearch).toHaveBeenCalledTimes(1);
        });

        test('does not cancel analytics for a pending client-only filters change', async () => {
            mockTrackViewSearch.mockReturnValueOnce(new Promise<boolean>(() => {}));
            const { rerender } = render(searchView());
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));
            const signal = mockTrackViewSearch.mock.calls[0][1] as AbortSignal;
            mockNavigation.mockReturnValue({
                state: 'loading',
                location: new URL('http://localhost/search?q=shoes&filters=open'),
            });
            rerender(searchView());
            expect(signal.aborted).toBe(false);
            expect(mockTrackViewSearch).toHaveBeenCalledTimes(1);
        });

        test('does not dispatch deferred results while meaningful navigation is pending', async () => {
            let resolveResults!: (result: ShopperSearch.schemas['ProductSearchResult']) => void;
            const loaderData = {
                ...recoveryData,
                searchResultNonCritical: new Promise<ShopperSearch.schemas['ProductSearchResult']>(
                    (resolve) => (resolveResults = resolve)
                ),
            };
            const { rerender } = render(searchView(loaderData));
            mockNavigation.mockReturnValue({ state: 'loading', location: new URL('http://localhost/search?q=boots') });
            rerender(searchView(loaderData));
            await act(() => {
                resolveResults(mockSearchResult);
                return Promise.resolve();
            });
            expect(mockTrackViewSearch).not.toHaveBeenCalled();
        });

        test('recovers only the current page and preserves the execution across preconsent pagination and page size', async () => {
            mockConsentKey = 'unknown';
            mockTrackViewSearch.mockResolvedValue(false);
            const router = createMemoryRouter(
                [{ path: '*', element: <SearchAnalyticsHarness loaderData={recoveryData} /> }],
                { initialEntries: ['/search?q=shoes'] }
            );
            const { rerender } = render(<RouterProvider router={router} />);
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));
            await act(() => router.navigate('/search?q=shoes&offset=10'));
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(2));

            vi.mocked(useConfig).mockReturnValue({
                ...mockConfig,
                search: { products: { hits: { limit: 20, critical: 2 } } },
            } as AppConfig);
            rerender(<RouterProvider router={router} />);
            await act(() => router.navigate('/search?q=shoes&offset=20'));
            await waitFor(() => expect(mockTrackViewSearch.mock.lastCall?.[0].offset).toBe(20));
            const skippedCalls = mockTrackViewSearch.mock.calls.length;

            mockConsentKey = 'accepted';
            mockTrackViewSearch.mockResolvedValue(true);
            rerender(<RouterProvider router={router} />);
            await act(() => router.navigate('/search?q=shoes&offset=20&filters=open'));
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(skippedCalls + 1));
            expect(mockTrackViewSearch.mock.lastCall?.[0]).toEqual(
                expect.objectContaining({
                    searchResultId: 'search-result-1',
                    startsSearchExecution: true,
                    offset: 20,
                    limit: 20,
                    total: 25,
                    searchResults: mockSearchResult.hits,
                })
            );
            expect(mockTrackViewSearch.mock.calls.every(([data]) => data.searchResultId === 'search-result-1')).toBe(
                true
            );
        });

        test.each(['withdrawal', 'criteria', 'unmount'])('aborts a pending analytics handoff on %s', async (change) => {
            let finish!: (handedOff: boolean) => void;
            mockTrackViewSearch.mockReturnValueOnce(new Promise<boolean>((resolve) => (finish = resolve)));
            const { rerender, unmount } = render(searchView());
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));
            const signal = mockTrackViewSearch.mock.calls[0][1] as AbortSignal;
            expect(signal).toBeInstanceOf(AbortSignal);
            expect(signal.aborted).toBe(false);

            // A fresh analytics object with unchanged effective consent must not cancel pending work.
            rerender(searchView());
            await act(() => Promise.resolve());
            expect(signal.aborted).toBe(false);
            expect(mockTrackViewSearch).toHaveBeenCalledTimes(1);

            mockTrackViewSearch.mockResolvedValue(false);
            const nextData = change === 'criteria' ? { ...recoveryData, searchTerm: 'boots' } : recoveryData;
            if (change === 'unmount') {
                unmount();
            } else {
                mockConsentKey = 'declined';
                rerender(searchView(nextData));
                await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(2));
            }
            expect(signal.aborted).toBe(true);
            await act(() => {
                finish(change === 'criteria');
                return Promise.resolve();
            });

            if (change !== 'unmount') {
                mockConsentKey = 'accepted';
                mockTrackViewSearch.mockResolvedValue(true);
                rerender(searchView(nextData));
                await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(3));
                expect(mockTrackViewSearch.mock.lastCall?.[0]).toEqual(
                    expect.objectContaining({
                        searchResultId: change === 'criteria' ? 'search-result-2' : 'search-result-1',
                        startsSearchExecution: true,
                    })
                );
            } else {
                expect(mockTrackViewSearch).toHaveBeenCalledTimes(1);
            }
        });

        test.each(['navigation', 'unmount'])('drops deferred results after %s', async (change) => {
            let resolveResults!: (result: ShopperSearch.schemas['ProductSearchResult']) => void;
            const staleData = {
                ...recoveryData,
                searchResultNonCritical: new Promise<ShopperSearch.schemas['ProductSearchResult']>(
                    (resolve) => (resolveResults = resolve)
                ),
            };
            const { rerender, unmount } = render(searchView(staleData));
            expect(mockTrackViewSearch).not.toHaveBeenCalled();
            if (change === 'unmount') {
                unmount();
            } else {
                rerender(searchView({ ...recoveryData, searchTerm: 'boots' }));
                await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));
            }
            await act(() => {
                resolveResults(mockSearchResult);
                return Promise.resolve();
            });
            expect(mockTrackViewSearch).toHaveBeenCalledTimes(change === 'unmount' ? 0 : 1);
            if (change === 'navigation') {
                expect(mockTrackViewSearch.mock.lastCall?.[0]).toEqual(
                    expect.objectContaining({ searchInputText: 'boots', startsSearchExecution: true })
                );
            }
        });

        test('cancels the previous page while analytics is waiting and starts only the current page', async () => {
            let finish!: (handedOff: boolean) => void;
            mockTrackViewSearch.mockReturnValueOnce(new Promise<boolean>((resolve) => (finish = resolve)));
            const router = createMemoryRouter(
                [{ path: '*', element: <SearchAnalyticsHarness loaderData={recoveryData} /> }],
                { initialEntries: ['/search?q=shoes'] }
            );
            render(<RouterProvider router={router} />);
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));
            const signal = mockTrackViewSearch.mock.calls[0][1] as AbortSignal;
            await act(() => router.navigate('/search?q=shoes&offset=10'));
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(2));
            expect(signal.aborted).toBe(true);
            expect(mockTrackViewSearch.mock.lastCall?.[0]).toEqual(
                expect.objectContaining({ searchResultId: 'search-result-1', offset: 10, startsSearchExecution: true })
            );
            await act(() => {
                finish(true);
                return Promise.resolve();
            });
            await act(() => router.navigate('/search?q=shoes&offset=20'));
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(3));
            expect(mockTrackViewSearch.mock.lastCall?.[0]).toEqual(
                expect.objectContaining({ searchResultId: 'search-result-1', offset: 20, startsSearchExecution: false })
            );
        });

        test('consumes a true handoff after withdrawal without repeating the view or initial Search', async () => {
            let finish!: (handedOff: boolean) => void;
            mockTrackViewSearch.mockReturnValueOnce(new Promise<boolean>((resolve) => (finish = resolve)));
            const router = createMemoryRouter(
                [{ path: '*', element: <SearchAnalyticsHarness loaderData={recoveryData} /> }],
                { initialEntries: ['/search?q=shoes'] }
            );
            const { rerender } = render(<RouterProvider router={router} />);
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));
            const signal = mockTrackViewSearch.mock.calls[0][1] as AbortSignal;
            mockConsentKey = 'declined';
            mockTrackViewSearch.mockResolvedValue(false);
            await act(() => router.navigate('/search?q=shoes&filters=open'));
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(2));
            expect(signal.aborted).toBe(true);
            await act(() => {
                finish(true);
                return Promise.resolve();
            });

            mockConsentKey = 'accepted';
            mockTrackViewSearch.mockResolvedValue(true);
            rerender(<RouterProvider router={router} />);
            await act(() => router.navigate('/search?q=shoes&filters=closed'));
            expect(mockTrackViewSearch).toHaveBeenCalledTimes(2);
            await act(() => router.navigate('/search?q=shoes&offset=10'));
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(3));
            expect(mockTrackViewSearch.mock.lastCall?.[0]).toEqual(
                expect.objectContaining({ searchResultId: 'search-result-1', offset: 10, startsSearchExecution: false })
            );
        });

        test('counts an earlier page handoff without consuming the current skipped page', async () => {
            let finish!: (handedOff: boolean) => void;
            mockTrackViewSearch.mockReturnValueOnce(new Promise<boolean>((resolve) => (finish = resolve)));
            const router = createMemoryRouter(
                [{ path: '*', element: <SearchAnalyticsHarness loaderData={recoveryData} /> }],
                { initialEntries: ['/search?q=shoes'] }
            );
            render(<RouterProvider router={router} />);
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));
            mockConsentKey = 'declined';
            mockTrackViewSearch.mockResolvedValue(false);
            await act(() => router.navigate('/search?q=shoes&offset=10'));
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(2));
            await act(() => {
                finish(true);
                return Promise.resolve();
            });
            mockConsentKey = 'accepted';
            mockTrackViewSearch.mockResolvedValue(true);
            await act(() => router.navigate('/search?q=shoes&offset=10&filters=open'));
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(3));
            expect(mockTrackViewSearch.mock.lastCall?.[0]).toEqual(
                expect.objectContaining({ searchResultId: 'search-result-1', offset: 10, startsSearchExecution: false })
            );
        });

        test('uses current consent when deferred results resolve after withdrawal', async () => {
            let resolveResults!: (result: ShopperSearch.schemas['ProductSearchResult']) => void;
            const loaderData = {
                ...recoveryData,
                searchResultNonCritical: new Promise<ShopperSearch.schemas['ProductSearchResult']>(
                    (resolve) => (resolveResults = resolve)
                ),
            };
            const { rerender } = render(searchView(loaderData));
            mockConsentKey = 'declined';
            mockTrackViewSearch.mockResolvedValue(false);
            rerender(searchView(loaderData));
            await act(() => {
                resolveResults({ ...mockSearchResult, hits: [] });
                return Promise.resolve();
            });
            expect(mockTrackViewSearch).toHaveBeenCalledTimes(1);
            expect((mockTrackViewSearch.mock.calls[0][1] as AbortSignal).aborted).toBe(false);

            mockConsentKey = 'accepted';
            mockTrackViewSearch.mockResolvedValue(true);
            rerender(searchView(loaderData));
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(2));
            expect(mockTrackViewSearch.mock.lastCall?.[0]).toEqual(
                expect.objectContaining({ searchResultId: 'search-result-1', startsSearchExecution: true })
            );
        });

        test('recovers zero results once under Strict Mode without replacing the Search Result ID', async () => {
            const emptyData = {
                ...recoveryData,
                searchResultCritical: { ...mockSearchResult, total: 0, hits: [] },
            };
            mockConsentKey = 'unknown';
            mockTrackViewSearch.mockResolvedValue(false);
            const { rerender } = render(<React.StrictMode>{searchView(emptyData)}</React.StrictMode>);
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));
            mockConsentKey = 'accepted';
            mockTrackViewSearch.mockResolvedValue(true);
            rerender(<React.StrictMode>{searchView(emptyData)}</React.StrictMode>);
            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(2));
            expect(mockTrackViewSearch.mock.lastCall?.[0]).toEqual(
                expect.objectContaining({
                    searchResultId: 'search-result-1',
                    startsSearchExecution: true,
                    total: 0,
                    searchResults: [],
                })
            );
            rerender(<React.StrictMode>{searchView(emptyData)}</React.StrictMode>);
            await act(() => Promise.resolve());
            expect(mockTrackViewSearch).toHaveBeenCalledTimes(2);
        });

        test('should reuse one Search Result ID across pagination and start the execution once', async () => {
            const pageOneData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve({ ...mockSearchResult, hits: [] }),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search?q=shoes',
            };

            const router = createMemoryRouter(
                [{ path: '*', element: <SearchAnalyticsHarness loaderData={pageOneData} /> }],
                { initialEntries: ['/global/en-US/search?q=shoes'] }
            );
            render(<RouterProvider router={router} />);

            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));
            const firstEvent = mockTrackViewSearch.mock.calls[0][0];

            await act(() => router.navigate('/global/en-US/search?q=shoes&offset=10'));

            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(2));
            const secondEvent = mockTrackViewSearch.mock.calls[1][0];

            expect(firstEvent.searchResultId).toBeTruthy();
            expect(firstEvent.searchResultId).toBe('search-result-1');
            expect(secondEvent.searchResultId).toBe(firstEvent.searchResultId);
            expect(firstEvent.startsSearchExecution).toBe(true);
            expect(secondEvent.startsSearchExecution).toBe(false);
        });

        test('should start a new Search Execution when criteria change', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve({ ...mockSearchResult, hits: [] }),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search?q=shoes',
            };
            const router = createMemoryRouter(
                [{ path: '*', element: <SearchAnalyticsHarness loaderData={loaderData} /> }],
                { initialEntries: ['/global/en-US/search?q=shoes'] }
            );
            render(<RouterProvider router={router} />);

            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));
            const firstEvent = mockTrackViewSearch.mock.calls[0][0];

            await act(() => router.navigate('/global/en-US/search?q=shoes&sort=price-low-to-high'));

            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(2));
            const secondEvent = mockTrackViewSearch.mock.calls[1][0];
            expect(secondEvent.searchResultId).toBe('search-result-2');
            expect(secondEvent.searchResultId).not.toBe(firstEvent.searchResultId);
            expect(secondEvent.startsSearchExecution).toBe(true);
        });

        test('should start a new Search Execution after leaving and returning', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve({ ...mockSearchResult, hits: [] }),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search?q=shoes',
            };
            const renderSearch = () =>
                render(
                    <MemoryRouter initialEntries={['/global/en-US/search?q=shoes']}>
                        <AllProvidersWrapper>
                            <SearchPage loaderData={loaderData} />
                        </AllProvidersWrapper>
                    </MemoryRouter>
                );
            const firstRender = renderSearch();

            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(1));
            const firstEvent = mockTrackViewSearch.mock.calls[0][0];
            firstRender.unmount();
            renderSearch();

            await waitFor(() => expect(mockTrackViewSearch).toHaveBeenCalledTimes(2));
            const secondEvent = mockTrackViewSearch.mock.calls[1][0];
            expect(secondEvent.searchResultId).toBe('search-result-2');
            expect(secondEvent.searchResultId).not.toBe(firstEvent.searchResultId);
            expect(secondEvent.startsSearchExecution).toBe(true);
        });

        test('should call trackClickProductInSearch when product is clicked', async () => {
            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('product-grid')).toBeInTheDocument();
            });

            // Click on a product
            const productItems = screen.getAllByTestId('product-item');
            productItems[0].click();

            expect(mockTrackClickProductInSearch).toHaveBeenCalledWith({
                searchInputText: 'shoes',
                product: expect.objectContaining({ productId: 'product-1' }),
            });
        });

        test('should render without errors when analytics is not available', async () => {
            // Temporarily mock useAnalytics to return null
            vi.mocked(useAnalytics).mockReturnValueOnce(null as any);

            const loaderData: SearchPageData = {
                searchTerm: 'shoes',
                searchResultCritical: mockSearchResult,
                searchResultNonCritical: Promise.resolve(mockSearchResult),
                page: { ...createMockPage(), componentData: {} },
                currency: 'USD',
                locale: 'en-US',
                refine: [],
                pageUrl: 'http://localhost/search',
            };

            // Should render without errors even when analytics is null
            render(
                <MemoryRouter>
                    <AllProvidersWrapper>
                        <SearchPage loaderData={loaderData} />
                    </AllProvidersWrapper>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByText('shoes (25)')).toBeInTheDocument();
            });
        });
    });
});

describe('SearchPage clientLoader', () => {
    test('is the listing history cache loader', () => {
        expect(clientLoader).toEqual(expect.any(Function));
        // Document loads keep the server data: a `hydrate` flag would run the client loader on them.
        expect(clientLoader).not.toHaveProperty('hydrate', true);
    });
});

describe('SearchPage shouldRevalidate', () => {
    // The revalidation policy itself is covered by src/lib/revalidation/routes/category.test.ts. Here we
    // only assert the route wires up that exact function, so the behavior isn't re-tested per route.
    test('re-exports the shared listing revalidation policy', () => {
        expect(shouldRevalidate).toBe(sharedShouldRevalidate);
    });
});
