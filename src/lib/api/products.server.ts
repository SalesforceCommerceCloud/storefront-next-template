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
import { getProductIdBatches } from './product-batches';
export { SCAPI_GET_PRODUCTS_MAX_IDS } from './product-batches';
import type { LoaderFunctionArgs } from 'react-router';
import type { ShopperProducts } from '@/scapi';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { createApiClients, type ApiClientOptions } from '@/lib/api-clients.server';
import { getLogger } from '@/lib/logger.server';
import { applyLocalInventory, getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { isDegradedCatalogRead, safeProductQuery, projectDegradedProduct } from '@/lib/api/degraded-catalog.server';
import { NormalizedApiError } from '@/lib/api/normalized-api-error';

type GetProductsQuery = ShopperProducts.operations['getProducts']['parameters']['query'];
type GetProductQuery = ShopperProducts.operations['getProduct']['parameters']['query'];
export type ProductExpand = NonNullable<GetProductsQuery['expand']>[number];

export type FetchProductsByIdsOptions = Partial<Omit<GetProductsQuery, 'ids' | 'siteId'>>;
export type ProductReadOptions = ApiClientOptions & {
    /** Cancel native product and selected-store inventory reads together. */
    signal?: AbortSignal;
    /** Native line/shipment inventory reads must not be projected onto the browsing store. */
    inventorySource?: 'selected-store' | 'native';
};
export type FetchProductByIdOptions = Partial<Omit<GetProductQuery, 'siteId'>>;

/**
 * Expansions SCAPI applies when `expand` is omitted. Use this helper when adding an expansion to a
 * request that previously relied on those defaults so the existing response shape is preserved.
 */
const DEFAULT_PRODUCT_EXPANSIONS: ProductExpand[] = [
    'availability',
    'bundled_products',
    'links',
    'promotions',
    'options',
    'images',
    'prices',
    'variations',
    'set_products',
    'recommendations',
    'shipping_methods',
    'primary_category',
];

export function getDefaultProductExpansions(...additionalExpansions: ProductExpand[]): ProductExpand[] {
    return [...new Set([...DEFAULT_PRODUCT_EXPANSIONS, ...additionalExpansions])];
}

/**
 * Fetch multiple products by IDs.
 *
 * Wraps SCAPI's `shopperProducts.getProducts` with operation-context logging and
 * normalizes any thrown error into `NormalizedApiError` for consistent downstream handling.
 *
 * IDs are chunked into batches of at most {@link SCAPI_GET_PRODUCTS_MAX_IDS} (SCAPI's hard limit)
 * and fetched in parallel, then merged — so callers can pass an unbounded list (e.g. every line in
 * a large cart) without tripping the endpoint's `ids` value constraint.
 *
 * @param context - Router context
 * @param ids - Array of product IDs (will be deduplicated and trimmed)
 * @param options - Additional query parameters
 * @param clientOptions - Optional request read-cache and native/selected-store inventory projection policy.
 * @throws {NormalizedApiError} When the API request fails (including 404s, auth failures, network errors)
 */
export async function fetchProductsByIds(
    context: LoaderFunctionArgs['context'],
    ids: string[],
    options: FetchProductsByIdsOptions = {},
    clientOptions: ProductReadOptions = {}
): Promise<ShopperProducts.schemas['Product'][]> {
    const normalizedIds = Array.from(
        new Set(ids.filter((id) => typeof id === 'string' && id.trim().length > 0).map((id) => id.trim()))
    );

    if (!normalizedIds.length) {
        return [];
    }

    clientOptions.signal?.throwIfAborted();
    const degraded = isDegradedCatalogRead(context);
    const local = degraded || clientOptions.inventorySource === 'native' ? null : getLocalInventoryContext(context);
    if (local)
        options = {
            ...options,
            inventoryIds: [local.inventoryId],
            expand: [...new Set([...(options.expand ?? getDefaultProductExpansions()), 'availability' as const])],
        };
    if (degraded) options = safeProductQuery(options) as FetchProductsByIdsOptions;
    const logger = getLogger(context);
    const clients = createApiClients(context, clientOptions);

    // Split into SCAPI-sized batches. A single chunk (the common case) issues exactly one request,
    // preserving prior behavior; larger lists fan out and merge.
    try {
        const responses = await Promise.all(
            getProductIdBatches(normalizedIds).map((chunk) =>
                clients.shopperProducts.getProducts({
                    signal: clientOptions.signal,
                    params: {
                        query: {
                            ids: chunk,
                            ...options,
                            currency: options.currency ?? context.get(siteContext)?.currency,
                        },
                    },
                })
            )
        );

        // SCAPI returns results in arbitrary order within each batch; restore the
        // caller's input order so callers that sort by ID position get correct results.
        const productMap = new Map(responses.flatMap(({ data }) => data?.data ?? []).map((p) => [p.id, p]));
        const products = normalizedIds.flatMap((id) => {
            const product = productMap.get(id);
            return product ? [product] : local ? [{ id, name: id }] : [];
        });
        if (degraded) return products.map(projectDegradedProduct);
        return local ? applyLocalInventory(context, products, clientOptions) : products;
    } catch (error) {
        clientOptions.signal?.throwIfAborted();
        logger.error('shopperProducts.getProducts failed', { ids: normalizedIds });
        throw new NormalizedApiError(error);
    }
}

/**
 * Fetch a single product by ID.
 *
 * Wraps SCAPI's `shopperProducts.getProduct` with operation-context logging and
 * normalizes any thrown error into `NormalizedApiError` for consistent downstream handling.
 *
 * Different contexts require different error handling:
 * - Page Designer ProductTile: Catch 404 → return null → show placeholder
 * - Product Detail Page: Let 404 propagate → loader re-throws as Response(404) → 404 page with proper HTTP status
 *
 * @param context - Router context
 * @param id - Product ID (will be trimmed)
 * @param options - Additional query parameters
 * @returns Product data or null if ID is empty/whitespace
 * @throws {NormalizedApiError} When the API request fails (including 404s, auth failures, network errors)
 */
export async function fetchProductById(
    context: LoaderFunctionArgs['context'],
    id: string,
    options: FetchProductByIdOptions = {}
): Promise<ShopperProducts.schemas['Product'] | null> {
    if (!id || id.trim().length === 0) {
        return null;
    }

    const degraded = isDegradedCatalogRead(context);
    const local = degraded ? null : getLocalInventoryContext(context);
    if (local)
        options = {
            ...options,
            inventoryIds: [local.inventoryId],
            expand: [...new Set([...(options.expand ?? getDefaultProductExpansions()), 'availability' as const])],
        };
    if (degraded) options = safeProductQuery(options) as FetchProductByIdOptions;
    const logger = getLogger(context);
    const clients = createApiClients(context);
    const trimmedId = id.trim();

    try {
        const { data } = await clients.shopperProducts.getProduct({
            params: {
                path: { id: trimmedId },
                query: { ...options, currency: options.currency ?? context.get(siteContext)?.currency },
            },
        });
        if (degraded) return data ? projectDegradedProduct(data) : null;
        return data ? (await applyLocalInventory(context, [data]))[0] : null;
    } catch (error) {
        logger.error('shopperProducts.getProduct failed', { productId: trimmedId });
        throw new NormalizedApiError(error);
    }
}
