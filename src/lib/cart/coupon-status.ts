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
import { ErrorCode } from '@/lib/error-codes';

type CouponItem = NonNullable<ShopperBasketsV2.schemas['Basket']['couponItems']>[number];

type BonusDiscountLineItem = NonNullable<ShopperBasketsV2.schemas['Basket']['bonusDiscountLineItems']>[number];

const APPLIED_COUPON_STATUSES = new Set<NonNullable<CouponItem['statusCode']>>(['applied', 'adhoc']);

/**
 * Recognize native discounts and earned gift selections. Before a shopper chooses a gift,
 * Commerce may report no_applicable_promotion alongside a coupon-linked bonus entitlement.
 * valid=true alone is insufficient: unrelated, expired and ineligible coupons stay rejected.
 */
export const isCouponApplied = (
    item: Pick<CouponItem, 'statusCode'> & Partial<Pick<CouponItem, 'code' | 'valid'>>,
    bonusDiscountLineItems: readonly BonusDiscountLineItem[] = []
): boolean =>
    (item.statusCode != null && APPLIED_COUPON_STATUSES.has(item.statusCode)) ||
    (item.statusCode === 'no_applicable_promotion' &&
        item.valid === true &&
        !!item.code &&
        bonusDiscountLineItems.some(
            (bonus) =>
                bonus.couponCode === item.code && !!bonus.id && !!bonus.promotionId && (bonus.maxBonusItems ?? 0) > 0
        ));

/** Action error code + i18n message key for a non-applied coupon status. */
export interface CouponStatusError {
    code: string;
    /** i18n key (cart namespace) for the shopper-facing message. */
    messageKey: string;
}

/**
 * Map a SCAPI coupon `statusCode` to an action error code + i18n key.
 *
 * Returns `null` when the coupon is actually applied (see
 * {@link APPLIED_COUPON_STATUSES}) — those are successes, not errors.
 *
 * Every non-applied status maps to a 4xx error code: `addCouponToBasket`
 * returned HTTP 200, so a rejected coupon is a client/business outcome, never a
 * server fault. We deliberately avoid `OPERATION_FAILED` here — it's the app's
 * generic 500 fallback (see `httpStatusForErrorCode`), and tagging an expired or
 * redemption-capped coupon as a 500 would inflate server-error monitoring.
 */
export const getCouponStatusError = (statusCode: CouponItem['statusCode']): CouponStatusError | null => {
    switch (statusCode) {
        case 'applied':
        case 'adhoc':
            return null;
        case 'no_applicable_promotion':
        case 'coupon_code_unknown':
        case 'coupon_disabled':
            // Deliberately one message (and one 400) for all three: a code
            // that's valid-but-ineligible, unknown, or disabled. Telling a
            // shopper "not applicable to your cart" only for a *real* code turns
            // the form into an oracle — an attacker can enumerate live coupon
            // codes by which message comes back. Keep the response identical so
            // a guessed code reveals nothing about whether it exists. This is the
            // same key the action returns when SCAPI throws a 4xx outright for a
            // code it rejects (it parks ineligible codes but throws on others),
            // so both rejection paths look identical to the shopper.
            return { code: ErrorCode.INVALID_INPUT, messageKey: 'cart:promoCode.errors.invalidCode' };
        case 'no_active_promotion':
            return { code: ErrorCode.EXPIRED, messageKey: 'cart:promoCode.errors.expiredCode' };
        case 'coupon_already_in_basket':
        case 'coupon_code_already_in_basket':
            return { code: ErrorCode.CONFLICT, messageKey: 'cart:promoCode.errors.alreadyApplied' };
        case 'coupon_code_already_redeemed':
        case 'redemption_limit_exceeded':
        case 'customer_redemption_limit_exceeded':
        case 'timeframe_redemption_limit_exceeded':
            // Redemption caps hit — a 409 conflict, not a server error.
            return { code: ErrorCode.CONFLICT, messageKey: 'cart:promoCode.errors.generic' };
        default:
            // Unknown/future status: reject as a generic bad request (400), still 4xx.
            return { code: ErrorCode.INVALID_INPUT, messageKey: 'cart:promoCode.errors.generic' };
    }
};
