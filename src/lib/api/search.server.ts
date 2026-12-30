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
import type { LoaderFunctionArgs } from 'react-router';
import type { ShopperSearch } from '@/scapi';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { createApiClients } from '@/lib/api-clients.server';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getLogger } from '@/lib/logger.server';
import { isDegradedCatalogRead, projectDegradedSearchResult, safeSearchQuery } from '@/lib/api/degraded-catalog.server';
import { NormalizedApiError } from '@/lib/api/normalized-api-error';
import { recordReturnedHitCount } from '@/lib/api/search-returned-count.server';
import { scopeLocalInventorySearch, applyLocalSearchInventory } from '@/lib/product/local-inventory-search.server';
import { getSeoSlugExpansion } from '@/lib/seo/scapi-slugs';

type QueryParameters = Partial<ShopperSearch.operations['productSearch']['parameters']['query']>;

const DEFAULT_IMAGES = { tile: 'medium', swatch: 'swatch' } as const;

export const fetchSearchProducts = async (
    context: LoaderFunctionArgs['context'],
    parameters: QueryParameters,
    options?: { includeSearchHidden?: boolean }
): Promise<ShopperSearch.schemas['ProductSearchResult']> => {
    const logger = getLogger(context);
    /**
     * Please be very careful when modifying this array. The different expansion values have different, sometimes
     * significant, effects on the caching behavior of the resulting responses. The optional availability expansion
     * has the greatest impact here. If used, it enforces a TTL of only 60 seconds for the entire response, which
     * is why its use should be carefully considered due to its comprehensive effects on performance, scalability,
     * and cost-to-serve. In our out-of-the-box setting, we therefore only search for orderable products (see
     * `orderable_only` below), which means that consuming components can implicitly assume that the products found
     * are orderable.
     * @see {@link https://developer.salesforce.com/docs/commerce/commerce-api/references/shopper-search?meta=productSearch}
     * @see {@link https://developer.salesforce.com/docs/commerce/commerce-api/guide/server-side-web-tier-caching.html#default-cache-expiration-and-personalization-settings}
     * @see {@link https://developer.salesforce.com/docs/commerce/commerce-api/guide/server-side-web-tier-caching.html#expand-parameter-impact-on-cache-hit-rates}
     */
    const appConfig = getConfig(context);
    const images = appConfig?.search?.products?.images ?? DEFAULT_IMAGES;
    // Derive the SCAPI `imgTypes` query param from the role-named declarations: each role
    // contributes its viewType, and the union is sent as the filter. This ties the search
    // filter to the same declarations consumers will read from in the future, eliminating
    // drift. SCAPI ignores `imgTypes` unless `expand` includes `images` and `allImages=true`.
    const viewTypes = Object.values(images).filter(Boolean);
    const imgTypes = viewTypes.length ? [...new Set(viewTypes)].join(',') : undefined;
    // Opt-in payload expansions. No out-of-the-box listing consumer reads per-price-book
    // `tieredPrices`/`priceRanges` or `pageMetaTags` on search hits (tile prices come from
    // `price`/`priceMax`/`variants[].price`/`productPromotions`), so both are off by default to keep
    // the SCAPI response and the serialized loader data small. See README-CONFIG-OPTIONS.md.
    const { perPricebook = false, pageMetaTags = false } = appConfig?.search?.products ?? {};

    const params: QueryParameters = {
        q: '',
        sort: 'best-matches' as const,
        limit: 24,
        offset: 0,
        expand: [
            'promotions', // <-- TTL = 900s
            'variations', // <-- TTL = 900s
            'prices', // <-- TTL = 900s
            'images', // <-- TTL = 900s
            ...(pageMetaTags ? ['page_meta_tags' as const] : []),
            'custom_properties',
            ...getSeoSlugExpansion(appConfig.url?.seoRoutes),
        ],
        allImages: true,
        allVariationProperties: true,
        ...(perPricebook && { perPricebook: true }),
        ...(imgTypes && { imgTypes }),
        ...(parameters || {}),
        currency: parameters?.currency ?? context.get(siteContext)?.currency,
    };

    /**
     * Build refinements for product search. As indicated above, in our out-of-the-box setting we only search for
     * currently orderable products.
     */
    const localInventoryEnabled = appConfig?.features?.localInventory?.enabled;
    const degraded = isDegradedCatalogRead(context);
    const scopedParams = degraded ? safeSearchQuery(params) : scopeLocalInventorySearch(context, params);
    const refineSet = new Set<string>(scopedParams.refine || []);
    if (!degraded && !localInventoryEnabled && appConfig?.search.products.refine?.orderableOnly === true) {
        // Make sure we don't accidentally overwrite any existing orderable_only refinements to avoid conflicts
        const orderableOnly = [...refineSet].find((r: string) => r.startsWith('orderable_only='));
        if (!orderableOnly) {
            refineSet.add('orderable_only=true');
        }
    }

    const clients = createApiClients(context);
    try {
        const { data } = await clients.shopperSearch.productSearch({
            params: {
                query: {
                    ...(scopedParams as ShopperSearch.operations['productSearch']['parameters']['query']),
                    ...(refineSet.size > 0 && { refine: [...refineSet] }),
                },
            },
        });

        // Post-filter to exclude products flagged as c_hideFromSearchResults unless explicitly
        // requested. Similar to orderable_only above, this lets vertical-specific routes fetch
        // hidden products when needed (e.g. swatches in a dedicated category) while keeping them
        // out of general keyword search and typeahead. With `expand=custom_properties`, SCAPI
        // returns the custom attribute nested under the hit's `representedProduct` (not top-level),
        // so read it there (with a top-level fallback for robustness).
        //
        // Fail-open by design: only an explicit `true` hides a product, so a hit is kept whenever
        // the flag is absent/undefined. Hiding is therefore a positive assertion made on the
        // datasets side (the swatch products must set c_hideFromSearchResults=true); if that flag is
        // ever missing, a swatch leaks INTO search rather than a real product wrongly vanishing from
        // it. We accept that direction: a missing flag over-showing is a visible, self-correcting
        // data bug, whereas fail-closed would silently drop products that merely lack the attribute.
        // Positions this window consumed, before the filter below can drop any. Callers paging through the results
        // read it with getReturnedHitCount.
        const returnedHitCount = data.hits?.length ?? 0;
        if (!options?.includeSearchHidden && data.hits) {
            data.hits = data.hits.filter((hit) => {
                const h = hit as {
                    c_hideFromSearchResults?: boolean;
                    representedProduct?: { c_hideFromSearchResults?: boolean };
                    representedProducts?: { c_hideFromSearchResults?: boolean }[];
                };
                const hideFlag =
                    h.representedProduct?.c_hideFromSearchResults ??
                    h.representedProducts?.[0]?.c_hideFromSearchResults ??
                    h.c_hideFromSearchResults;
                return hideFlag !== true;
            });
        }

        // Orderability, prices and facet counts depend on the unverified store; none of them may leak through.
        if (degraded) return recordReturnedHitCount(projectDegradedSearchResult(data), returnedHitCount);
        return applyLocalSearchInventory(context, data, refineSet.has('orderable_only=true')).then((result) =>
            recordReturnedHitCount(result, returnedHitCount)
        );
    } catch (error) {
        logger.error('shopperSearch.productSearch failed', {
            q: params.q,
            ...(refineSet.size > 0 && { refine: [...refineSet] }),
        });
        throw new NormalizedApiError(error);
    }
};
