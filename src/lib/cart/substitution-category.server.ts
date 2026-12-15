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
import type { ShopperProducts } from '@/scapi';
import type { createApiClients } from '@/lib/api-clients.server';
type Product = ShopperProducts.schemas['Product'];
/** Merchant policy: use a product's native primary category, falling back to its native master.
 * A candidate may belong to that category or a descendant. Secondary merchandising assignments
 * alone do not authorize a replacement. Discovery and confirmation use the same policy.
 */
export async function readSubstitutionCategoryProduct(
    product: Product,
    clients: ReturnType<typeof createApiClients>,
    currency: string,
    signal?: AbortSignal
): Promise<Product> {
    if (product.primaryCategoryId || product.primaryCategory?.id || !product.master?.masterId) return product;
    const { data: master } = await clients.shopperProducts.getProduct({
        params: { path: { id: product.master.masterId }, query: { currency, expand: ['primary_category'] } },
        signal,
    });
    return master;
}
export const substitutionCategoryId = (product: Product) => product.primaryCategoryId ?? product.primaryCategory?.id;
export function isSubstitutionCategory(product: Product, categoryId: string): boolean {
    return (
        substitutionCategoryId(product) === categoryId ||
        !!product.primaryCategory?.parentCategoryTree?.some((entry) => entry.id === categoryId)
    );
}
