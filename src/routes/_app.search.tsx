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
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { shoppingContext } from '@/extensions/store-locator/lib/store-selection.server';
import { withCommerceResponse } from '@/extensions/store-locator/providers/commerce-response';
import { ProductTileSkeleton } from '@/components/category-skeleton';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useAsyncError, useLocation, useNavigation } from 'react-router';
import type { Route } from './+types/_app.search';
import type { ShopperSearch } from '@/scapi';
import { NormalizedApiError } from '@/lib/api/normalized-api-error';
import { redirectLocalInventorySearch } from '@/lib/product/local-inventory-search.server';
import { fetchSearchProducts } from '@/lib/api/search.server';
import { getConfig, useConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext, useSite } from '@salesforce/storefront-next-runtime/site-context';
import { getLogger } from '@/lib/logger.server';
import { getCriticalCount } from '@/lib/product/grid-layout';
import { getFirstPageCount, getNonCriticalSkeletonCount } from '@/lib/product/product-grid-skeleton-count';
import { startNonCriticalSearch } from '@/lib/product/split-product-search.server';
import { getReturnedHitCount } from '@/lib/api/search-returned-count.server';
import CategoryPagination from '@/components/category-pagination';
import ActiveFilters from '@/components/category-refinements/active-filters';
import FiltersButton from '@/components/category-refinements/filters-button';
import CategoryRefinements from '@/components/category-refinements';
import CategorySorting from '@/components/category-sorting';
import DeferredProductGrid from '@/components/product-grid';
import { useTranslation } from 'react-i18next';
import { useAnalytics } from '@/hooks/use-analytics';
import { useListingLoaderCache } from '@/hooks/use-listing-loader-cache';
import { peekResolved, resolvedPromise } from '@/lib/history-cache';
import { createListingClientLoader } from '@/lib/product/listing-loader-cache';
import { PageType } from '@/lib/decorators/page-type';
import { RegionDefinition } from '@/lib/decorators/region-definition';
import { Region } from '@/components/region';
import { SeoMeta } from '@/components/seo-meta';
import { buildSeoPageUrl } from '@/lib/seo/page-url.server';
import { redirectToCanonicalPath } from '@/lib/seo/canonical-redirect.server';
import { fetchPageWithComponentData } from '@/lib/page-designer/page-loader.server';
import {
    getInitialFiltersOpen,
    getSearchWithoutFiltersParam,
    useFiltersPanelState,
} from '@/hooks/use-filters-panel-state';

@PageType({
    name: 'Search Results Page',
    description: 'Search results page with product listings and personalized content',
    supportedAspectTypes: [],
})
@RegionDefinition([
    {
        id: 'searchTopFullWidth',
        name: 'Top Full Width Region',
        description: 'Full screen width region at the top of search results',
        maxComponents: 5,
    },
    {
        id: 'searchTopContent',
        name: 'Top Content Region',
        description: 'Content width region below sort/filter, above product grid',
        maxComponents: 5,
    },
    {
        id: 'searchBottom',
        name: 'Bottom Region',
        description: 'Region at the bottom of search results after product grid',
        maxComponents: 5,
    },
])
export class SearchPageMetadata {}

export type SearchPageData = {
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    contextRevision?: string;
    searchTerm: string;
    searchResultCritical: ShopperSearch.schemas['ProductSearchResult'];
    searchResultNonCritical: Promise<ShopperSearch.schemas['ProductSearchResult']>;
    /** Positions the critical search consumed, counting products hidden from search results. */
    criticalReturnedCount?: number;
    page: Awaited<ReturnType<typeof fetchPageWithComponentData>>;
    pageUrl: string;
    refine: string[];
    currency: string;
    locale: string;
    initialFiltersOpen?: boolean;
};

/**
 * Server-side loader function that fetches search results data.
 * This function runs on the server during SSR and prepares data for the search page.
 * @returns Object containing search results, refinements, and page metadata
 */
