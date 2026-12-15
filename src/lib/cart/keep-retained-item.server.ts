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
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { nativeCartContentVersion } from '@/lib/cart/store-cart/basket-version.server';
import { fetchInventoryRecords, hasInventoryStock, type ShopperBasketsV2 } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { getAuth } from '@/middlewares/auth.server';
import { getSessionCustomerId } from '@/lib/auth/session-customer-id.server';
import { getBasket, basketMetadataContext } from '@/middlewares/basket.server';
import { getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { canResolveRetainedCartLine } from '@/lib/cart/retained-substitution.server';
import { substitutionDemand, CartSubstitutionError } from '@/lib/cart/substitution-policy';

/** Repair a retained SKU from fresh native state. Optional reductions are already validated by the
 * quantity action and bound to its original basket. No browser inventory IDs or mutation plans are accepted.
 */
export async function keepRetainedCartItem(
    context: Readonly<RouterContextProvider>,
    itemId: string,
    signal?: AbortSignal,
    reduction?: { quantity: number; expectedBasket: ShopperBasketsV2.schemas['Basket'] }
) {
    const reject = () => {
        throw new CartSubstitutionError('CART_SUBSTITUTION_STALE', 409);
    };
    const local = getLocalInventoryContext(context);
    if (!local) reject();
    const clients = createApiClients(context, { readCache: 'bypass' });
    const scope = () =>
        JSON.stringify([
            getSessionCustomerId(context, clients),
            getAuth(context).authMode,
            getAuth(context).usid,
            getAuth(context).userType,
            context.get(siteContext),
            getLocalInventoryContext(context),
        ]);
    const original = scope();
    signal?.throwIfAborted();
    const resource = await getBasket(context, { ensureBasket: false });
    const basketId =
        resource.current?.basketId ?? resource.snapshot?.basketId ?? context.get(basketMetadataContext)?.lookupBasketId;
    if (!basketId) reject();
    const { data: basket } = await clients.shopperBasketsV2.getBasket({
        params: { path: { basketId: basketId ?? '' } },
        signal,
    });
    const source = basket.productItems?.find((item) => item.itemId === itemId);
    if (
        !source ||
        !source.productId ||
        !source.quantity ||
        !Number.isFinite(source.quantity) ||
        source.quantity <= 0 ||
        basket.temporaryBasket ||
        basket.customerInfo?.customerId !== getSessionCustomerId(context, clients) ||
        !getSessionCustomerId(context, clients)
    )
        reject();
    if (!source || !local || typeof source.quantity !== 'number')
        throw new CartSubstitutionError('CART_SUBSTITUTION_STALE', 409);
    if (
        source.inventoryId !== local.inventoryId &&
        !(await canResolveRetainedCartLine(context, basket, source, signal))
    )
        reject();
    const quantity = reduction?.quantity ?? source.quantity;
    if (
        reduction &&
        (!Number.isFinite(quantity) ||
            quantity <= 0 ||
            quantity >= source.quantity ||
            JSON.stringify(basket) !== JSON.stringify(reduction.expectedBasket))
    )
        reject();
    const expected = reduction
        ? {
              ...basket,
              productItems: basket.productItems?.map((item) => (item.itemId === itemId ? { ...item, quantity } : item)),
          }
        : basket;
    const proposedSource = { ...source, quantity };
    const records = await fetchInventoryRecords(
        clients.shopperAvailability,
        [source.productId ?? ''],
        local.inventoryId
    );
    const demand = substitutionDemand(expected, proposedSource, source.productId ?? '', local.inventoryId, true);
    if (!hasInventoryStock(records.get(source.productId ?? ''), demand))
        throw new CartSubstitutionError('CART_SUBSTITUTION_UNAVAILABLE', 422);
    const { data: current } = await clients.shopperBasketsV2.getBasket({
        params: { path: { basketId: basket.basketId ?? '' } },
        signal,
    });
    signal?.throwIfAborted();
    if (scope() !== original || JSON.stringify(current) !== JSON.stringify(basket)) reject();
    // A fresh explicit Keep may settle an already-applied assignment, but still obtains
    // native calculation; reading a previous response is not financial verification.
    const updated =
        source.inventoryId === local.inventoryId && !reduction
            ? current
            : (
                  await clients.shopperBasketsV2.updateItemInBasket({
                      params: { path: { basketId: basket.basketId ?? '', itemId } },
                      body: { quantity, inventoryId: local.inventoryId },
                      signal,
                  })
              ).data;
    if (
        scope() !== original ||
        nativeCartContentVersion(updated) !== nativeCartContentVersion(expected) ||
        updated.productItems?.find((item) => item.itemId === itemId)?.inventoryId !== local.inventoryId
    )
        throw new CartSubstitutionError('CART_SUBSTITUTION_UNKNOWN', 502);
    const { data: calculated } = await clients.shopperBasketsV2.updateBasket({
        params: { path: { basketId: basket.basketId ?? '' } },
        body: { currency: basket.currency },
        signal,
    });
    const { data: after } = await clients.shopperBasketsV2.getBasket({
        params: { path: { basketId: basket.basketId ?? '' } },
        signal,
    });
    if (
        scope() !== original ||
        nativeCartContentVersion(after) !== nativeCartContentVersion(expected) ||
        JSON.stringify(after) !== JSON.stringify(calculated) ||
        after.productItems?.find((item) => item.itemId === itemId)?.inventoryId !== local.inventoryId
    )
        throw new CartSubstitutionError('CART_SUBSTITUTION_UNKNOWN', 502);
    return after;
}
