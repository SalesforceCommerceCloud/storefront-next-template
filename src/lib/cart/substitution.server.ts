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
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { resolveConfirmedStoreChangePolicy } from '@/lib/shopper-context/store-change-policy';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { fetchInventoryRecords, type ShopperBasketsV2 } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { CartSubstituteError } from '@/lib/cart/substitutes.server';
import { fetchProductsByIds } from '@/lib/api/products.server';
import { getAuth } from '@/middlewares/auth.server';
import { getSessionCustomerId } from '@/lib/auth/session-customer-id.server';
import { getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { fitsReplacementQuantity } from '@/lib/cart/substitute-quantity';
import {
    CartSubstitutionError,
    hasSubstitutionStock,
    canPatchCartReplacement,
    isPhysicalSubstitutionInventory,
    needsCartSubstitution,
    substitutionDemand,
} from '@/lib/cart/substitution-policy';
import { canResolveRetainedCartLine } from '@/lib/cart/retained-substitution.server';
import { getBasket, basketMetadataContext } from '@/middlewares/basket.server';
import {
    readSubstitutionCategoryProduct,
    substitutionCategoryId,
    isSubstitutionCategory,
} from '@/lib/cart/substitution-category.server';

export type CartSubstitutionIntent = {
    itemId: string;
    productId: string;
    sourceProductId: string;
    basketLastModified: string;
    storeId: string;
};
export { CartSubstitutionError };
function reject(code = 'CART_SUBSTITUTION_STALE', status = 409): never {
    throw new CartSubstitutionError(code, status);
}
/**
 * Replace one ordinary line with native basket operations. Commerce owns recalculation. Never add/remove,
 * retry, compensate, change shopper context or publish a completed store switch. Read checks reject
 * observed changes; they are not conditional native writes or protection against external writers.
 * Once dispatched, an interrupted/malformed response has an unknown outcome and must be reread.
 */
export async function applyCartSubstitution(
    context: Readonly<RouterContextProvider>,
    intent: CartSubstitutionIntent,
    signal?: AbortSignal
): Promise<ShopperBasketsV2.schemas['Basket']> {
    if (getConfig(context).pages.cart.enableSubstitutions !== true) reject('CART_SUBSTITUTIONS_DISABLED', 404);
    const clients = createApiClients(context, { readCache: 'bypass' });
    const scope = () => {
        const auth = getAuth(context);
        return JSON.stringify([
            auth.usid,
            getSessionCustomerId(context, clients),
            auth.authMode,
            auth.userType,
            context.get(siteContext),
            getLocalInventoryContext(context),
        ]);
    };
    const originalScope = scope();
    signal?.throwIfAborted();
    const resource = await getBasket(context, { ensureBasket: false });
    const basketId =
        resource.current?.basketId ?? resource.snapshot?.basketId ?? context.get(basketMetadataContext)?.lookupBasketId;
    if (!basketId) reject();
    const { data: basket } = await clients.shopperBasketsV2.getBasket({ params: { path: { basketId } }, signal });
    const source = basket.productItems?.find((item) => item.itemId === intent.itemId);
    if (
        basket.temporaryBasket ||
        !getSessionCustomerId(context, clients) ||
        basket.customerInfo?.customerId !== getSessionCustomerId(context, clients) ||
        basket.lastModified !== intent.basketLastModified ||
        !basket.currency ||
        !source?.productId ||
        source.productId !== intent.sourceProductId ||
        !source.quantity ||
        !Number.isFinite(source.quantity) ||
        source.quantity <= 0 ||
        intent.productId === source.productId
    )
        reject();
    const quantity = source.quantity;
    const currency = basket.currency;
    // Options cannot be copied to an unrelated product. Do not silently discard paid configuration.
    if (!source || source.bonusProductLineItem || source.bundledProductItems?.length || source.optionItems?.length)
        reject('CART_SUBSTITUTION_UNSUPPORTED', 422);
    const selected = getLocalInventoryContext(context);
    const local = selected && resolveConfirmedStoreChangePolicy(getConfig(context), basket.currency) ? selected : null;
    if ((local?.storeId ?? '') !== intent.storeId) reject();
    const retained =
        !!local &&
        source.inventoryId !== local.inventoryId &&
        (await canResolveRetainedCartLine(context, basket, source, signal));
    if (local && source.inventoryId !== local.inventoryId && !retained) reject('CART_SUBSTITUTION_UNSUPPORTED', 422);
    const [candidate] = await fetchProductsByIds(
        context,
        [intent.productId],
        {
            currency,
            ...(source.inventoryId && !local ? { inventoryIds: [source.inventoryId] } : {}),
        },
        { readCache: 'bypass', signal, ...(!local ? { inventorySource: 'native' } : {}) }
    );
    if (
        !candidate ||
        candidate.id !== intent.productId ||
        !(candidate.type?.item || candidate.type?.variant) ||
        candidate.options?.length ||
        candidate.type?.bundle ||
        candidate.type?.set ||
        candidate.c_hideFromSearchResults === true ||
        candidate.currency !== basket.currency ||
        !Number.isFinite(candidate.price) ||
        (candidate.price ?? -1) < 0 ||
        !fitsReplacementQuantity(quantity, candidate)
    )
        reject('CART_SUBSTITUTION_UNAVAILABLE', 422);
    const demand = substitutionDemand(basket, source, intent.productId, candidate.inventory?.id, !!local);
    const inventoryId = local?.inventoryId ?? source.inventoryId;
    // Product decoration may have used a request-local stock cache. The final stock check must
    // use these bypass clients directly, including a native pickup inventory with no preference.
    const [records, { data: freshSource }] = await Promise.all([
        inventoryId
            ? fetchInventoryRecords(clients.shopperAvailability, [source.productId, intent.productId], inventoryId, {
                  signal,
              })
            : undefined,
        clients.shopperProducts.getProduct({
            params: {
                path: { id: source.productId },
                query: { currency, expand: ['primary_category', 'availability', 'options', 'variations'] },
            },
            signal,
        }),
    ]);
    const physical = isPhysicalSubstitutionInventory(basket, source, candidate, local?.inventoryId);
    const inventory = physical && inventoryId ? records?.get(intent.productId) : candidate.inventory;
    if (!hasSubstitutionStock(inventory, demand, physical)) reject('CART_SUBSTITUTION_UNAVAILABLE', 422);
    if (
        !canPatchCartReplacement(
            freshSource,
            candidate,
            getConfig(context).pages.cart.nativeCrossProductReplacementVerified === true
        )
    )
        reject('CART_SUBSTITUTION_UNSUPPORTED', 422);
    const sourceRecord = records?.get(source.productId);
    const sourceForPolicy = inventoryId
        ? { ...freshSource, inventories: sourceRecord ? [sourceRecord] : [] }
        : freshSource;
    if (!needsCartSubstitution(basket, source, sourceForPolicy, local?.inventoryId, retained))
        throw new CartSubstituteError('CART_SUBSTITUTES_NOT_NEEDED', 409);
    // Validate only the chosen native SKU. Search rank and the displayed first six are not authority.
    const [sourceCategory, candidateCategory] = await Promise.all([
        readSubstitutionCategoryProduct(freshSource, clients, currency, signal),
        readSubstitutionCategoryProduct(candidate, clients, currency, signal),
    ]);
    const categoryId = substitutionCategoryId(sourceCategory);
    if (!categoryId || !isSubstitutionCategory(candidateCategory, categoryId))
        reject('CART_SUBSTITUTION_UNAVAILABLE', 422);
    const { data: beforeWrite } = await clients.shopperBasketsV2.getBasket({
        params: { path: { basketId } },
        signal,
    });
    signal?.throwIfAborted();
    if (JSON.stringify(beforeWrite) !== JSON.stringify(basket) || scope() !== originalScope) reject();
    // Exactly one write. The native line ID remains stable, preserving shipment and native metadata.
    const { data: updated } = await clients.shopperBasketsV2.updateItemInBasket({
        params: { path: { basketId, itemId: intent.itemId } },
        signal,
        body: {
            productId: intent.productId,
            quantity,
            ...(retained ? { inventoryId: local?.inventoryId } : {}),
        },
    });
    const replaced = updated.productItems?.find((item) => item.itemId === intent.itemId);
    if (
        updated.basketId !== basket.basketId ||
        updated.customerInfo?.customerId !== basket.customerInfo?.customerId ||
        updated.currency !== basket.currency ||
        !updated.lastModified ||
        replaced?.productId !== intent.productId ||
        replaced.quantity !== quantity ||
        replaced.shipmentId !== source.shipmentId ||
        replaced.inventoryId !== (retained ? local?.inventoryId : source.inventoryId) ||
        replaced.gift !== source.gift ||
        replaced.giftMessage !== source.giftMessage ||
        JSON.stringify(replaced.optionItems ?? []) !== JSON.stringify(source.optionItems ?? []) ||
        scope() !== originalScope
    )
        reject('CART_SUBSTITUTION_UNKNOWN', 502);
    return updated;
}
