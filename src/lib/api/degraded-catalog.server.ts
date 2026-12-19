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
import type { RouterContextProvider } from 'react-router';
import { isContextDegraded } from '@/lib/auth/context-readiness.server';

/**
 * Query and response shaping for catalog reads made while native Shopper Context reconciliation is unavailable.
 *
 * Expansions are a subset of the reviewed non-personalized contract in `non-personalized-response-policy.server.ts`
 * with the store-dependent ones (availability, shipping methods, recommendations) removed. Prices and promotions are
 * not in the reviewed set at all. The fail-closed guard in `api-clients.server.ts` rejects anything else.
 */
const SAFE_PRODUCT_EXPANSIONS = [
    'bundled_products',
    'images',
    'links',
    'options',
    'page_meta_tags',
    'set_products',
    'variations',
];
const SAFE_SEARCH_EXPANSIONS = ['images', 'page_meta_tags', 'represented_products', 'slug', 'variations'];
/** Search needs `custom_properties` only to apply the hide-from-search check; it is projected away afterwards. */
const SEARCH_VISIBILITY_EXPANSION = 'custom_properties';

const PRICE_SORT = /price/i;
const CONTEXT_REFINEMENT_ID = /^(price|promotion|c_.*price.*)$/i;
/** `pmid`/`pmpt` are SCAPI's promotion refinements; they scope results by promotion eligibility. */
const CONTEXT_REFINE_PARAM = /^(price|promotion|pmid|pmpt|orderable_only)=/i;

/** Product fields whose values depend on the shopper's store, price books, promotions or inventory. */
const CONTEXT_DEPENDENT_FIELDS = [
    'price',
    'priceMax',
    'prices',
    'priceRanges',
    'pricePerUnit',
    'pricePerUnitMax',
    'currency',
    'tieredPrices',
    'productPromotions',
    'promotions',
    'inventory',
    'inventories',
    'orderable',
    'shippingMethods',
    'recommendations',
    'minOrderQuantity',
    'stepQuantity',
    // Merchant attributes as an id/value list: the same `c_*` policy applies, and badges read them from here too.
    'customProperties',
    'custom_properties',
] as const;

export function isDegradedCatalogRead(context: Readonly<RouterContextProvider>): boolean {
    return isContextDegraded(context);
}

/** Expansions the reviewed contract accepts but whose data depends on the shopper's store. */
const CONTEXT_DEPENDENT_EXPANSIONS = new Set([
    'availability',
    'shipping_methods',
    'recommendations',
    'prices',
    'custom_product_properties',
]);

/**
 * True when a final request URL asks for a store-dependent expansion. The fail-closed guard uses this as a backstop
 * for callers that skip `safeProductQuery` / `safeSearchQuery`; `expand` may be comma-separated or repeated.
 */
export function hasContextDependentExpansion(url: string): boolean {
    return new URL(url).searchParams
        .getAll('expand')
        .some((value) => value.split(',').some((part) => CONTEXT_DEPENDENT_EXPANSIONS.has(part.trim())));
}

/** Restricts product expansions to the safe set. Unknown or dependent expansions are dropped, not rewritten. */
export function safeProductExpand(expand: readonly string[] | undefined): string[] {
    const requested = expand ?? SAFE_PRODUCT_EXPANSIONS;
    return [...new Set(requested.filter((value) => SAFE_PRODUCT_EXPANSIONS.includes(value)))];
}

/** Removes price-books, inventory and promotion inputs from a product query. */
export function safeProductQuery<
    T extends { expand?: readonly string[]; inventoryIds?: unknown; perPricebook?: unknown },
>(query: T): Omit<T, 'inventoryIds' | 'perPricebook'> & { expand: string[] } {
    const rest: Record<string, unknown> = { ...query };
    delete rest.inventoryIds;
    delete rest.perPricebook;
    return { ...rest, expand: safeProductExpand(query.expand) } as Omit<T, 'inventoryIds' | 'perPricebook'> & {
        expand: string[];
    };
}

type SearchQuery = { expand?: readonly string[]; refine?: readonly string[]; sort?: string; perPricebook?: unknown };

