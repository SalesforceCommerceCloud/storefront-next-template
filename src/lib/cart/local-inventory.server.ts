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
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { resolveConfirmedStoreChangePolicy } from '@/lib/shopper-context/store-change-policy';
import type { RouterContextProvider } from 'react-router';
import { aggregateInventoryQuantities, hasInventoryStock, type ShopperBasketsV2 } from '@/scapi';
import {
    getLocalInventoryContext,
    readLocalInventory,
    LocalInventoryError,
} from '@/lib/product/local-inventory.server';
import { flattenInventoryLines, isBasketAssignedToStore, type InventoryLine } from '@/lib/cart/local-inventory';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
import type { ApiClientOptions } from '@/lib/api-clients.server';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';

/** Preflight only: native write-time stock validation remains authoritative. */
export async function assertLocalBasketStock(
    context: Readonly<RouterContextProvider>,
    basket: ShopperBasketsV2.schemas['Basket'],
    items?: InventoryLine[],
    clientOptions: ApiClientOptions & { signal?: AbortSignal } = {},
    fulfillmentBasket: ShopperBasketsV2.schemas['Basket'] = basket
) {
    clientOptions.signal?.throwIfAborted();
    const local = getLocalInventoryContext(context);
    if (!local) return;
    const coordinated = resolveConfirmedStoreChangePolicy(
        getConfig(context),
        basket.currency ?? context.get(siteContext)?.currency
    );
    if (
        !coordinated &&
        (fulfillmentBasket.shipments?.some(
            (shipment) => shipment.c_fromStoreId && shipment.c_fromStoreId !== local.storeId
        ) ||
            fulfillmentBasket.productItems?.some((item) => item.inventoryId !== local.inventoryId))
    )
        throw new CommerceContextError('STORE_CHANGE_CONFIRMATION_REQUIRED', 409);
    const demand = aggregateInventoryQuantities(flattenInventoryLines(items ?? basket.productItems ?? []));
    // Let shoppers repair an already-unavailable basket one reduction/removal at a time.
    // New consumption must fit the total SKU budget, including unchanged duplicate lines.
    const prior = items ? aggregateInventoryQuantities(flattenInventoryLines(basket.productItems ?? [])) : null;
    const changedDemand = new Map([...demand].filter(([id, quantity]) => !prior || quantity > (prior.get(id) ?? 0)));
    if (items && !changedDemand.size) return;
    if (!coordinated) {
        const records = await readLocalInventory(context, [...changedDemand.keys()], local, clientOptions);
        if ([...changedDemand].some(([id, quantity]) => !hasInventoryStock(records?.get(id), quantity)))
            throw new LocalInventoryError('LOCAL_STOCK_UNAVAILABLE', 422);
        return;
    }
    if (!isBasketAssignedToStore(basket, { id: local.storeId, inventoryId: local.inventoryId })) {
        let compatible = false;
        // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
        if (items) {
            const { isVerifiedCurrentStoreCartEdit } = await import(
                '@/extensions/store-locator/lib/confirmed-store-change.server'
            );
            compatible = await isVerifiedCurrentStoreCartEdit(context, basket, items, local, clientOptions.signal);
        }
        // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
        if (!compatible) throw new CommerceContextError('STORE_CHANGE_CONFIRMATION_REQUIRED', 409);
    }
    if (!changedDemand.size) return;
    const records = await readLocalInventory(context, [...changedDemand.keys()], local, clientOptions);
    if ([...changedDemand].some(([id, quantity]) => !hasInventoryStock(records?.get(id), quantity))) {
        throw new LocalInventoryError('LOCAL_STOCK_UNAVAILABLE', 422);
    }
}