export async function loader(args: Route.LoaderArgs): Promise<SearchPageData> {
    const { context, request } = args;
    const requestUrl = new URL(request.url);
    redirectToCanonicalPath(requestUrl);
    redirectLocalInventorySearch(context, requestUrl);
    const { searchParams } = requestUrl;
    const offset = Math.max(0, parseInt(searchParams.get('offset') || '0', 10) || 0);
    const q = searchParams.get('q') ?? '';
    const sort = searchParams.get('sort') ?? '';
    const refine = searchParams.getAll('refine');
    const initialFiltersOpen = getInitialFiltersOpen(searchParams);
    const config = getConfig(context);
    const logger = getLogger(context);

    const siteCtx = context.get(siteContext);
    if (!siteCtx) {
        logger.error('Search: site context is not available');
        throw new Response('Site context is not available', { status: 500 });
    }
    const { currency } = siteCtx;
    const locale = siteCtx.locale.id;

    const limit = config.search.products.hits.limit;

    // Ensure criticalCount doesn't exceed limit to prevent negative non-critical limit
    const criticalCount = getCriticalCount(config.pages.category?.grid, config.search.products.hits.critical ?? 4);
    const safeCriticalCount = Math.min(criticalCount, limit);

    logger.debug('Search: loader starting', { q, offset, sort, refineCount: refine.length });
    const searchResultCriticalPromise = fetchSearchProducts(context, {
        q,
        limit: safeCriticalCount,
        offset,
        sort,
        refine,
        currency,
    });
    // The rest of the first page starts now too, so the full grid waits for the slower search, not both in turn.
    // Its tiles still render after first paint, so the server HTML and LCP are unchanged.
    const searchResultNonCritical = startNonCriticalSearch({
        critical: searchResultCriticalPromise,
        fetchWindow: (window) =>
            fetchSearchProducts(context, {
                q,
                ...window,
                sort,
                refine,
                currency,
            }),
        offset,
        limit,
        criticalCount: safeCriticalCount,
    });
    const pagePromise = fetchPageWithComponentData(args, {
        pageId: 'search',
    });

    // Observe the concurrent requests immediately so a failure in one cannot leave another rejection unhandled,
    // including when entry.server.tsx's stream timeout force-rejects a slow non-critical search. Awaiting or
    // returning the original promises still propagates their errors.
    //
    // The footwear PDP's recommendation rails (pdp-recommendations.server.ts) guard the same
    // stream-timeout crash differently, by racing the promise to a local timeout instead of
    // observing it, because that path is fine degrading to an empty rail on timeout.
    void Promise.allSettled([searchResultCriticalPromise, searchResultNonCritical, pagePromise]);

    const searchResultCritical = await searchResultCriticalPromise;
    logger.info('Search: results loaded', { query: q, total: searchResultCritical.total, offset });

    const pageUrl = buildSeoPageUrl(context, requestUrl);

    return {
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        contextRevision: context.get(shoppingContext)?.contextRevision,
        searchTerm: q,
        searchResultCritical,
        searchResultNonCritical,
        criticalReturnedCount: getReturnedHitCount(searchResultCritical),
        page: await pagePromise,
        pageUrl,
        refine,
        currency,
        locale,
        initialFiltersOpen,
    };
}

export { shouldRevalidate } from '@/lib/revalidation/routes/category';

// Deliberate exception to the no-`clientLoader` rule: it only answers Back/Forward arrivals from the listing history
// cache and otherwise defers to the server loader. See docs/README-DATA.md#listing-history-cache.
// oxlint-disable-next-line no-restricted-exports
export const clientLoader = createListingClientLoader<SearchPageData>();

function ProductGridError() {
    const rawError = useAsyncError();
    const error = rawError instanceof NormalizedApiError ? rawError : null;
    const { t } = useTranslation('common');
    return (
        <div role="alert" className="col-span-full py-8 text-center text-muted-foreground">
            <p>{t('productGrid.loadFailed')}</p>
            {import.meta.env.DEV && error && (
                <div className="mt-2 text-xs font-mono text-muted-foreground/70">
                    {error.status && <span>{error.status} </span>}
                    {error.message && <p>{error.message}</p>}
                </div>
            )}
        </div>
    );
}

