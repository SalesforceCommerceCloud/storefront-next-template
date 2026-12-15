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
import type { ShopperBasketsV2 } from '@/scapi';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { createApiClients } from '@/lib/api-clients.server';
import {
    getActiveDeliveryShipments,
    getSingleDeliveryShipment,
    getCheckoutDeliveryShipment,
} from '@/lib/cart/shipments';
export { getActiveDeliveryShipments, getSingleDeliveryShipment, getCheckoutDeliveryShipment };

function generateShipmentId(): string {
    return `Shipment_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e8).toString(36)}`;
}

export async function findOrCreateDeliveryShipment(
    basket: ShopperBasketsV2.schemas['Basket'],
    context: Readonly<RouterContextProvider>
): Promise<ShopperBasketsV2.schemas['Shipment']> {
    if (!basket.basketId) {
        throw new StoreCartError('STORE_CART_NO_BASKET', 404);
    }

    const existingShipment = getCheckoutDeliveryShipment(basket) ?? getSingleDeliveryShipment(basket);
    if (!existingShipment && getActiveDeliveryShipments(basket).length > 1)
        throw new StoreCartError('DELIVERY_DESTINATION_REQUIRED', 409);
    if (existingShipment) {
        return existingShipment;
    }

    const shipmentId = generateShipmentId();
    const clients = createApiClients(context);
    const { data: updatedBasket } = await clients.shopperBasketsV2.createShipmentForBasket({
        params: { path: { basketId: basket.basketId } },
        body: { shipmentId },
    });
    const createdShipment = updatedBasket.shipments?.find((shipment) => shipment.shipmentId === shipmentId);
    if (!createdShipment) {
        throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    }

    return createdShipment;
}
