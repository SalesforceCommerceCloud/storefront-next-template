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

// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import { Suspense, use, useCallback, useEffect, useMemo, useRef } from 'react';
import { useAsyncError, useLocation, useNavigation, useRouteLoaderData } from 'react-router';
import type { loader as rootLoader } from '@/root';
import type { Route } from './+types/_app.c.$';
import { ApiError, type ShopperProducts, type ShopperSearch } from '@/scapi';
import { NormalizedApiError } from '@/lib/api/normalized-api-error';
import { fetchCategory } from '@/lib/api/categories.server';
import { getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { redirectLocalInventorySearch } from '@/lib/product/local-inventory-search.server';
import { fetchSearchProducts } from '@/lib/api/search.server';
import {
    applyCategoryRouteRefinement,
    isCategoryRefinement,
    resolveCategoryRoute,
} from '@/lib/seo/url-resolution.server';
import { attemptRouteSeoFallback } from '@/lib/seo/route-fallback.server';
import { getAllQueryParams, getQueryParam, PRODUCT_SEARCH_QUERY_PARAMS } from '@/lib/query-params';
import { getConfig, useConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext, useSite } from '@salesforce/storefront-next-runtime/site-context';
import CategoryBreadcrumbs from '@/components/category-breadcrumbs';
import CategoryPagination from '@/components/category-pagination';
import LoadMore from '@/components/product-grid/load-more';
import { useLoadMoreProducts } from '@/hooks/use-load-more-products';
import { useListingLoaderCache } from '@/hooks/use-listing-loader-cache';
import { peekResolved, resolvedPromise } from '@/lib/history-cache';
import { createListingClientLoader } from '@/lib/product/listing-loader-cache';
import type { CategoryProductsResult } from '@/routes/resource.category-products';
import ActiveFilters from '@/components/category-refinements/active-filters';
import FiltersButton from '@/components/category-refinements/filters-button';
import CategoryRefinements from '@/components/category-refinements';
import CategorySorting from '@/components/category-sorting';
import DeferredProductGrid from '@/components/product-grid';
import { ProductTileSkeleton } from '@/components/category-skeleton';
import QuickFilters from '@/components/quick-filters';
import { useAnalytics } from '@/hooks/use-analytics';
import { PageType } from '@/lib/decorators/page-type';
import { RegionDefinition } from '@/lib/decorators/region-definition';
import { Region } from '@/components/region';
import { fetchPageWithComponentData } from '@/lib/page-designer/page-loader.server';
import CategoryBanner from '@/components/category-banner';
import CategoryBannerSkeleton from '@/components/category-banner/skeleton';
import { JsonLd } from '@/components/json-ld';
import { SeoMeta } from '@/components/seo-meta';
import { resolveSeoDescription } from '@/utils/seo-description.server';
import { loadPageSeo } from '@/lib/seo/page-meta-tags.server';
import { buildPageSeoMeta, suppressGeneratedSchema, type PageSeoData } from '@/lib/seo/page-meta-tags';
import { useTranslation } from 'react-i18next';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { UITarget } from '@/targets/ui-target';
import { generateCategorySchema } from '@/utils/category-schema';
import { getAppOrigin } from '@/lib/origin';
import { buildSeoPageUrl } from '@/lib/seo/page-url.server';
import { createCategoryUrl, getSiteSeoRoutes } from '@/route-paths';
import { getCategorySlugSegments } from '@/lib/seo/scapi-slugs';
import { buildUrlFromContext } from '@/lib/url.server';
import { getCanonicalResourceRedirect, redirectToCanonicalPath } from '@/lib/seo/canonical-redirect.server';
import {
    getInitialFiltersOpen,
    getSearchWithoutClientOnlyParams,
    getSearchWithoutFiltersParam,
    useFiltersPanelState,
} from '@/hooks/use-filters-panel-state';
import { getLogger } from '@/lib/logger.server';
import { uiConfig } from '@/lib/config.ui';
import { getCriticalCount } from '@/lib/product/grid-layout';
import { getFirstPageCount, getNonCriticalSkeletonCount } from '@/lib/product/product-grid-skeleton-count';
import { startNonCriticalSearch } from '@/lib/product/split-product-search.server';
import { getReturnedHitCount } from '@/lib/api/search-returned-count.server';

@PageType({
    name: 'Product Listing Page',
    description: 'Product listing page with product listings and personalized content',
    supportedAspectTypes: ['plp'],
})
@RegionDefinition([
    {
        id: 'plpTopFullWidth',
        name: 'Top Full Width Region',
        description: 'Full screen width region at the top of the results',
        maxComponents: 5,
    },
    {
        id: 'plpTopContent',
        name: 'Top Content Region',
        description: 'Content width region below sort/filter, above product grid',
        maxComponents: 5,
    },
    {
        id: 'plpBottom',
        name: 'Bottom Region',
        description: 'Region at the bottom of search results after product grid',
        maxComponents: 5,
    },
])
export class ProductListingPageMetadata {}

type CategoryPageData = {
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    contextRevision?: string;
    category: ShopperProducts.schemas['Category'];
    searchResultCritical: ShopperSearch.schemas['ProductSearchResult'];
    searchResultNonCritical: Promise<ShopperSearch.schemas['ProductSearchResult']>;
    page: Awaited<ReturnType<typeof fetchPageWithComponentData>>;
    categoryId: string;
    pageUrl: string;
    /** Plain-text meta description, resolved in the loader so the HTML parser stays server-side. */
    seoDescription?: string;
    pageSeo?: PageSeoData;
    refine: string[];
    currency: string;
    inventoryStore?: string;
    locale: string;
    initialFiltersOpen?: boolean;
    categorySchema: Promise<ReturnType<typeof generateCategorySchema> | null>;
    /** `rel=prev/next` crawl URLs for load-more mode, or `null` in traditional mode. */
    seoPagination: { prevUrl: string | null; nextUrl: string | null } | null;
    /** Products the server rendered on first paint. */
    initialCount: number;
    /** Positions the critical search consumed, counting products hidden from search results. */
    criticalReturnedCount?: number;
    /** Server-side offset for `?page=N` entry in load-more mode (0 for normal entry). */
    offset?: number;
};

function isCategorySlugResolutionMiss(error: unknown): error is NormalizedApiError {
    if (!(error instanceof NormalizedApiError) || error.status !== 400 || !(error.cause instanceof ApiError)) {
        return false;
    }
    return (
        error.cause.body.type ===
        'https://api.commercecloud.salesforce.com/documentation/error/v1/errors/invalid-category-slug-refinement'
    );
}

/**
 * Server-side loader function that fetches category data and product search results.
 * This function runs on the server during SSR and prepares data for the category page.
 * @returns Object containing search results, category data, and page metadata
 */
export async function loader(args: Route.LoaderArgs): Promise<CategoryPageData> {
    const { context, request } = args;
    const requestUrl = new URL(request.url);
    redirectToCanonicalPath(requestUrl);
    redirectLocalInventorySearch(context, requestUrl);
    const { searchParams } = requestUrl;
    const logger = getLogger(context);
    const config = getConfig(context);
    const siteCtx = context.get(siteContext);
    if (!siteCtx) {
        logger.error('Category: site context is not available');
        throw new Response('Site context is not available', { status: 500 });
    }
    const { currency } = siteCtx;
    const locale = siteCtx.locale.id;
    const routeResolution = resolveCategoryRoute({
        url: requestUrl,
        params: args.params,
        urlPrefix: config.url?.prefix,
        siteId: siteCtx.site.id,
        seoRoutes: config.url?.seoRoutes,
    });
    if (!routeResolution) {
        const fallback = await attemptRouteSeoFallback(context, request);
        if (fallback) return fallback as never;
        throw new Response('Category not found', { status: 404 });
    }
    const { categoryLookup, routeRefinement, slugPath } = routeResolution;
    logger.debug('Category: loader starting', {
        categoryLookup,
        offset: parseInt(searchParams.get('offset') || '0', 10),
    });
    const sort = getQueryParam(searchParams, PRODUCT_SEARCH_QUERY_PARAMS.SORT);
    const refine = getAllQueryParams(searchParams, PRODUCT_SEARCH_QUERY_PARAMS.REFINE);
    const initialFiltersOpen = getInitialFiltersOpen(searchParams);
    const limit = config.search.products.hits.limit;

    // Pagination params. Which ones are honored depends on the merchant's pagination mode:
    // - `traditional`: `?offset=N` drives the numbered page window (existing behavior).
    // - `load-more`: the client keeps the loaded products in the history cache for back/forward restoration;
    //   `?page=N` is the crawler/no-JS fallback that server-renders a single traditional page window.
    const paginationConfig = uiConfig.pages.category.pagination;
    const isLoadMoreMode = paginationConfig.mode === 'load-more';
    const requestedOffset = Math.max(
        0,
        parseInt(getQueryParam(searchParams, PRODUCT_SEARCH_QUERY_PARAMS.OFFSET) || '0', 10) || 0
    );
    const requestedPage = parseInt(searchParams.get('page') || '0', 10) || 0;
    // In load-more mode a `?page=N` request is the SEO/no-JS path — serve that page's offset window.
    const isPagedRequest = isLoadMoreMode && requestedPage > 1;
    const offset = isPagedRequest ? (requestedPage - 1) * limit : requestedOffset;
    const initialFetchLimit = limit;

    // Configured deterministic routes are authoritative. The built-in legacy route keeps its
    // existing cgid quick-filter behavior, but still drops unsupported cgslug conflicts.
    const effectiveRefine = config.url?.seoRoutes
        ? applyCategoryRouteRefinement(refine, routeRefinement)
        : [
              ...refine.filter((refinement) => !isCategoryRefinement(refinement)),
              refine.find((refinement) => refinement.startsWith('cgid=')) ?? routeRefinement,
          ];

    // Ensure criticalCount doesn't exceed limit to prevent negative non-critical limit
    const criticalCount = getCriticalCount(config.pages.category?.grid, config.search.products.hits.critical ?? 4);
    const safeCriticalCount = Math.min(criticalCount, limit);

    // Start independent I/O together. Awaiting these promises below preserves the category error
    // mapping without serializing their requests.
    const categoryPromise = fetchCategory(context, categoryLookup, 1);
    const searchResultCriticalPromise = fetchSearchProducts(context, {
        limit: safeCriticalCount,
        offset,
        sort,
        refine: effectiveRefine,
        currency,
    });
    // The rest of the first page starts now too, so the full grid waits for the slower search, not both in turn.
    // Its tiles still render after first paint, so the server HTML and LCP are unchanged.
    const searchResultNonCritical = startNonCriticalSearch({
        critical: searchResultCriticalPromise,
        fetchWindow: (window) =>
            fetchSearchProducts(context, {
                ...window,
                sort,
                refine: effectiveRefine,
                currency,
            }),
        offset,
        limit: initialFetchLimit,
        criticalCount: safeCriticalCount,
    });
    const immediatePagePromise = slugPath
        ? undefined
        : fetchPageWithComponentData(args, {
              aspectType: 'plp',
              categoryId: categoryLookup,
          });

    // Observe concurrent requests immediately so an early category failure cannot leave rejected
    // promises unhandled. Awaiting the original promises below still propagates their errors.
    void Promise.allSettled(
        immediatePagePromise
            ? [searchResultCriticalPromise, searchResultNonCritical, immediatePagePromise]
            : [searchResultCriticalPromise, searchResultNonCritical]
    );

    let categoryData: ShopperProducts.schemas['Category'] | undefined;
    try {
        categoryData = await categoryPromise;
    } catch (e) {
        if (e instanceof NormalizedApiError && e.status === 404) {
            const fallback = await attemptRouteSeoFallback(context, request);
            if (fallback) return fallback as never;
        }
        if (e instanceof NormalizedApiError && e.status) {
            throw new Response(e.message, { status: e.status });
        }
        throw new Response('Internal Server Error', { status: 500 });
    }

    // getCategory gives IDs precedence over slugs. A single-segment slug can therefore resolve to
    // the wrong category when another category owns that value as its ID. Require the returned
    // authoritative slug to match before using its ID, metadata, or Page Designer context.
    if (slugPath && categoryData.slug?.normalize('NFC') !== slugPath.normalize('NFC')) {
        const fallback = await attemptRouteSeoFallback(context, request);
        if (fallback) return fallback as never;
        throw new Response('Category not found', { status: 404 });
    }
    const categoryId = categoryData.id;
    const seoUrlContext = {
        siteId: siteCtx.site.id,
        urlPrefix: config.url?.prefix,
        seoRoutes: config.url?.seoRoutes,
    };
    const categorySlugSegments = getCategorySlugSegments(categoryData);
    const categoryRoute = getSiteSeoRoutes(seoUrlContext)?.category;
    const shouldConvergeCategoryPath = !slugPath && (!categoryRoute || categoryRoute.mode === 'id-suffix');
    if (shouldConvergeCategoryPath) {
        const canonicalCategoryPath = createCategoryUrl(
            { categoryId, slugSegments: categorySlugSegments ?? [] },
            seoUrlContext
        );
        const canonicalRedirect = getCanonicalResourceRedirect(
            requestUrl,
            buildUrlFromContext(canonicalCategoryPath, context)
        );
        if (canonicalRedirect) {
            throw canonicalRedirect;
        }
    }
    const pagePromise =
        immediatePagePromise ??
        fetchPageWithComponentData(args, {
            aspectType: 'plp',
            categoryId,
        });
    void pagePromise.catch(() => undefined);
    const { t } = getTranslation(context);
    const seoDescription = resolveSeoDescription([
        categoryData.pageDescription,
        categoryData.description,
        t('common:seoDescriptionFallback', {
            name: categoryData.name || categoryData.id,
            siteName: t('common:defaultSiteName'),
        }),
    ]);

    const pageSeoPromise = loadPageSeo(context, {
        target: { scope: 'product_listing', categoryId },
        page: pagePromise,
        defaults: {
            title: categoryData.name || categoryData.id,
            description: seoDescription,
            openGraph: { type: 'website', url: buildSeoPageUrl(context, requestUrl) },
        },
    });
    void pageSeoPromise.catch(() => undefined);

    let searchResultCritical: ShopperSearch.schemas['ProductSearchResult'];
    try {
        searchResultCritical = await searchResultCriticalPromise;
    } catch (error) {
        // Only a slug-specific 400 is a deterministic resolution miss. Other validation errors,
        // auth, throttling, network, timeout, and 5xx failures remain untouched.
        if (slugPath && isCategorySlugResolutionMiss(error)) {
            const fallback = await attemptRouteSeoFallback(context, request);
            if (fallback) return fallback as never;
            throw new Response(error.message, { status: 404 });
        }
        throw error;
    }

    const pageUrl = buildSeoPageUrl(context, requestUrl);

    // SEO / crawler pagination (load-more mode only). Expose `rel=prev/next` URLs so bots can discover
    // and crawl the full result set via `?page=N` even though shoppers use the JS "load more" flow.
    // These use the clean path + a single `page` param (canonical stays the base URL; see SeoMeta).
    const totalCount = searchResultCritical.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(totalCount / limit));
    const currentPage = isPagedRequest ? requestedPage : 1;
    const buildPageUrl = (p: number): string => {
        const params = new URLSearchParams();
        const paginationRefine = config.url?.seoRoutes
            ? refine.filter((refinement) => !isCategoryRefinement(refinement))
            : refine.filter((refinement) => !refinement.startsWith('cgslug='));
        for (const r of paginationRefine) {
            params.append('refine', r);
        }
        if (sort) params.set('sort', sort);
        if (p > 1) params.set('page', String(p));
        const qs = params.toString();
        return `${getAppOrigin(context)}${requestUrl.pathname}${qs ? `?${qs}` : ''}`;
    };
    const seoPagination = isLoadMoreMode
        ? {
              prevUrl: currentPage > 1 ? buildPageUrl(currentPage - 1) : null,
              nextUrl: currentPage < totalPages ? buildPageUrl(currentPage + 1) : null,
          }
        : null;

    // Generate category schema in loader (server-side) for SEO
    const categorySchemaPromise = searchResultNonCritical
        .then((searchResult: ShopperSearch.schemas['ProductSearchResult']) => {
            try {
                // Validate inputs before generating schema
                if (!categoryData || !searchResult) {
                    return null;
                }
                return generateCategorySchema({
                    category: categoryData,
                    searchResult: {
                        ...searchResult,
                        hits: [...(searchResultCritical.hits || []), ...(searchResult.hits || [])],
                    },
                    config,
                    seoUrlContext: {
                        siteId: siteCtx.site.id,
                        urlPrefix: config.url?.prefix,
                        seoRoutes: config.url?.seoRoutes,
                    },
                    pageUrl,
                    defaultCurrency: currency,
                });
            } catch (error) {
                logger.error('Error generating category schema in loader', {
                    error,
                });
                return null;
            }
        })
        .catch((error) => {
            logger.error('Error in category schema promise chain', {
                error,
            });
            return null;
        });

    // Merchant copy can contain authored HTML, so resolve the meta description to plain text here,
    // falling back to generated copy when the category has none.

    const pageSeo = await pageSeoPromise;
    return {
        pageSeo,
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        contextRevision: context.get(shoppingContext)?.contextRevision,
        category: categoryData,
        searchResultCritical,
        searchResultNonCritical,
        page: await pagePromise,
        categoryId,
        pageUrl,
        seoDescription,
        refine: effectiveRefine,
        inventoryStore: config.features?.localInventory?.enabled
            ? (getLocalInventoryContext(context)?.storeId ?? '')
            : undefined,
        currency,
        locale,
        initialFiltersOpen,
        categorySchema: categorySchemaPromise.then((schema) =>
            suppressGeneratedSchema(schema, pageSeo.merchantSchemaTypes)
        ),
        seoPagination,
        initialCount: getFirstPageCount(initialFetchLimit, searchResultCritical.total, offset),
        criticalReturnedCount: getReturnedHitCount(searchResultCritical),
        offset,
    };
}