function SearchPage({ loaderData }: { loaderData: SearchPageData }) {
    useListingLoaderCache(loaderData);
    const {
        searchTerm,
        searchResultCritical,
        searchResultNonCritical,
        criticalReturnedCount,
        page,
        pageUrl,
        refine,
        currency,
        locale,
        initialFiltersOpen,
    } = loaderData;
    const { t } = useTranslation('search');
    const config = useConfig();
    const { site } = useSite();
    const limit = config.search.products.hits.limit;

    const [filtersOpen, toggleFiltersOpen] = useFiltersPanelState(initialFiltersOpen);

    // Reserve placeholders for the first-page tiles that stream in after the critical hits (see helper).
    // Data restored from the history cache is already settled and renders in the first frame, without placeholders.
    const nonCriticalCount = peekResolved(searchResultNonCritical)
        ? 0
        : getNonCriticalSkeletonCount(
              getFirstPageCount(limit, searchResultCritical.total, searchResultCritical.offset),
              criticalReturnedCount ?? searchResultCritical.hits?.length ?? 0
          );

    const analytics = useAnalytics();
    const consentKey = analytics?.consentKey;
    const lastTrackedSearchRef = useRef<string | null>(null);
    const currentSearchKeyRef = useRef<string | null>(null);
    const searchExecutionRef = useRef<{ criteria: string; searchResultId: string; started: boolean } | null>(null);

    const location = useLocation();
    const navigation = useNavigation();
    const searchWithoutFiltersParam = useMemo(() => getSearchWithoutFiltersParam(location.search), [location.search]);
    const isDeparting =
        navigation.state !== 'idle' &&
        !!navigation.location &&
        (navigation.location.pathname !== location.pathname ||
            getSearchWithoutFiltersParam(navigation.location.search) !== searchWithoutFiltersParam ||
            navigation.location.hash !== location.hash);
    const pageIdentity = `${currency}-${locale}`;
    const analyticsKey = `${site.id}-${pageIdentity}-${location.pathname}-${searchWithoutFiltersParam}-${location.hash}-${limit}`;
    const productGridDataKey = `${pageIdentity}-${searchWithoutFiltersParam}`;
    const searchCriteria = JSON.stringify([
        searchTerm,
        searchResultCritical.selectedSortingOption ?? '',
        [...refine].sort(),
        site.id,
        locale,
        currency,
    ]);
    const selectedFiltersCount = useMemo(
        () =>
            new URLSearchParams(location.search)
                .getAll('refine')
                .filter((value) => !value.startsWith('orderable_only=')).length,
        [location.search]
    );
    const isProductGridLoading = useMemo(() => {
        if (navigation.state === 'idle' || !navigation.location) {
            return false;
        }
        const currentRefines = new URLSearchParams(location.search).getAll('refine');
        const nextRefines = new URLSearchParams(navigation.location.search).getAll('refine');
        return (
            currentRefines.length !== nextRefines.length ||
            currentRefines.some((currentRefine, index) => currentRefine !== nextRefines[index])
        );
    }, [location.search, navigation.location, navigation.state]);

    const nonCriticalPromise = useMemo(() => {
        // Settled (cache-restored) data: a settled promise, so the grid renders it without suspending.
        const settled = peekResolved(searchResultNonCritical);
        if (settled) {
            return resolvedPromise(settled.value.hits ?? []);
        }
        const hitsPromise = searchResultNonCritical.then((r) => r.hits ?? []);
        // Observe immediately: DeferredProductGrid never mounts <Await> during the SSR render
        // pass (useDeferredRender's idle callback is a client-only useEffect), so this derived
        // promise has no consumer yet when it's created here. Without this guard, a stream-timeout
        // rejection on searchResultNonCritical propagates to this unobserved promise and crashes
        // the server the same way the loader-level guard prevents for searchResultNonCritical itself.
        void Promise.allSettled([hitsPromise]);
        return hitsPromise;
    }, [searchResultNonCritical]);

    const handleProductClick = useCallback(
        (product: ShopperSearch.schemas['ProductSearchHit']) => {
            if (analytics) {
                void analytics.trackClickProductInSearch({
                    searchInputText: searchTerm,
                    product,
                });
            }
        },
        [analytics, searchTerm]
    );

    useEffect(() => {
        currentSearchKeyRef.current = analyticsKey;
        if (analytics && !isDeparting && analyticsKey !== lastTrackedSearchRef.current) {
            const controller = new AbortController();
            if (searchExecutionRef.current?.criteria !== searchCriteria) {
                searchExecutionRef.current = {
                    criteria: searchCriteria,
                    searchResultId: crypto.randomUUID(),
                    started: false,
                };
            }
            const execution = searchExecutionRef.current;

            void nonCriticalPromise
                .then(async (searchHitsData: ShopperSearch.schemas['ProductSearchHit'][]) => {
                    if (controller.signal.aborted) return;
                    const handedOff = await analytics.trackViewSearch(
                        {
                            searchResultId: execution.searchResultId,
                            startsSearchExecution: !execution.started,
                            searchInputText: searchTerm,
                            searchResults: [...(searchResultCritical.hits ?? []), ...searchHitsData],
                            sort:
                                searchResultCritical.selectedSortingOption ||
                                searchResultCritical.sortingOptions?.[0]?.label ||
                                '',
                            refinements: searchResultCritical.selectedRefinements ?? {},
                            offset: searchResultCritical.offset,
                            limit,
                            total: searchResultCritical.total,
                        },
                        controller.signal
                    );
                    // Cancellation cannot undo a handoff that already occurred.
                    if (handedOff === true) {
                        execution.started = true;
                        if (searchExecutionRef.current === execution && currentSearchKeyRef.current === analyticsKey) {
                            lastTrackedSearchRef.current = analyticsKey;
                        }
                    }
                })
                .catch(() => {
                    // Analytics and deferred-result failures must not interrupt the rendered route.
                });

            return () => {
                controller.abort();
            };
        }
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [searchTerm, searchCriteria, analyticsKey, nonCriticalPromise, consentKey, isDeparting]);

    return (
        <>
            <SeoMeta
                title={
                    searchTerm
                        ? t('titleWithQuery', { query: searchTerm, defaultValue: `Results for "${searchTerm}"` })
                        : t('title', { defaultValue: 'Search' })
                }
                description={
                    searchTerm
                        ? t('meta.descriptionWithQuery', {
                              query: searchTerm,
                              count: searchResultCritical.total,
                              defaultValue: `${searchResultCritical.total} results for "${searchTerm}"`,
                          })
                        : t('meta.description', { defaultValue: 'Search our store for products' })
                }
                openGraph={{ type: 'website', url: pageUrl }}
            />
            <div className="pb-16">
                <div className="section-container">
                    <div className="mb-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                        <div>
                            <p>{t('results')}</p>
                            <h1 className="text-3xl font-bold leading-none tracking-[-0.75px] text-card-foreground">
                                {searchTerm} ({searchResultCritical.total})
                            </h1>
                        </div>
                        {searchResultCritical?.sortingOptions && searchResultCritical.sortingOptions.length > 0 && (
                            <div className="flex-shrink-0">
                                <CategorySorting result={searchResultCritical} />
                            </div>
                        )}
                    </div>

                    {/* searchTopFullWidth */}
                    <Region className="mb-8" page={page} regionId="searchTopFullWidth" critical={true} />

                    <div className="flex flex-col lg:flex-row gap-8">
                        {/* Filters toggle button - mobile only (above panel) */}
                        <div className="lg:hidden">
                            <FiltersButton
                                onClick={toggleFiltersOpen}
                                isActive={filtersOpen}
                                selectedFiltersCount={selectedFiltersCount}
                            />
                        </div>

                        {/* Category Refinements - toggles visibility on left side */}
                        {filtersOpen && (
                            <div className="w-full lg:w-64 lg:flex-shrink-0">
                                <CategoryRefinements result={searchResultCritical} refine={refine} />
                            </div>
                        )}

                        <div className="flex-grow">
                            {/* Filters toggle button - desktop only (inside content area) */}
                            <div className="mb-4 hidden lg:block">
                                <FiltersButton
                                    onClick={toggleFiltersOpen}
                                    isActive={filtersOpen}
                                    selectedFiltersCount={selectedFiltersCount}
                                />
                            </div>

                            <ActiveFilters result={searchResultCritical} />

                            {/* searchTopContent */}
                            <Region className="mb-8" page={page} regionId="searchTopContent" />

                            <DeferredProductGrid
                                key={productGridDataKey}
                                critical={searchResultCritical.hits ?? []}
                                nonCritical={nonCriticalPromise}
                                nonCriticalCount={nonCriticalCount}
                                hasRefinementsPanel={filtersOpen}
                                isLoading={isProductGridLoading}
                                handleProductClick={handleProductClick}
                                errorElement={<ProductGridError />}
                            />

                            {searchResultCritical.total > 1 && (
                                <div className="mt-10">
                                    <CategoryPagination
                                        limit={limit}
                                        offset={searchResultCritical.offset}
                                        total={searchResultCritical.total}
                                    />
                                </div>
                            )}

                            {/* searchBottom */}
                            <Region className="mt-8" page={page} regionId="searchBottom" />
                        </div>
                    </div>
                </div>
            </div>
        </>
    );
}

let ScopedPage = SearchPage;
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
ScopedPage = withCommerceResponse(SearchPage, <ProductTileSkeleton />);
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
export default ScopedPage;
