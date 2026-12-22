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
import { stableHash as fingerprint } from '@/lib/stable-hash.server';
import type { ShopperBasketsV2 } from '@/scapi';

type Basket = ShopperBasketsV2.schemas['Basket'];
type Item = ShopperBasketsV2.schemas['ProductItem'];
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortContent = (items: unknown[]) => items.sort((a, b) => compare(fingerprint(a), fingerprint(b)));
const ordered = (value: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(value).sort(([a], [b]) => compare(a, b)));
/** Bind native bundle children to the same shopper-owned content as their root, without financial fields. */
function lineContent(item: Item, nested = false): unknown {
    return {
        itemId: item.itemId,
        productId: item.productId,
        quantity: item.quantity,
        shipmentId: item.shipmentId,
        // A retained root may move to this store's inventory; nested assignments must remain unchanged.
        ...(nested ? { inventoryId: item.inventoryId } : {}),
        itemText: item.itemText,
        productListItem: item.productListItem,
        gift: item.gift,
        giftMessage: item.giftMessage,
        custom: ordered(Object.fromEntries(Object.entries(item).filter(([key]) => key.startsWith('c_')))),
        options: [...(item.optionItems ?? [])]
            .sort((a, b) => compare(a.optionId, b.optionId) || compare(a.optionValueId, b.optionValueId))
            .map((option) => ({
                optionId: option.optionId,
                optionValueId: option.optionValueId,
                content: lineContent(option, true),
            })),
        bundledProductItems: sortContent((item.bundledProductItems ?? []).map((child) => lineContent(child, true))),
    };
}
/** Purchased content fingerprint for validating retained lines after native recalculation.
 * Prices, discounts and bonus lines may change; bonus stock is still checked by the assessment.
 */
export function nativeCartContentVersion(basket: Basket): string {
    return fingerprint({
        basketId: basket.basketId,
        currency: basket.currency,
        customerInfo: basket.customerInfo,
        items: (basket.productItems ?? [])
            .filter((item) => !item.bonusProductLineItem)
            .sort((a, b) => compare(a.itemId ?? '', b.itemId ?? ''))
            .map((item) => lineContent(item)),
        coupons: (basket.couponItems ?? []).map((item) => item.code).sort(),
        shipments: (basket.shipments ?? [])
            .map((shipment) => ({
                shipmentId: shipment.shipmentId,
                shippingAddress: shipment.shippingAddress,
            }))
            .sort((a, b) => compare(a.shipmentId ?? '', b.shipmentId ?? '')),
        billingAddress: basket.billingAddress,
        giftCertificateItems: sortContent([...(basket.giftCertificateItems ?? [])]),
    });
}
