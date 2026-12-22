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

import type { ShopperBasketsV2 } from '@/scapi';
import { getAddressKey, isOrderBillingAddressIncomplete } from '@/lib/address/address-utils';

function isDeliveryShipment(shipment: ShopperBasketsV2.schemas['Shipment']): boolean {
    return !shipment.c_fromStoreId;
}

function getOccupiedShipments(basket?: ShopperBasketsV2.schemas['Basket'] | null) {
    const ids = new Set(
        [...(basket?.productItems ?? []), ...(basket?.giftCertificateItems ?? [])].map((item) => item.shipmentId)
    );
    return (basket?.shipments ?? []).filter((group) => ids.has(group.shipmentId));
}

export function getActiveDeliveryShipments(basket?: ShopperBasketsV2.schemas['Basket'] | null) {
    return getOccupiedShipments(basket).filter(isDeliveryShipment);
}

/** Existing pickup-only checkout can use one occupied pickup group; empty historical groups never supply billing. */
export function getCheckoutPickupShipment(basket?: ShopperBasketsV2.schemas['Basket'] | null) {
    const occupied = getOccupiedShipments(basket);
    if (occupied.some(isDeliveryShipment)) return undefined;
    const pickups = occupied.filter((group) => !!group.c_fromStoreId);
    return pickups.length === 1 ? pickups[0] : undefined;
}

export function getSingleDeliveryShipment(basket?: ShopperBasketsV2.schemas['Basket'] | null) {
    const active = getActiveDeliveryShipments(basket);
    if (active.length) return active.length === 1 ? active[0] : undefined;
    const empty = basket?.shipments?.filter(isDeliveryShipment) ?? [];
    return empty.find((s) => s.shipmentId === 'me') ?? (empty.length === 1 ? empty[0] : undefined);
}

/** Single-recipient checkout display, including native bonus groups left beside the ordinary shipment. */
export function getCheckoutDeliveryShipment(basket?: ShopperBasketsV2.schemas['Basket'] | null) {
    const occupied = getOccupiedShipments(basket);
    if (occupied.length && occupied.every((group) => !isDeliveryShipment(group))) return undefined;
    const single = getSingleDeliveryShipment(basket);
    if (single) return single;
    const active = getActiveDeliveryShipments(basket);
    const first = active[0]?.shippingAddress;
    if (!first || isOrderBillingAddressIncomplete(first)) return undefined;
    // Match checkout distribution's recipient grouping; exact write verification stays separate.
    const key = getAddressKey(first);
    if (active.some((group) => !group.shippingAddress || getAddressKey(group.shippingAddress) !== key))
        return undefined;
    const ordinaryIds = new Set(
        basket?.productItems?.filter((item) => !item.bonusProductLineItem).map((item) => item.shipmentId)
    );
    return active.find((group) => ordinaryIds.has(group.shipmentId)) ?? active[0];
}

/** Billing can default to the first occupied delivery recipient when shipping spans different addresses.
 * Keep this separate from single-recipient display/assignment, which must remain unambiguous.
 */
export function getCheckoutBillingSourceShipment(basket?: ShopperBasketsV2.schemas['Basket'] | null) {
    const complete = (shipment?: ShopperBasketsV2.schemas['Shipment']) =>
        shipment && !isOrderBillingAddressIncomplete(shipment.shippingAddress) ? shipment : undefined;
    return (
        complete(getCheckoutDeliveryShipment(basket)) ??
        getActiveDeliveryShipments(basket).find(
            (shipment) => !isOrderBillingAddressIncomplete(shipment.shippingAddress)
        ) ??
        complete(getCheckoutPickupShipment(basket))
    );
}
