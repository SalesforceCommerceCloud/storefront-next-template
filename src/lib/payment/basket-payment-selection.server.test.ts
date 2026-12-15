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
import { expect, it } from 'vitest';
import { getResettableCardInstrument } from '@/lib/payment/basket-payment-selection.server';
const card = {
    paymentInstrumentId: 'owned-card',
    paymentMethodId: 'CREDIT_CARD',
    amount: 20,
    paymentCard: {
        maskedNumber: '************1111',
        cardType: 'Visa',
        expirationMonth: 12,
        expirationYear: 2030,
        creditCardExpired: false,
        numberLastDigits: '1111',
    },
};
const methods = [{ id: 'CREDIT_CARD', paymentProcessorId: 'BASIC_CREDIT' }];
const policy = { CREDIT_CARD: 'BASIC_CREDIT' };
it('accepts only a single masked card under an explicit trusted method/processor policy', () => {
    expect(getResettableCardInstrument([card], methods, policy)).toEqual(card);
    expect(getResettableCardInstrument([card], methods, {})).toBeNull();
    expect(getResettableCardInstrument([card], [{ ...methods[0], paymentProcessorId: 'PSP' }], policy)).toBeNull();
});
it.each([
    { paymentReference: {} },
    { authorizationStatus: {} },
    { paymentDetails: {} },
    { c_provider: 'unknown' },
    { giftCard: {} },
    { paymentMethodId: 'PAYPAL' },
    { amount: NaN },
])('rejects active, provider-owned and unknown payment metadata %j', (extra) => {
    expect(getResettableCardInstrument([{ ...card, ...extra }], methods, policy)).toBeNull();
});
it('rejects split tender, unmasked PAN data and opaque card tokens', () => {
    expect(getResettableCardInstrument([card, card], methods, policy)).toBeNull();
    expect(
        getResettableCardInstrument(
            [{ ...card, paymentCard: { ...card.paymentCard, maskedNumber: '4111111111111111' } }],
            methods,
            policy
        )
    ).toBeNull();
    expect(
        getResettableCardInstrument(
            [{ ...card, paymentCard: { ...card.paymentCard, creditCardToken: 'provider' } }],
            methods,
            policy
        )
    ).toBeNull();
});