export { shouldRevalidate } from '@/lib/revalidation/routes/category';

// Deliberate exception to the no-`clientLoader` rule: it only answers Back/Forward arrivals from the listing history
// cache and otherwise defers to the server loader. See docs/README-DATA.md#listing-history-cache.
// oxlint-disable-next-line no-restricted-exports
export const clientLoader = createListingClientLoader<CategoryPageData>();

/**
 * Category page component that displays a product category with filtering, sorting, and pagination.
 * This component uses the createPage factory to handle Suspense patterns.
 * @returns JSX element representing the category page
 */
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

/**
 * Component that renders JSON-LD schema when categorySchema promise resolves.
 * Must be inside Suspense boundary to ensure it streams correctly in SSR.
 */
function CategoryJsonLd({
    categorySchemaPromise,
}: {
    categorySchemaPromise: Promise<ReturnType<typeof generateCategorySchema> | null>;
}) {
    const categorySchema = use(categorySchemaPromise);
    const rootData = useRouteLoaderData<typeof rootLoader>('root');
    const nonce = rootData?.nonce ?? undefined;
    return categorySchema ? <JsonLd data={categorySchema} id="category-schema" nonce={nonce} /> : null;
}

function CategoryPage({ loaderData }: { loaderData: CategoryPageData }) {
    useListingLoaderCache(loaderData);
    const {
        category,
        searchResultCritical,
        searchResultNonCritical,
        page,
        categoryId,
        pageUrl,
        seoDescription,
        pageSeo,
        refine,
        locale,
        currency,
        initialFiltersOpen,
        categorySchema,
        seoPagination,
        initialCount,
        criticalReturnedCount,
        inventoryStore,
        offset = 0,
    } = loaderData;
    const config = useConfig();
    const { site } = useSite();
    const { t } = useTranslation();

    const [filtersOpen, toggleFiltersOpen] = useFiltersPanelState(initialFiltersOpen);
    const limit = config.search.products.hits.limit;

    // Reserve placeholders for the first-page tiles that stream in after the critical hits (see helper).
    const nonCriticalCount = peekResolved(searchResultNonCritical)
        ? 0
        : getNonCriticalSkeletonCount(initialCount, criticalReturnedCount ?? searchResultCritical.hits?.length ?? 0);

    const analytics = useAnalytics();
    const analyticsRef = useRef(analytics);
    analyticsRef.current = analytics;
    const consentKey = analytics?.consentKey;
    const resultsHeadingRef = useRef<HTMLHeadingElement>(null);

    const location = useLocation();
    const navigation = useNavigation();
    const searchWithoutFiltersParam = useMemo(() => getSearchWithoutFiltersParam(location.search), [location.search]);
    const isAnalyticsNavigation =
        navigation.state !== 'idle' &&
        !!navigation.location &&
        (navigation.location.pathname !== location.pathname ||
            getSearchWithoutFiltersParam(navigation.location.search) !== searchWithoutFiltersParam);
    const pageIdentity = `${site.id}-${categoryId}-${currency}-${locale}`;
    const productGridDataKey = `${pageIdentity}-${searchWithoutFiltersParam}-${inventoryStore ?? ''}`;
    const analyticsSequence = useMemo(() => {
        return {
            key: `${productGridDataKey}-${initialCount}-${offset}`,
            initialTracked: false,
            batches: [] as { result: CategoryProductsResult; tracked: boolean }[],
            send: undefined as (() => void) | undefined,
        };
    }, [productGridDataKey, initialCount, offset]);
    const currentAnalyticsSequenceRef = useRef<typeof analyticsSequence | null>(null);
    useEffect(() => {
        currentAnalyticsSequenceRef.current = analyticsSequence;
        return () => {
            currentAnalyticsSequenceRef.current = null;
        };
    }, [analyticsSequence]);
    const selectedFiltersCount = useMemo(
        () =>
            new URLSearchParams(location.search)
                .getAll('refine')
                .filter((value) => !value.startsWith('orderable_only=')).length,
        [location.search]
    );

    // QuickFilters "Shop by {label}" header is opt-in per build target via
    // `uiConfig.pages.category.showCategoryLabel`. When on, derive the label from
    // the active `cgid` refinement and pass it down; when off, pass nothing so
    // QuickFilters renders the chips-only baseline. Keeping this in the (shared)
    // route means QuickFilters stays presentational and no vertical has to fork
    // either the component or this route. See @/lib/config.ui.
    const categoryLabel = uiConfig.pages.category.showCategoryLabel
        ? searchResultCritical.refinements?.find((r) => r.attributeId === 'cgid')?.label
        : undefined;

    // When a vertical promotes the category (`cgid`) level into the side-panel filters as a grouped
    // facet (see `sidebarCategoryRefinement`), suppress the QuickFilters chip row so the same level
    // isn't filterable in two UIs at once. CategoryRefinements keeps `cgid` in the sidebar in that case.
    const sidebarCategoryFacetEnabled = uiConfig.pages.category.sidebarCategoryRefinement?.enabled ?? false;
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

    // Data restored from the history cache is already settled: derive its hits as a settled promise so the
    // grid renders them in the first frame instead of suspending on a fresh one.
    const nonCriticalPromise = useMemo(() => {
        const settled = peekResolved(searchResultNonCritical);
        return settled ? resolvedPromise(settled.value.hits ?? []) : searchResultNonCritical.then((r) => r.hits ?? []);
    }, [searchResultNonCritical]);

    // Pagination mode is merchant-configurable: `load-more` (button + infinite scroll, the default)
    // or `traditional` (numbered prev/next that navigates the URL offset). See @/lib/config.ui.
    const paginationConfig = uiConfig.pages.category.pagination;
    const isLoadMoreMode = paginationConfig.mode === 'load-more';

    const trackLoadedProducts = useCallback(
        (result: CategoryProductsResult) => {
            if (currentAnalyticsSequenceRef.current !== analyticsSequence || result.hits.length === 0) return;
            analyticsSequence.batches.push({ result, tracked: false });
            analyticsSequence.send?.();
        },
        [analyticsSequence]
    );

    // "Load more" / infinite scroll: the loader renders the first page (`initialCount` products) and
    // this hook appends further pages via a non-navigating fetch, resetting whenever the underlying
    // query changes (category / sort / refinements). On back/forward the hook restores the loaded
    // products from the history cache (see `useListingLoaderCache`), so no catch-up request is made.
    const {
        appended,
        loadedCount,
        total: loadMoreTotal,
        hasMore,
        capReached,
        isLoading: isLoadingMore,
        hasError: loadMoreError,
        firstNewIndex,
        loadMore,
    } = useLoadMoreProducts({
        refine,
        inventoryStore,
        sort: searchResultCritical.selectedSortingOption,
        currency,
        initialCount,
        total: searchResultCritical.total,
        batchSize: paginationConfig.batchSize,
        mobileBatchSize: paginationConfig.mobileBatchSize,
        maxProducts: paginationConfig.maxProducts,
        identity: productGridDataKey,
        offset,
        onLoad: trackLoadedProducts,
    });

    // Accessibility: after a "load more" appends a batch, move focus to its first tile so keyboard and
    // screen-reader users land on the new content instead of staying on the (now mid-page) button.
    const firstNewItemRef = useRef<HTMLDivElement>(null);
    const focusTargetKey = firstNewIndex === null ? null : `${appended.length}-${firstNewIndex}`;
    useEffect(() => {
        if (focusTargetKey === null || !firstNewItemRef.current) {
            return;
        }
        const node = firstNewItemRef.current;
        // ProductTile's root isn't natively focusable; make it programmatically focusable, focus it,
        // then drop the tabindex on blur so it doesn't linger in the tab order.
        node.setAttribute('tabindex', '-1');
        node.focus({ preventScroll: true });
        const onBlur = () => node.removeAttribute('tabindex');
        node.addEventListener('blur', onBlur, { once: true });
        return () => node.removeEventListener('blur', onBlur);
    }, [focusTargetKey]);

    // Compare on the meaningful search only. Opening/closing the filters panel writes a client-only
    // `filters` param (see use-filters-panel-state); that toggle must not steal focus up to the
    // heading — the panel manages its own focus. (W-23325653)
    const lastSearchParamsRef = useRef<string>(getSearchWithoutClientOnlyParams(location.search));

    useEffect(() => {
        // After a refinement or sort change settles, only re-home focus if the control the shopper
        // operated was removed by the update. Clearing filters ("Clear all" / a "Clear filter" chip)
        // unmounts the control that had focus, dropping it to <body> and losing the user's place; in
        // that case send focus to the results heading so keyboard and screen-reader users keep a
        // predictable position (W-23325659). When the operated control persists — e.g. a facet button
        // the shopper just toggled, kept mounted via the panel's optimistic state — leave focus on it.
        // Moving focus to the results heading on every refinement stole focus from the facet the
        // shopper was operating, an unexpected change of context (WCAG 3.2.2). (W-23492546)
        const meaningfulSearch = getSearchWithoutClientOnlyParams(location.search);
        if (navigation.state === 'idle' && lastSearchParamsRef.current !== meaningfulSearch) {
            lastSearchParamsRef.current = meaningfulSearch;
            // Wait for the DOM to settle, then re-home focus only if it was dropped to the document.
            requestAnimationFrame(() => {
                const active = document.activeElement;
                const focusLost = !active || active === document.body || active === document.documentElement;
                if (focusLost) {
                    resultsHeadingRef.current?.focus();
                }
            });
        }
    }, [navigation.state, location.search]);

    // When the shopper opens the filters panel, move focus into it so keyboard users land on the
    // refinements instead of tabbing forward from a toggle that sits after the panel in the DOM.
    // Only fire on the closed -> open transition, never on initial render. (W-23325653)
    const refinementsPanelRef = useRef<HTMLDivElement>(null);
    const prevFiltersOpenRef = useRef(filtersOpen);
    useEffect(() => {
        if (filtersOpen && !prevFiltersOpenRef.current) {
            requestAnimationFrame(() => {
                refinementsPanelRef.current?.focus();
            });
        }
        prevFiltersOpenRef.current = filtersOpen;
    }, [filtersOpen]);

    useEffect(() => {
        if (isAnalyticsNavigation) return;
        const controller = new AbortController();
        let running = false;
        let skipped = false;
        const send = async () => {
            if (running || skipped || controller.signal.aborted) return;
            running = true;
            try {
                const searchHitsData = await nonCriticalPromise;
                if (controller.signal.aborted || !analyticsRef.current) return;
                const common = {
                    category,
                    sort:
                        searchResultCritical.selectedSortingOption ||
                        searchResultCritical.sortingOptions?.[0]?.label ||
                        '',
                    refinements: searchResultCritical.selectedRefinements ?? {},
                };
                if (!analyticsSequence.initialTracked) {
                    const tracked = await analyticsRef.current.trackViewCategory(
                        {
                            ...common,
                            searchResults: [...(searchResultCritical.hits ?? []), ...searchHitsData],
                            offset: searchResultCritical.offset,
                            limit,
                            total: searchResultCritical.total,
                        },
                        controller.signal
                    );
                    if (tracked === true) analyticsSequence.initialTracked = true;
                    if (controller.signal.aborted) return;
                    if (tracked !== true) {
                        skipped = true;
                        return;
                    }
                }
                // Retain only this view's displayed batches; recovery waits for each mediator handoff.
                for (const batch of analyticsSequence.batches) {
                    if (controller.signal.aborted) return;
                    if (batch.tracked) continue;
                    const tracked = await analyticsRef.current.trackViewCategory(
                        {
                            ...common,
                            isNavigation: false,
                            searchResults: batch.result.hits,
                            offset: batch.result.offset,
                            limit: batch.result.limit,
                            total: batch.result.total,
                        },
                        controller.signal
                    );
                    if (tracked === true) batch.tracked = true;
                    if (controller.signal.aborted) return;
                    if (tracked !== true) {
                        skipped = true;
                        return;
                    }
                }
            } catch {
                // Best effort only: do not retry delivery failures.
                skipped = true;
            } finally {
                running = false;
            }
        };
        analyticsSequence.send = () => {
            void send();
        };
        analyticsSequence.send();
        return () => {
            controller.abort();
            analyticsSequence.send = undefined;
        };
    }, [
        consentKey,
        analyticsSequence,
        category,
        nonCriticalPromise,
        searchResultCritical,
        limit,
        isAnalyticsNavigation,
    ]);

    const handleProductClick = useCallback(
        (product: ShopperSearch.schemas['ProductSearchHit']) => {
            if (analytics) {
                void analytics.trackClickProductInCategory({
                    category,
                    product,
                });
            }
        },
        [analytics, category]
    );

    return (
        <>
            {!pageSeo && (
                <SeoMeta
                    title={category.name || category.id}
                    description={seoDescription}
                    openGraph={{
                        type: 'website',
                        url: pageUrl,
                    }}
                />
            )}
            {/* SEO pagination hints: let crawlers walk the full result set via `?page=N` even though
                shoppers use the JS "load more" flow. React 19 hoists these <link>s into <head>. */}
            {seoPagination?.prevUrl && <link rel="prev" href={seoPagination.prevUrl} />}
            {seoPagination?.nextUrl && <link rel="next" href={seoPagination.nextUrl} />}
            <div className="pb-16 -mt-8">
                {/* plpTopFullWidth — full-width banner region, flush to the header (mirrors homepage pattern) */}
                <Region
                    page={page}
                    regionId="plpTopFullWidth"
                    critical={true}
                    fallbackElement={<CategoryBannerSkeleton />}
                    fallbackOnEmpty
                    errorElement={<CategoryBanner />}
                />

                <div className="section-container pt-8">
                    <div className="mb-4">
                        <CategoryBreadcrumbs category={category} />
                    </div>

                    <div className="mb-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                        <h1
                            ref={resultsHeadingRef}
                            tabIndex={-1}
                            className="text-3xl font-bold leading-none tracking-[-0.75px] text-card-foreground rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
                            {category?.name || category.id} ({searchResultCritical.total})
                        </h1>
                        <UITarget targetId="sfcc.plp.search.summary" />
                        {searchResultCritical?.sortingOptions && searchResultCritical.sortingOptions.length > 0 && (
                            <div className="flex-shrink-0">
                                <CategorySorting result={searchResultCritical} />
                            </div>
                        )}
                    </div>

                    <div className="flex flex-col lg:flex-row gap-2">
                        {/* Filters toggle button + Quick Filters - mobile only (above panel) */}
                        <div className="lg:hidden mb-4 flex flex-col items-start gap-2" data-slot="filters-wrapper">
                            <FiltersButton
                                onClick={toggleFiltersOpen}
                                isActive={filtersOpen}
                                selectedFiltersCount={selectedFiltersCount}
                            />
                            {!sidebarCategoryFacetEnabled && (
                                <QuickFilters category={category} categoryLabel={categoryLabel} />
                            )}
                        </div>

                        {/* Category Refinements - toggles visibility on left side */}
                        {filtersOpen && (
                            <div
                                ref={refinementsPanelRef}
                                tabIndex={-1}
                                role="region"
                                aria-label={t('categoryRefinements:filtersButtonLabel')}
                                className="w-full lg:w-64 lg:flex-shrink-0 outline-none">
                                <CategoryRefinements
                                    result={searchResultCritical}
                                    refine={refine}
                                    category={category}
                                />
                            </div>
                        )}

                        <div className="flex-grow">
                            {/* Filters toggle button + Quick Filters - desktop only (inside content area) */}
                            <div className="mb-4 hidden lg:flex lg:items-center lg:gap-4" data-slot="filters-wrapper">
                                <FiltersButton
                                    onClick={toggleFiltersOpen}
                                    isActive={filtersOpen}
                                    selectedFiltersCount={selectedFiltersCount}
                                />
                                {!sidebarCategoryFacetEnabled && (
                                    <QuickFilters category={category} categoryLabel={categoryLabel} />
                                )}
                            </div>

                            <ActiveFilters result={searchResultCritical} />

                            {/* plpTopContent */}
                            <Region className="mb-8" page={page} regionId="plpTopContent" />

                            <UITarget targetId="sfcc.plp.agent.categoryHelper" />
                            <UITarget targetId="sfcc.plp.search.results">
                                <DeferredProductGrid
                                    key={productGridDataKey}
                                    critical={searchResultCritical.hits ?? []}
                                    nonCritical={nonCriticalPromise}
                                    appended={isLoadMoreMode ? appended : undefined}
                                    firstNewIndex={isLoadMoreMode ? firstNewIndex : undefined}
                                    firstNewItemRef={isLoadMoreMode ? firstNewItemRef : undefined}
                                    appendPending={isLoadMoreMode ? isLoadingMore : undefined}
                                    nonCriticalCount={nonCriticalCount}
                                    hasRefinementsPanel={filtersOpen}
                                    isLoading={isProductGridLoading}
                                    handleProductClick={handleProductClick}
                                    topCategoryName={
                                        category.parentCategoryTree?.find((p) => p.id !== 'root')?.name ?? category.name
                                    }
                                    errorElement={<ProductGridError />}
                                />
                            </UITarget>

                            {!isProductGridLoading &&
                                (isLoadMoreMode ? (
                                    <div className="mt-10">
                                        <LoadMore
                                            loadedCount={loadedCount}
                                            total={loadMoreTotal}
                                            hasMore={hasMore}
                                            capReached={capReached}
                                            isLoading={isLoadingMore}
                                            hasError={loadMoreError}
                                            onLoadMore={loadMore}
                                        />
                                    </div>
                                ) : (
                                    searchResultCritical.total > 1 && (
                                        <div className="mt-10">
                                            <CategoryPagination
                                                limit={limit}
                                                offset={searchResultCritical.offset}
                                                total={searchResultCritical.total}
                                            />
                                        </div>
                                    )
                                ))}

                            {/* plpBottom */}
                            <Region className="mt-8" page={page} regionId="plpBottom" />
                        </div>
                    </div>
                </div>
            </div>
            <Suspense fallback={null}>
                <CategoryJsonLd categorySchemaPromise={categorySchema} />
            </Suspense>
        </>
    );
}

export const meta: Route.MetaFunction = ({ matches, loaderData, error }) =>
    buildPageSeoMeta(matches, loaderData?.pageSeo, error);

let ScopedPage = CategoryPage;
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
ScopedPage = withCommerceResponse(CategoryPage, <ProductTileSkeleton />);
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
export default ScopedPage;
