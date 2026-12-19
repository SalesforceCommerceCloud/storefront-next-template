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
import { describe, expect, it } from 'vitest';
import { isFreshMiniCartReview, miniCartReviewScope } from './mini-cart-review-prefetch';

describe('mini-cart review presentation scope', () => {
    const args = ['auth', 'site', 'en-GB', 'GBP', 'context'] as const;
    const scope = miniCartReviewScope(...args);
    const entry = { scope, issuedAt: 10000, response: { success: false as const, code: 'unverified' } };
    it('accepts only a recent assessment', () => {
        expect(isFreshMiniCartReview(entry, scope, 10000)).toBe(true);
        expect(isFreshMiniCartReview(entry, scope, 15000)).toBe(true);
        for (const now of [9999, 15001]) expect(isFreshMiniCartReview(entry, scope, now)).toBe(false);
        expect(isFreshMiniCartReview({ ...entry, issuedAt: NaN }, scope, 10000)).toBe(false);
        expect(isFreshMiniCartReview(undefined, scope, 10000)).toBe(false);
    });
    it.each([0, 1, 2, 3, 4])('rejects a change to scope field %i', (index) => {
        const changed: string[] = [...args];
        changed[index] = 'different';
        expect(isFreshMiniCartReview(entry, miniCartReviewScope(...changed), 10000)).toBe(false);
    });
});
