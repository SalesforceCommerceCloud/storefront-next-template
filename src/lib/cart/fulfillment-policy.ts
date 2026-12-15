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

type Basket = ShopperBasketsV2.schemas['Basket'];
export type FulfillmentMode = 'pickup' | 'delivery';

/** Classify actual lines, ignoring empty shipments and preserving multiple delivery addresses. */
export function getBasketFulfillmentModes(basket?: Basket | null): Set<FulfillmentMode> {
    const pickupIds = new Set(basket?.shipments?.filter((shipment) => shipment.c_fromStoreId).map((s) => s.shipmentId));
    return new Set(
        (basket?.productItems ?? []).map((item) => (pickupIds.has(item.shipmentId ?? 'me') ? 'pickup' : 'delivery'))
    );
}

/** Only an explicit false opts into the restriction; older merchant configurations retain mixed fulfillment. */
export function violatesFulfillmentPolicy(basket: Basket | null | undefined, allowMixedFulfillment?: boolean): boolean {
    return allowMixedFulfillment === false && getBasketFulfillmentModes(basket).size > 1;
}

/** Before adding a line or changing its mode, check the other lines without changing the basket. */
export function wouldMixFulfillment(
    basket: Basket | null | undefined,
    mode: FulfillmentMode,
    excludeItemId?: string
): boolean {
    const modes = getBasketFulfillmentModes({
        ...basket,
        productItems: basket?.productItems?.filter((item) => !excludeItemId || item.itemId !== excludeItemId),
    });
    return [...modes].some((existing) => existing !== mode);
}
