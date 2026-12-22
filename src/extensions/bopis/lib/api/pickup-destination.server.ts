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

/** @sfdc-extension-file SFDC_EXT_BOPIS */
import type { RouterContextProvider } from 'react-router';
import type { ShopperBasketsV2 } from '@/scapi';
import type { BasketAssignmentDestination } from '@/lib/cart/store-cart/assignments.server';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { createApiClients } from '@/lib/api-clients.server';
import {
    getPickupShippingMethodId,
    PICKUP_SHIPPING_METHOD_ID,
} from '@/extensions/bopis/lib/pickup-shipping-method-utils';
import { orderAddressFromStoreAddress } from '@/extensions/bopis/lib/store-utils';

/** Read-only pickup preparation. The executor sets and verifies address/method before moving lines. */
export async function preparePickupDestination(
    context: Readonly<RouterContextProvider>,
    input: {
        basket: ShopperBasketsV2.schemas['Basket'];
        storeId: string;
        shipmentId: string;
        create?: boolean;
        shippingMethodId?: string;
        inventoryId?: string;
        signal?: AbortSignal;
    }
): Promise<BasketAssignmentDestination> {
    input.signal?.throwIfAborted();
    const clients = createApiClients(context, { readCache: 'bypass' });
    const { data } = await clients.shopperStores.getStores({
        params: { query: { ids: input.storeId } },
        signal: input.signal,
    });
    const store = data.data?.find((s) => s.id === input.storeId);
    if (!store?.id) throw new StoreCartError('STORE_CART_UNVERIFIED', 409);
    if (input.inventoryId && store.inventoryId !== input.inventoryId) throw new StoreCartError('STORE_CART_STALE', 409);
    const existing =
        input.basket.shipments?.find((s) => s.shipmentId === input.shipmentId) ?? input.basket.shipments?.[0];
    if (!existing || !input.basket.basketId) throw new StoreCartError('STORE_CART_UNVERIFIED', 409);
    let method = input.shippingMethodId;
    if (!method) {
        const { data: methods } = await clients.shopperBasketsV2.getShippingMethodsForShipment({
            params: { path: { basketId: input.basket.basketId, shipmentId: existing.shipmentId } },
            signal: input.signal,
        });
        const config = getConfig(context);
        const pickupCurrencies = config.commerce.perCurrencyShippingMethodIds
            ? context.get(siteContext)?.site.supportedCurrencies
            : undefined;
        method = getPickupShippingMethodId(methods, { pickupCurrencies }) ?? PICKUP_SHIPPING_METHOD_ID;
    }
    return {
        shipmentId: input.shipmentId,
        create: input.create,
        attributes: { c_fromStoreId: store.id },
        shippingAddress: orderAddressFromStoreAddress(store, context),
        shippingMethodId: input.shippingMethodId ?? method,
    };
}