/** Removes price/promotion/orderable inputs from a product-search query; counts and sorting must not depend on them. */
export function safeSearchQuery<T extends SearchQuery>(
    query: T
): Omit<T, 'perPricebook' | 'expand'> & { expand: string[] } {
    const rest: Record<string, unknown> = { ...query };
    delete rest.perPricebook;
    const expand = (query.expand ?? SAFE_SEARCH_EXPANSIONS).filter(
        (value) => SAFE_SEARCH_EXPANSIONS.includes(value) || value === SEARCH_VISIBILITY_EXPANSION
    );
    const refine = query.refine?.filter((value) => !CONTEXT_REFINE_PARAM.test(value));
    // Remove the key rather than set it to `undefined`: a client that serializes undefined would still send `sort`.
    if (query.sort && PRICE_SORT.test(query.sort)) delete rest.sort;
    return {
        ...rest,
        expand: [...new Set(expand)],
        ...(refine ? { refine } : {}),
    } as Omit<T, 'perPricebook' | 'expand'> & { expand: string[] };
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Drops context-dependent fields and every custom attribute (`c_*`), which merchants may tie to price or stock. */
export function stripContextDependentFields<T>(value: T): T {
    if (Array.isArray(value)) return value.map(stripContextDependentFields) as T;
    if (!value || typeof value !== 'object') return value;
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        // Response keys are external input: never let `__proto__` and friends reach a plain object.
        if (UNSAFE_KEYS.has(key)) continue;
        if ((CONTEXT_DEPENDENT_FIELDS as readonly string[]).includes(key) || key.startsWith('c_')) continue;
        result[key] = stripContextDependentFields(entry);
    }
    return result as T;
}

/** A product as projected while degraded: the context-dependent fields are absent from the type, not just the data. */
export type DegradedProduct<T> = {
    [K in keyof T as K extends (typeof CONTEXT_DEPENDENT_FIELDS)[number] ? never : K]: T[K];
} & { contextDegraded: true };

/**
 * Adds the marker only. Children are already stripped because `projectDegradedProduct` strips the whole parent tree
 * first; call it on the top-level product, never on a child or a pre-stripped copy in isolation.
 */
function markNested(entry: unknown): unknown {
    return entry && typeof entry === 'object' && !Array.isArray(entry)
        ? { ...(entry as object), contextDegraded: true }
        : entry;
}

/**
 * Strips a product and marks it as degraded. The marker travels with the data, so components stay correct on a
 * client navigation where the root loader (and its readiness) was not refetched. Set and bundle children carry it too.
 */
export function projectDegradedProduct<T extends object>(product: T): DegradedProduct<T> {
    const stripped = stripContextDependentFields(product) as Record<string, unknown>;
    if (Array.isArray(stripped.setProducts)) stripped.setProducts = stripped.setProducts.map(markNested);
    if (Array.isArray(stripped.bundledProducts)) {
        stripped.bundledProducts = stripped.bundledProducts.map((item) => {
            const bundled = item as { product?: unknown };
            return bundled && typeof bundled === 'object' && bundled.product
                ? { ...bundled, product: markNested(bundled.product) }
                : item;
        });
    }
    return { ...stripped, contextDegraded: true } as DegradedProduct<T>;
}

type SearchResultLike = {
    hits?: unknown[];
    refinements?: { attributeId?: string }[];
    sortingOptions?: { id?: string }[];
    selectedSortingOption?: string;
};

/** Search result projection: hits stripped, price/promotion facets and price sorts removed. */
export function projectDegradedSearchResult<T extends SearchResultLike>(result: T): T {
    return {
        ...result,
        ...(Array.isArray(result.hits) ? { hits: stripContextDependentFields(result.hits) } : {}),
        ...(Array.isArray(result.refinements)
            ? { refinements: result.refinements.filter((r) => !CONTEXT_REFINEMENT_ID.test(r?.attributeId ?? '')) }
            : {}),
        ...(Array.isArray(result.sortingOptions)
            ? { sortingOptions: result.sortingOptions.filter((option) => !PRICE_SORT.test(option?.id ?? '')) }
            : {}),
    };
}

/** A list entry that is not an object cannot carry product data, so it is dropped to a bare marker. */
function projectListedProduct(entry: unknown): unknown {
    return entry && typeof entry === 'object' ? projectDegradedProduct(entry) : { contextDegraded: true };
}

/**
 * Projects a generic SCAPI resource response (`/resource/api/client/*`) while degraded, so an in-page fetcher gets the
 * same field-level contract as the page loaders. Only operations that return product data are projected; category
 * and other classified reads carry no price, promotion or stock data.
 */
export function projectDegradedResourceData<T>(client: string, method: string, data: T): T {
    if (!data || typeof data !== 'object') return data;
    if (client === 'shopperProducts' && method === 'getProduct') return projectDegradedProduct(data as object) as T;
    if (client === 'shopperProducts' && method === 'getProducts') {
        const list = data as { data?: unknown };
        // An unexpected body must not throw here; a non-array `data` is dropped rather than passed through unprojected.
        return {
            ...list,
            ...('data' in list ? { data: Array.isArray(list.data) ? list.data.map(projectListedProduct) : [] } : {}),
        } as T;
    }
    if (client === 'shopperSearch' && method === 'productSearch')
        return projectDegradedSearchResult(data as SearchResultLike) as T;
    return data;
}
