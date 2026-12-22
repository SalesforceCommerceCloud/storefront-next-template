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
import type { ShopperBasketsV2 } from '@/scapi';
import { stableHash } from '@/lib/stable-hash.server';
import { getLogger } from '@/lib/logger.server';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { applyBasketAssignments, type BasketAssignmentDestination } from '@/lib/cart/store-cart/assignments.server';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { createApiClients } from '@/lib/api-clients.server';
import { getAuth } from '@/middlewares/auth.server';
import { getSessionCustomerId } from '@/lib/auth/session-customer-id.server';
import { resolveConfirmedStoreChangePolicy } from '@/lib/shopper-context/store-change-policy';
import { readVerifiedStoreCartContext, shoppingContext } from '@/extensions/store-locator/lib/store-selection.server';
import { selectedStoreContext } from '@/extensions/store-locator/middlewares/selected-store.server';
// @sfdc-extension-line SFDC_EXT_BOPIS
import { preparePickupDestination } from '@/extensions/bopis/lib/api/pickup-destination.server';

/** Whole-basket adds inherit middleware-verified selection, never browser fulfillment fields.
 * Ordinary/mixed merchants keep their existing item-specific fulfillment choices.
 */
export function getCommittedAddFulfillment(
    context: Readonly<RouterContextProvider>,
    basket?: ShopperBasketsV2.schemas['Basket']
): { storeId: string | null; inventoryId: string | null } | null {
    if (!resolveConfirmedStoreChangePolicy(getConfig(context))) return null;
    if (!resolveConfirmedStoreChangePolicy(getConfig(context), basket?.currency ?? context.get(siteContext)?.currency))
        return null;
    const committed = context.get(shoppingContext);
    const selected = context.get(selectedStoreContext);
    if (
        !committed?.preparingStoreId ||
        !committed.inventoryId ||
        !committed.fulfillmentMode ||
        selected?.id !== committed.preparingStoreId ||
        selected.inventoryId !== committed.inventoryId ||
        selected.fulfillmentMode !== committed.fulfillmentMode
    )
        throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    return committed.fulfillmentMode === 'pickup'
        ? { storeId: committed.preparingStoreId, inventoryId: committed.inventoryId }
        : { storeId: null, inventoryId: null };
}

/** Initialize only the add's destination before its first native calculation. Existing lines never move.
 * Whole-basket merchants need a native shipping method before the cart can display its total, including
 * addressless delivery. Ordinary BOPIS retains its checkout-time initialization when this policy is off.
 */
export async function initializeSelectedFulfillment(
    context: Readonly<RouterContextProvider>,
    source: ShopperBasketsV2.schemas['Basket'],
    shipmentId: string
): Promise<void> {
    if (!resolveConfirmedStoreChangePolicy(getConfig(context))) return;
    const policy = resolveConfirmedStoreChangePolicy(
        getConfig(context),
        source.currency ?? context.get(siteContext)?.currency
    );
    if (!policy) return;
    const existing = source.shipments?.find((group) => group.shipmentId === shipmentId);
    if (existing?.shippingMethod?.id && (!existing.c_fromStoreId || existing.shippingAddress)) return;
    const basketId = source.basketId;
    if (!basketId) throw new StoreCartError('STORE_CART_UNVERIFIED', 409);
    const clients = createApiClients(context, { readCache: 'bypass' });
    const identity = () =>
        JSON.stringify([getSessionCustomerId(context, clients), getAuth(context).usid, getAuth(context).authMode]);
    const originalIdentity = identity();
    const verified = await readVerifiedStoreCartContext(context);
    const originalContext = stableHash(verified.nativeContext);
    const selection = verified.shoppingContext;
    const owner = getSessionCustomerId(context, clients);
    const readBasket = async () => {
        const current = await readVerifiedStoreCartContext(context);
        if (stableHash(current.nativeContext) !== originalContext || identity() !== originalIdentity)
            throw new StoreCartError('STORE_CART_STALE', 409);
        const { data } = await clients.shopperBasketsV2.getBasket({ params: { path: { basketId } } });
        if (
            !owner ||
            data.customerInfo?.customerId !== owner ||
            data.temporaryBasket ||
            identity() !== originalIdentity
        )
            throw new StoreCartError('STORE_CART_UNVERIFIED', 409);
        return data;
    };
    const basket = await readBasket();
    const shipment = basket.shipments?.find((group) => group.shipmentId === shipmentId);
    const mode = selection.fulfillmentMode;
    if (
        !shipment ||
        !mode ||
        !selection.preparingStoreId ||
        !selection.inventoryId ||
        (mode === 'pickup' ? shipment.c_fromStoreId !== selection.preparingStoreId : !!shipment.c_fromStoreId)
    )
        throw new StoreCartError('STORE_CART_STALE', 409);
    // Fully configured groups, including groups holding retained shortages, need no setup writes.
    if (shipment.shippingMethod?.id && (mode === 'delivery' || shipment.shippingAddress)) return;
    const method = shipment.shippingMethod?.id ?? policy.shippingMethodsByCurrency[basket.currency ?? '']?.[mode];
    if (!method) throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    let destination: BasketAssignmentDestination = { shipmentId, shippingMethodId: method };
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    if (mode === 'pickup')
        destination = await preparePickupDestination(context, {
            basket,
            storeId: selection.preparingStoreId,
            shipmentId,
            shippingMethodId: method,
        });
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    if (mode === 'pickup' && !destination.shippingAddress) throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    await applyBasketAssignments({
        clients,
        basket,
        destinations: [destination],
        assignments: [],
        readBasket,
        logger: getLogger(context),
    });
}
