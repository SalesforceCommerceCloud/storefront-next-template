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
type ShippingOffer = { kind: 'approaching'; threshold: number; amount: number } | { kind: 'applied' };

/** Only report a free-shipping offer supported by this basket's current native promotion data. */
export function getShippingOffer(basket: Basket): ShippingOffer | undefined {
    const items = basket.productItems ?? [];
    if (!items.length || !basket.currency || !/^[A-Z]{3}$/.test(basket.currency)) return undefined;
    const shipmentIds = new Set(items.map((item) => item.shipmentId));
    if (shipmentIds.size !== 1) return undefined;
    const shipmentId = items[0]?.shipmentId;
    const shipment = basket.shipments?.find((entry) => entry.shipmentId === shipmentId);
    const methodId = shipment?.shippingMethod?.id;
    if (!shipmentId || !shipment || !methodId || shipment.c_fromStoreId) return undefined;
    const applied = (basket.shippingItems ?? [])
        .filter((item) => item.shipmentId === shipmentId)
        .flatMap((item) =>
            (item.priceAdjustments ?? []).filter(
                (adjustment) =>
                    adjustment.appliedDiscount?.type === 'free' ||
                    (adjustment.appliedDiscount?.type === 'amount' &&
                        typeof adjustment.appliedDiscount.amount === 'number' &&
                        Number.isFinite(adjustment.appliedDiscount.amount) &&
                        typeof item.basePrice === 'number' &&
                        Number.isFinite(item.basePrice) &&
                        item.basePrice > 0 &&
                        shipment.shippingMethod?.price === item.basePrice &&
                        item.priceAfterItemDiscount === 0 &&
                        adjustment.appliedDiscount.amount >= item.basePrice)
            )
        )
        .filter(
            (adjustment) =>
                Boolean(adjustment.promotionId) &&
                adjustment.custom === false &&
                adjustment.manual === false &&
                (!adjustment.couponCode ||
                    basket.couponItems?.some(
                        (coupon) =>
                            coupon.code === adjustment.couponCode &&
                            coupon.valid === true &&
                            coupon.statusCode === 'applied'
                    ))
        );
    if (shipment.shippingTotal === 0) return applied.length === 1 ? { kind: 'applied' } : undefined;
    // A free shipment promotion need not waive product-specific shipping surcharges.
    if (items.some((item) => item.shippingItemId || item.bundledProductItems?.some((child) => child.shippingItemId)))
        return undefined;
    const coupons = basket.couponItems ?? [];
    if (
        coupons.some(
            (coupon) =>
                coupon.valid !== true || !['applied', 'no_applicable_promotion'].includes(coupon.statusCode ?? '')
        )
    )
        return undefined;
    const offers = (basket.approachingDiscounts ?? []).filter(
        (offer) =>
            offer.type === 'shipping' &&
            offer.shipmentId === shipmentId &&
            (offer.discount?.type === 'free' ||
                (offer.discount?.type === 'amount' &&
                    typeof offer.discount.amount === 'number' &&
                    Number.isFinite(offer.discount.amount) &&
                    typeof shipment.shippingMethod?.price === 'number' &&
                    Number.isFinite(shipment.shippingMethod.price) &&
                    shipment.shippingMethod.price > 0 &&
                    shipment.shippingTotal === shipment.shippingMethod.price &&
                    offer.discount.amount >= shipment.shippingMethod.price &&
                    offer.shippingMethods?.some(
                        (method) => method.id === methodId && method.price === shipment.shippingMethod?.price
                    ))) &&
            Boolean(offer.promotionLink?.promotionId) &&
            offer.shippingMethods?.some((method) => method.id === methodId) &&
            typeof offer.conditionThreshold === 'number' &&
            Number.isFinite(offer.conditionThreshold) &&
            offer.conditionThreshold > 0 &&
            typeof offer.merchandiseTotal === 'number' &&
            Number.isFinite(offer.merchandiseTotal) &&
            offer.merchandiseTotal >= 0 &&
            offer.merchandiseTotal < offer.conditionThreshold
    );
    if (offers.length !== 1) return undefined;
    const offer = offers[0];
    // Below the spend threshold Commerce can return a valid coupon as not yet applicable.
    // Require the same promotion on the selected method before showing its progress.
    const pendingCoupons = coupons.filter((coupon) => coupon.statusCode === 'no_applicable_promotion');
    if (
        pendingCoupons.length > 1 ||
        (pendingCoupons.length === 1 &&
            !shipment.shippingMethod?.shippingPromotions?.some(
                (promotion) => promotion.promotionId === offer.promotionLink?.promotionId
            ))
    )
        return undefined;
    if (typeof offer.conditionThreshold !== 'number' || typeof offer.merchandiseTotal !== 'number') return undefined;
    return { kind: 'approaching', threshold: offer.conditionThreshold, amount: offer.merchandiseTotal };
}
