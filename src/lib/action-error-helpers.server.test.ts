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
import { describe, test, expect, vi } from 'vitest';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { createActionError, httpStatusForErrorCode } from './action-error-helpers.server';
import { ErrorCode } from '@/lib/error-codes';

describe('httpStatusForErrorCode', () => {
    test.each([
        [ErrorCode.INVALID_INPUT, 400],
        [ErrorCode.REQUIRED_FIELD, 400],
        [ErrorCode.NOT_AUTHENTICATED, 401],
        [ErrorCode.NOT_AUTHORIZED, 403],
        [ErrorCode.NOT_FOUND, 404],
        [ErrorCode.METHOD_NOT_ALLOWED, 405],
        [ErrorCode.CONFLICT, 409],
        [ErrorCode.EXPIRED, 410],
        [ErrorCode.RATE_LIMITED, 429],
        [ErrorCode.SERVICE_UNAVAILABLE, 503],
    ])('maps %s to HTTP %i', (code, status) => {
        expect(httpStatusForErrorCode(code)).toBe(status);
    });

    test('EXPIRED is a 4xx, not a server error', () => {
        // Regression: EXPIRED previously fell through to the 500 default, which
        // misreported expired-coupon business outcomes as server faults.
        expect(httpStatusForErrorCode(ErrorCode.EXPIRED)).toBeLessThan(500);
    });

    test('falls through to 500 for codes without a canonical 1:1 status', () => {
        expect(httpStatusForErrorCode(ErrorCode.OPERATION_FAILED)).toBe(500);
        expect(httpStatusForErrorCode(ErrorCode.UNKNOWN)).toBe(500);
        expect(httpStatusForErrorCode('SOMETHING_UNMAPPED')).toBe(500);
    });
});

vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: () => ({ t: (key: string) => `localized:${key}` }),
}));

describe('shared assignment errors', () => {
    test('keeps the diagnostic cause out of the shopper error response', () => {
        const cause = new Error('Private upstream discovery details');
        const error = Object.assign(new StoreCartError('STORE_CART_UNVERIFIED', 503), { cause });
        expect(error.cause).toBe(cause);
        expect(createActionError({ error })).toEqual({
            code: 'STORE_CART_UNVERIFIED',
            message: 'localized:errors:cart.storeCartUnverified',
        });
    });

    test.each([
        ['STORE_CART_STALE', 409, 'errors:cart.storeCartChanged'],
        ['STORE_CART_UNVERIFIED', 409, 'errors:cart.storeCartUnverified'],
        ['STORE_CART_UNVERIFIED', 503, 'errors:cart.storeCartUnverified'],
        ['STORE_CART_UNVERIFIED', 422, 'errors:cart.storeCartUnverified'],
        ['STORE_CART_NO_BASKET', 404, 'errors:cart.storeCartChanged'],
    ] as const)('localizes %s without exposing an internal code as copy', (code, status, key) => {
        const result = createActionError({ error: new StoreCartError(code, status) });
        expect(result.message).not.toContain('product:inventory.unavailable');
        expect(result).toEqual({
            code,
            message: `localized:${key}`,
        });
    });
});
