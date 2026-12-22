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
import { createLogger } from '@/lib/logger';
import { getProductIdBatches } from '@/lib/api/product-batches';
import { encodeResource, RESOURCE_API_ROUTE } from '@/lib/scapi/resource-encoding';
import { getBasePath } from '@/lib/utils';
import type { ShopperProducts } from '@/scapi';

const logger = createLogger();

type Product = ShopperProducts.schemas['Product'];

/** Keep decoration separate from cart requests so the catalog cannot delay an edit or its response. */
export function createCartProductCache(query: string, currency: string, signal: AbortSignal, onLoaded: () => void) {
    let currentKey: string | undefined;
    let products = new Map<string, Product>();
    let expires = 0;
    let generation = 0;
    return (productIds: string[]) => {
        const ids = [...new Set(productIds)].sort();
        const key = JSON.stringify(ids);
        if (key === currentKey && Date.now() < expires) return products;
        const requestGeneration = ++generation;
        currentKey = key;
        expires = Date.now() + 5 * 60_000;
        products = new Map();
        if (ids.length) {
            void Promise.all(
                getProductIdBatches(ids).map(async (batch) => {
                    const resource = encodeResource('shopperProducts', 'getProducts', {
                        params: { query: { ids: batch, currency, expand: ['images', 'variations'] } },
                    });
                    const response = await fetch(`${getBasePath()}${RESOURCE_API_ROUTE}/${resource}${query}`, {
                        signal,
                    });
                    if (!response.ok) throw new Error(`Product details request returned HTTP ${response.status}`);
                    const result = (await response.json()) as { success: boolean; data?: { data?: Product[] } };
                    if (!result.success) throw new Error('Product details unavailable');
                    return result.data?.data ?? [];
                })
            )
                .then((batches) => {
                    if (signal.aborted || requestGeneration !== generation) return;
                    products = new Map(batches.flat().map((product) => [product.id, product]));
                    if (products.size) onLoaded();
                })
                .catch((error: unknown) => {
                    if (!signal.aborted) logger.warn('Shopper Agent cart product lookup failed', { error });
                    if (requestGeneration === generation) expires = 0;
                });
        }
        return products;
    };
}
