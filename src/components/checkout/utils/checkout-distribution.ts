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
import { isOrderBillingAddressIncomplete } from '@/lib/address/address-utils';
import { getActiveDeliveryShipments } from '@/lib/cart/shipments';
// @sfdc-extension-block-start SFDC_EXT_BOPIS
import {
    getPickupShipmentDistribution,
    type PickupShipmentDistribution,
} from '@/extensions/bopis/lib/checkout-distribution';
// @sfdc-extension-block-end SFDC_EXT_BOPIS
// @sfdc-extension-block-start SFDC_EXT_MULTISHIP
import {
    getMultiShipmentDistribution,
    type MultiShipmentDistribution,
} from '@/extensions/multiship/lib/checkout-distribution';
// @sfdc-extension-block-end SFDC_EXT_MULTISHIP

/**
 * Return type for single shipment distribution analysis functions.
 */
export type SingleShipmentDistribution = {
    /** `true` if the basket has product items assigned to delivery */
    hasDeliveryItems: boolean;
    /** `true` if any occupied delivery group has an incomplete or missing shipping address */
    hasUnaddressedDeliveryItems: boolean;
    /** `true` if any occupied delivery group has no shipping method ID */
    needsShippingMethods: boolean;
    /** `true` if any group has no assigned items */
    hasEmptyShipments: boolean;
    /** Occupied native delivery groups */
    deliveryShipments: ShopperBasketsV2.schemas['Shipment'][];
};

/** Delivery distribution for templates without a fulfillment extension. Empty and pickup groups do not authorize delivery. */
export function getSingleShipmentDistribution(basket?: ShopperBasketsV2.schemas['Basket']): SingleShipmentDistribution {
    // Early return if basket is invalid
    if (!basket?.shipments || !basket.productItems) {
        return {
            hasDeliveryItems: false,
            hasUnaddressedDeliveryItems: false,
            needsShippingMethods: false,
            hasEmptyShipments: basket?.shipments ? basket.shipments.length > 0 : false,
            deliveryShipments: [],
        };
    }

    let deliveryShipments = getActiveDeliveryShipments(basket);
    // Older single-shipment basket projections can omit each item's shipment ID.
    // Infer only a sole delivery group; multiple recipients require native assignments.
    const soleGroup = basket.shipments.length === 1 ? basket.shipments[0] : undefined;
    if (
        !deliveryShipments.length &&
        basket.productItems.length &&
        basket.productItems.every((item) => !item.shipmentId) &&
        soleGroup &&
        !soleGroup.c_fromStoreId
    )
        deliveryShipments = [soleGroup];
    const hasDeliveryItems = deliveryShipments.length > 0;
    const hasUnaddressedDeliveryItems = deliveryShipments.some((group) =>
        isOrderBillingAddressIncomplete(group.shippingAddress)
    );
    const needsShippingMethods = deliveryShipments.some((group) => !group.shippingMethod?.id);
    const occupied = new Set(
        [...(basket.productItems ?? []), ...(basket.giftCertificateItems ?? [])].map((item) => item.shipmentId)
    );
    for (const group of deliveryShipments) occupied.add(group.shipmentId);
    const hasEmptyShipments = basket.shipments.some((group) => !occupied.has(group.shipmentId));

    return {
        hasDeliveryItems,
        hasUnaddressedDeliveryItems,
        needsShippingMethods,
        hasEmptyShipments,
        deliveryShipments,
    };
}

/**
 * Return type for shipment distribution analysis functions.
 * Structured such that the type varies based on the extensions installed.
 */
// biome-ignore format: each intersection member stays on its own line so @sfdc-extension-line stripping removes whole members cleanly
export type ShipmentDistribution = SingleShipmentDistribution &
    // @sfdc-extension-line SFDC_EXT_BOPIS
    PickupShipmentDistribution &
    // @sfdc-extension-line SFDC_EXT_MULTISHIP
    MultiShipmentDistribution &
    // empty object to satisfy the type
    {};

/**
 * Determines the shopper's current delivery shipment preferences.
 *
 * This is a convenience wrapper that provides a generic function name for shipment distribution analysis.
 *
 * @param basket - The shopping basket containing shipments and product items
 * @returns Object containing flags for delivery distribution
 *
 * @example
 * ```tsx
 * const basket = (await getBasket(context)).current;
 * const distribution = getShipmentDistribution(basket);
 *
 * if (distribution.hasUnaddressedDeliveryItems) {
 *   // Show address form
 * }
 * ```
 */
export function getShipmentDistribution(basket?: ShopperBasketsV2.schemas['Basket']): ShipmentDistribution {
    // single distribution is trivial to compute so we do it even if we will discard it
    let result: ShipmentDistribution = getSingleShipmentDistribution(basket) as ShipmentDistribution;
    // now a series of overrides from whatever extensions are installed.
    // these are more complex to compute so we just do one.
    // @sfdc-extension-line SFDC_EXT_MULTISHIP
    let assigned = false;
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    if (!assigned) {
        result = getPickupShipmentDistribution(basket);
        assigned = true;
    }
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    // @sfdc-extension-block-start SFDC_EXT_MULTISHIP
    if (!assigned) {
        result = getMultiShipmentDistribution(basket) as ShipmentDistribution;
        assigned = true;
    }
    // @sfdc-extension-block-end SFDC_EXT_MULTISHIP
    return result;
}
