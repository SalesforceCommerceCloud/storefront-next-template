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

import { isCouponApplied } from '@/lib/cart/coupon-status';
import type { ShopperBasketsV2, ShopperProducts } from '@/scapi';

type BasketItem = ShopperBasketsV2.schemas['ProductItem'] & {
    image?: { link?: string };
    variationValues?: { key: string; name?: string; value: string }[];
};
type Basket = ShopperBasketsV2.schemas['Basket'] & {
    adjustedShippingTotal?: number;
};
type Product = ShopperProducts.schemas['Product'];

export const CART_ACTION_EVENT = 'cimulate:cart-action';
export const CART_UPDATE_EVENT = 'cimulate:cart-update';
export const CART_CHANGED_EVENT = 'commerceclient:cart-changed';

export const CART_TIMEOUT_MS = 8000;
export const CART_CHECK_REQUIRED = 'Open View Cart to check your basket before making another change.';
export const CART_SESSION_CHANGED = 'Your shopping session changed. Open View Cart to refresh your basket.';
export const CART_UNAVAILABLE = 'Your basket is temporarily unavailable. Try opening View Cart again.';

export type CartAction =
    | { action: 'get' }
    | { action: 'add'; productId: string; quantity: number }
    | { action: 'quantity'; itemId: string; productId: string; quantity: number }
    | { action: 'remove'; itemId: string; productId: string }
    | { action: 'coupon'; code: string };

const nonBlank = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const positiveInteger = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** Copy only the button contract's fields before handing a widget request to the storefront. */
export function parseCartAction(value: unknown): CartAction | undefined {
    if (!value || typeof value !== 'object') return;
    const { action, productId, itemId, quantity, code } = value as Record<string, unknown>;
    switch (action) {
        case 'get':
            return { action };
        case 'add':
            if (nonBlank(productId) && positiveInteger(quantity)) return { action, productId, quantity };
            return;
        case 'quantity':
            if (nonBlank(itemId) && nonBlank(productId) && positiveInteger(quantity)) {
                return { action, itemId, productId, quantity };
            }
            return;
        case 'remove':
            if (nonBlank(itemId) && nonBlank(productId)) return { action, itemId, productId };
            return;
        case 'coupon':
            return nonBlank(code) ? { action, code: code.trim() } : undefined;
        default:
            return undefined;
    }
}

export const normalizeCouponCode = (code?: string) => code?.trim().toLowerCase();
type Adjustment = ShopperBasketsV2.schemas['PriceAdjustment'];
const automaticPromotions = (entries: Adjustment[]) =>
    entries.filter((entry) => !normalizeCouponCode(entry.couponCode));
const labels = (entries: Adjustment[]) => entries.map((entry) => entry.itemText || entry.promotionId).filter(Boolean);
const discount = (entries: Adjustment[]) =>
    entries.length ? -entries.reduce((sum, entry) => sum + (entry.price ?? 0), 0) : null;

export function mapBasketToWidgetCart(
    basket: Basket | null,
    checkoutUrl: string,
    products: ReadonlyMap<string, Product> = new Map()
) {
    const coupons = (basket?.couponItems ?? []).map((item) => ({
        code: item.code,
        id: item.couponItemId,
        status: isCouponApplied(item) ? 'applied' : item.statusCode,
    }));
    const couponsByCode = new Map(coupons.map((coupon) => [normalizeCouponCode(coupon.code), coupon]));
    const orderAdjustments = basket?.orderPriceAdjustments ?? [];
    const orderPromotions = automaticPromotions(orderAdjustments);
    const shippingAdjustments = (basket?.shippingItems ?? []).flatMap((item) => item.priceAdjustments ?? []);
    const shippingDiscount = discount(shippingAdjustments);
    return {
        id: basket?.basketId ?? '',
        currencyCode: basket?.currency ?? '',
        items: (basket?.productItems ?? []).map((item: BasketItem) => {
            const product = item.productId ? products.get(item.productId) : undefined;
            const images =
                product?.imageGroups?.find((group) => group.viewType === 'small') ?? product?.imageGroups?.[0];
            const quantity = item.quantity ?? 0;
            const variants = (product?.variationAttributes ?? []).flatMap((attribute) => {
                const value = product?.variationValues?.[attribute.id];
                if (!value) return [];
                return [
                    {
                        lbl: attribute.name || attribute.id,
                        type: attribute.id,
                        value: attribute.values?.find((entry) => entry.value === value)?.name || value,
                    },
                ];
            });
            const adjustments = item.priceAdjustments ?? [];
            const itemCoupons = new Map<string, { code?: string; id?: string; status?: string }>();
            for (const { couponCode } of adjustments) {
                const key = normalizeCouponCode(couponCode);
                if (key) itemCoupons.set(key, couponsByCode.get(key) ?? { code: couponCode });
            }
            return {
                itemId: item.itemId,
                productId: item.productId,
                name: item.productName ?? product?.name ?? item.productId,
                imageUrl: item.image?.link || images?.images?.[0]?.link || '',
                ...(product?.minOrderQuantity ? { minQuantity: product.minOrderQuantity } : {}),
                quantity,
                itemSubtotal:
                    item.priceAfterItemDiscount ??
                    (item.price == null ? item.priceAfterOrderDiscount : item.price - (discount(adjustments) ?? 0)) ??
                    0,
                originalSubtotal: item.basePrice == null ? (item.price ?? 0) : item.basePrice * quantity,
                variants: variants.length
                    ? variants
                    : (item.variationValues ?? []).map(({ name, key, value }) => ({
                          lbl: name || key,
                          type: key,
                          value,
                      })),
                promotions: labels(automaticPromotions(adjustments)),
                coupons: [...itemCoupons.values()],
            };
        }),
        subtotal: basket?.productSubTotal ?? 0,
        total: basket?.orderTotal ?? basket?.productTotal ?? basket?.productSubTotal ?? 0,
        taxes: basket?.taxTotal ?? null,
        taxationMode: basket?.taxation ?? null,
        shippingCost: basket?.shippingTotal == null ? null : basket.shippingTotal + (shippingDiscount ?? 0),
        shippingDiscount:
            shippingDiscount ??
            (basket?.shippingTotal != null && basket.adjustedShippingTotal != null
                ? basket.shippingTotal - basket.adjustedShippingTotal
                : null),
        shippingPromotions: labels(automaticPromotions(shippingAdjustments)),
        promotionsDiscount: discount(orderPromotions),
        promotions: labels(orderPromotions),
        couponsDiscount: discount(orderAdjustments.filter((entry) => normalizeCouponCode(entry.couponCode))),
        couponsApplied: coupons.filter((coupon) => coupon.status === 'applied'),
        coupons,
        headerMessage: null,
        bodyMessage: null,
        footerMessage: null,
        checkoutButtonUrl: checkoutUrl,
        // TODO: Resolve a shopper- and basket-bound express payment URL when wallet checkout is integrated.
        expressPaymentUrl: null,
    };
}

export type WidgetCart = ReturnType<typeof mapBasketToWidgetCart>;
export type WidgetCartResult = { ok: true; cart: WidgetCart } | { ok: false; error: string; cart?: WidgetCart };
export type DirectCartState = { session: string; recoveryKey: string; basket: Basket | null; cart: WidgetCart };
export type CartResourceResult =
    | { ok: true; state: DirectCartState }
    | { ok: false; error: string; writeNotStarted?: true; state?: DirectCartState };
