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

/** Storefront recovery only distinguishes payment failures from everything else. */
export type PlaceOrderFailureReason = 'payment' | 'unknown';

export type PlaceOrderResult =
    | { ok: true; orderNo: string }
    | {
          ok: false;
          reason: PlaceOrderFailureReason;
          orderNo?: string;
          basketRecovered?: boolean;
          paymentMethodId?: string;
      };

const FAILURE_REASONS = new Set<PlaceOrderFailureReason>(['payment', 'unknown']);

/**
 * Normalizes `onPlaceOrder` return values for the storefront.
 * A bare string is success; `null` is an unknown failure (reload basket, keep instruments).
 */
export function normalizePlaceOrderResult(value: string | null | PlaceOrderResult): PlaceOrderResult {
    if (value === null) {
        return { ok: false, reason: 'unknown' };
    }
    if (typeof value === 'string') {
        const orderNo = value.trim();
        if (!orderNo) {
            return { ok: false, reason: 'unknown' };
        }
        return { ok: true, orderNo };
    }
    if (typeof value === 'object' && value !== null && 'ok' in value) {
        if (value.ok === true) {
            const orderNo = typeof value.orderNo === 'string' ? value.orderNo.trim() : '';
            if (!orderNo) {
                return { ok: false, reason: 'unknown' };
            }
            return { ok: true, orderNo };
        }
        if (value.ok === false) {
            const reason = FAILURE_REASONS.has(value.reason) ? value.reason : 'unknown';
            return { ...value, ok: false, reason };
        }
    }
    return { ok: false, reason: 'unknown' };
}
