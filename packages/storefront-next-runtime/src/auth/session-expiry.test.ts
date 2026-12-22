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
import { describe, expect, it } from 'vitest';
import { getSessionExpiredReturn } from './session-expiry';

describe('getSessionExpiredReturn', () => {
    it.each(['GET', 'HEAD'])('retains the requested pathname for %s without its query', (method) => {
        const request = new Request('https://shop.example/global/en-US/search?q=shirt', { method });

        expect(getSessionExpiredReturn(request)).toEqual({ path: '/global/en-US/search', status: 307 });
    });

    it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('returns %s to the root with a document GET', (method) => {
        const request = new Request('https://shop.example/global/en-US/action/cart-item-add', { method });

        expect(getSessionExpiredReturn(request)).toEqual({ path: '/', status: 303 });
    });

    it('does not infer read-only behavior from a document route when the method is POST', () => {
        const request = new Request('https://shop.example/global/en-US/checkout', { method: 'POST' });

        expect(getSessionExpiredReturn(request)).toEqual({ path: '/', status: 303 });
    });

    it.each(['GET', 'POST'])('uses an explicit validated document destination with 303 for %s', (method) => {
        const request = new Request('https://shop.example/resource/auth-recovery', { method });

        expect(getSessionExpiredReturn(request, { returnTo: '/global/en-US/cart?coupon=fall' })).toEqual({
            path: '/global/en-US/cart?coupon=fall',
            status: 303,
        });
    });

    it('treats a null destination as absent', () => {
        const request = new Request('https://shop.example/account');

        expect(getSessionExpiredReturn(request, { returnTo: null })).toEqual({ path: '/account', status: 307 });
    });
});
