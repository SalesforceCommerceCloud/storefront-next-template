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

import { beforeEach, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { createActionArgs } from '@/lib/test-utils';
import { action } from './action.basket-payment-selection';
const mocks = vi.hoisted(() => ({ remove: vi.fn(), update: vi.fn() }));
vi.mock('@/lib/payment/remove-basket-payment.server', () => ({
    removeBasketPaymentSelection: mocks.remove,
    BasketPaymentSelectionError: class extends Error {},
}));
vi.mock('@/middlewares/basket.server', () => ({ updateBasketResource: mocks.update }));
beforeEach(() => {
    vi.clearAllMocks();
    mocks.remove.mockResolvedValue({ removed: false, version: 'a'.repeat(64) });
});
function request(body: URLSearchParams, origin = 'https://shop.example') {
    const paymentRequest = new Request('https://shop.example/action/basket-payment-selection', {
        method: 'POST',
        headers: { Origin: origin },
        body,
    });
    return action(
        createActionArgs(paymentRequest, new RouterContextProvider(), { pattern: '/action/basket-payment-selection' })
    );
}

it.each([
    new URLSearchParams({ intent: 'remove', reviewedVersion: 'a'.repeat(64) }),
    new URLSearchParams({ intent: 'remove', reviewedVersion: 'a'.repeat(64), acknowledge: 'false' }),
    new URLSearchParams({ intent: 'review', paymentInstrumentId: 'injected' }),
    new URLSearchParams([
        ['intent', 'review'],
        ['intent', 'remove'],
    ]),
])('rejects missing consent, duplicates and untrusted write plans', async (body) => {
    const response = await request(body);
    expect(response.init?.status).toBe(400);
    expect(mocks.remove).not.toHaveBeenCalled();
});
it('rejects cross-origin requests before reading a basket', async () => {
    const response = await request(new URLSearchParams({ intent: 'review' }), 'https://attacker.example');
    expect(response.init?.status).toBe(403);
    expect(mocks.remove).not.toHaveBeenCalled();
});
it('reviews read-only and updates the resource only after verified removal', async () => {
    await request(new URLSearchParams({ intent: 'review' }));
    expect(mocks.update).not.toHaveBeenCalled();
    mocks.remove.mockResolvedValue({ version: 'a'.repeat(64), removed: true, basket: { basketId: 'owned' } });
    await request(new URLSearchParams({ intent: 'remove', reviewedVersion: 'a'.repeat(64), acknowledge: 'true' }));
    expect(mocks.update).toHaveBeenCalledTimes(1);
});

it('rejects a forged forwarded host before payment inspection', async () => {
    const response = await action(
        createActionArgs(
            new Request('https://shop.example/action/basket-payment-selection', {
                method: 'POST',
                headers: { Origin: 'https://attacker.example', 'X-Forwarded-Host': 'attacker.example' },
                body: new URLSearchParams({ intent: 'review' }),
            }),
            new RouterContextProvider(),
            { pattern: '/action/basket-payment-selection' }
        )
    );
    expect(response.init?.status).toBe(403);
    expect(mocks.remove).not.toHaveBeenCalled();
});
