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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import type { RouterContextProvider } from 'react-router';
import { assessStoreCartItems, StoreCartError, type StoreCartAssessment } from '@/lib/cart/store-cart/assessment';
import { fetchInventoryRecords } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { fetchProductsByIds } from '@/lib/api/products.server';
import { fetchProductRecommendations } from '@/lib/product/recommendations.server';
import { EINSTEIN_RECOMMENDERS } from '@/lib/product/einstein-recommenders';
import { fitsReplacementQuantity } from '@/lib/cart/substitute-quantity';
import {
    assessCurrentStoreCart,
    readCurrentStoreCartSnapshot,
} from '@/extensions/store-locator/lib/store-cart-review/service.server';

export type StoreCartSuggestion = { productId: string; name: string; unitPrice: number; currency: string };
export type StoreCartSuggestions = {
    assessmentId: string;
    itemId: string;
    basketId: string;
    contextRevision: string;
    source: 'einstein' | 'category';
    products: StoreCartSuggestion[];
};

/** Merchant policy: six concrete, non-configurable SKUs that can replace the full requested quantity.
 * Recommenders only propose IDs. Native product identity, quantity constraints and explicit current-store
 * stock are authoritative. Existing duplicate-SKU cart demand is included. No prices are calculated here.
 * Confirmed replacement actions must revalidate the chosen SKU/options/quantity and native calculation.
 */
export async function suggestStoreCartReplacements(
    context: Readonly<RouterContextProvider>,
    request: Request,
    assessment: StoreCartAssessment,
    itemId: string
): Promise<StoreCartSuggestions> {
    const line = assessment.lines.find((item) => item.itemId === itemId);
    if (!line || !['unavailable', 'insufficient-quantity'].includes(line.status))
        throw new StoreCartError('STORE_CART_STALE', 409);
    const snapshot = await readCurrentStoreCartSnapshot(context);
    if (
        snapshot.basket.basketId !== assessment.basketId ||
        snapshot.selection.contextRevision !== assessment.selection.contextRevision
    )
        throw new StoreCartError('STORE_CART_STALE', 409);
    const clients = createApiClients(context, { readCache: 'bypass' });
    const currency = snapshot.basket.currency;
    if (!currency) throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    const { data: source } = await clients.shopperProducts.getProduct({
        params: { path: { id: line.productId }, query: { currency } },
    });
    const recommendations = await fetchProductRecommendations(
        { context, request },
        { name: EINSTEIN_RECOMMENDERS.PDP_MIGHT_ALSO_LIKE, products: [source], currency }
    );
    let origin: StoreCartSuggestions['source'] = 'einstein';
    const others = (snapshot.basket.productItems ?? []).filter((item) => item.itemId !== itemId);
    const resolve = async (proposed: string[]): Promise<StoreCartSuggestion[]> => {
        const ids = [...new Set(proposed)].filter((id) => id !== line.productId).slice(0, 24);
        const candidates = ids.length
            ? await fetchProductsByIds(
                  context,
                  ids,
                  { currency, inventoryIds: [assessment.selection.inventoryId] },
                  { readCache: 'bypass' }
              )
            : [];
        const stock = await fetchInventoryRecords(
            clients.shopperAvailability,
            candidates.map((item) => item.id),
            assessment.selection.inventoryId
        );
        const products: StoreCartSuggestion[] = [];
        for (const candidate of candidates) {
            if (
                !(candidate.type?.item || candidate.type?.variant) ||
                candidate.options?.length ||
                candidate.type?.bundle ||
                candidate.type?.set ||
                candidate.price === undefined ||
                !Number.isFinite(candidate.price) ||
                candidate.price < 0 ||
                candidate.currency !== currency ||
                !fitsReplacementQuantity(line.quantity, candidate)
            )
                continue;
            const result = assessStoreCartItems(
                [
                    ...others,
                    {
                        itemId,
                        productId: candidate.id,
                        quantity: line.quantity,
                        inventoryId: assessment.selection.inventoryId,
                    },
                ],
                assessment.selection.inventoryId,
                stock
            );
            const candidateLine = result.lines.find((item) => item.itemId === itemId);
            if (candidateLine?.status === 'unverified') throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
            if (candidateLine?.status !== 'available') continue;
            products.push({
                productId: candidate.id,
                name: candidate.name || candidate.id,
                unitPrice: candidate.price,
                currency,
            });
            if (products.length === 6) break;
        }
        return products;
    };
    let products = await resolve(
        (recommendations.recs ?? []).flatMap((item) => (item.productId ? [item.productId] : []))
    );
    if (!products.length && source.primaryCategoryId) {
        origin = 'category';
        const { data: search } = await clients.shopperSearch.productSearch({
            params: { query: { refine: [`cgid=${source.primaryCategoryId}`], limit: 24, currency } },
        });
        products = await resolve((search.hits ?? []).flatMap((item) => (item.productId ? [item.productId] : [])));
    }
    const current = await assessCurrentStoreCart(context, request.signal);
    if (
        current.assessmentId !== assessment.assessmentId ||
        current.lines.find((item) => item.itemId === itemId)?.status !== line.status
    )
        throw new StoreCartError('STORE_CART_STALE', 409);
    return {
        assessmentId: assessment.assessmentId,
        itemId,
        basketId: assessment.basketId,
        contextRevision: assessment.selection.contextRevision,
        source: origin,
        products,
    };
}
