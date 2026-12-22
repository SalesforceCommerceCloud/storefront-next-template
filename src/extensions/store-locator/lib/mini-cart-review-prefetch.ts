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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import type { CartReviewResponse } from '@/extensions/store-locator/providers/cart-review-context';

/** A short-lived presentation snapshot. Confirmation always performs its own native validation. */
export const MINI_CART_REVIEW_PREFETCH_MAX_AGE_MS = 5_000;
export interface MiniCartReviewPrefetch {
    scope: string;
    issuedAt: number;
    response: CartReviewResponse;
}
/** Non-secret rendering scope; shopper identity and tokens are never serialized here. */
export function miniCartReviewScope(
    authVersion?: string,
    siteId?: string,
    localeId?: string,
    currency?: string,
    contextRevision?: string
): string {
    return JSON.stringify([authVersion, siteId, localeId, currency, contextRevision]);
}
export function isFreshMiniCartReview(
    prefetch: MiniCartReviewPrefetch | undefined,
    scope: string,
    now = Date.now()
): boolean {
    return (
        !!prefetch &&
        prefetch.scope === scope &&
        Number.isFinite(prefetch.issuedAt) &&
        now >= prefetch.issuedAt &&
        now - prefetch.issuedAt <= MINI_CART_REVIEW_PREFETCH_MAX_AGE_MS
    );
}
