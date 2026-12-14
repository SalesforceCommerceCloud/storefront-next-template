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

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RouterContextProvider } from 'react-router';
import { removePaymentInstrumentFromBasket } from '@/lib/api/basket.server';
import { removePrimaryPaymentInstruments } from './remove-primary-payment-instruments.server';

vi.mock('@/lib/api/basket.server', () => ({
    removePaymentInstrumentFromBasket: vi.fn(),
}));

const mockRemove = vi.mocked(removePaymentInstrumentFromBasket);
const ctx = {} as RouterContextProvider;

describe('removePrimaryPaymentInstruments', () => {
    beforeEach(() => {
        mockRemove.mockReset();
    });

    it('removes only Salesforce Payments and keeps every other method', async () => {
        const afterSfp = {
            basketId: 'b-1',
            paymentInstruments: [
                { paymentInstrumentId: 'gc-1', paymentMethodId: 'COMMERCE_APP_GIFT_CARD' },
                { paymentInstrumentId: 'cc-1', paymentMethodId: 'CREDIT_CARD' },
            ],
        };
        mockRemove.mockResolvedValueOnce(afterSfp as never);

        const result = await removePrimaryPaymentInstruments(ctx, {
            basketId: 'b-1',
            paymentInstruments: [
                { paymentInstrumentId: 'gc-1', paymentMethodId: 'COMMERCE_APP_GIFT_CARD' },
                { paymentInstrumentId: 'sfp-1', paymentMethodId: 'Salesforce Payments' },
                { paymentInstrumentId: 'cc-1', paymentMethodId: 'CREDIT_CARD' },
            ],
        });

        expect(mockRemove).toHaveBeenCalledTimes(1);
        expect(mockRemove).toHaveBeenCalledWith(ctx, 'b-1', 'sfp-1');
        expect(result).toEqual(afterSfp);
    });

    it('targets only the failed primary when paymentMethodId is set', async () => {
        mockRemove.mockResolvedValue({
            basketId: 'b-1',
            paymentInstruments: [{ paymentInstrumentId: 'gc-1', paymentMethodId: 'COMMERCE_APP_GIFT_CARD' }],
        } as never);

        await removePrimaryPaymentInstruments(
            ctx,
            {
                basketId: 'b-1',
                paymentInstruments: [
                    { paymentInstrumentId: 'gc-1', paymentMethodId: 'COMMERCE_APP_GIFT_CARD' },
                    { paymentInstrumentId: 'sfp-1', paymentMethodId: 'Salesforce Payments' },
                    { paymentInstrumentId: 'cc-1', paymentMethodId: 'CREDIT_CARD' },
                ],
            },
            { paymentMethodId: 'Salesforce Payments' }
        );

        expect(mockRemove).toHaveBeenCalledTimes(1);
        expect(mockRemove).toHaveBeenCalledWith(ctx, 'b-1', 'sfp-1');
    });

    it('is a no-op when there is nothing to remove', async () => {
        const basket = {
            basketId: 'b-1',
            paymentInstruments: [{ paymentInstrumentId: 'gc-1', paymentMethodId: 'COMMERCE_APP_GIFT_CARD' }],
        };
        const result = await removePrimaryPaymentInstruments(ctx, basket);
        expect(mockRemove).not.toHaveBeenCalled();
        expect(result).toBe(basket);
    });
});
