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
type Instrument = ShopperBasketsV2.schemas['OrderPaymentInstrument'];
/** Trusted merchant policy: listed processors do not start provider sessions or authorization
 * before order placement, including custom hooks. Missing policy rejects every instrument.
 * Absence of authorization fields alone never establishes an unsubmitted payment.
 * This classifies native basket selections only. It does not cancel a provider session, revoke an
 * authorization or remove a payment; callers own authenticated, fresh-state write validation.
 */
export function getResettableCardInstrument(
    instruments: readonly Instrument[],
    methods: readonly ShopperBasketsV2.schemas['PaymentMethod'][],
    policy: Readonly<Record<string, string>>
): Instrument | null {
    if (instruments.length !== 1) return null;
    const instrument = instruments[0],
        card = instrument.paymentCard;
    const processor = methods.find((method) => method.id === instrument.paymentMethodId)?.paymentProcessorId;
    if (
        !instrument.paymentInstrumentId ||
        !instrument.paymentMethodId ||
        !processor ||
        policy[instrument.paymentMethodId] !== processor ||
        !card ||
        !card.maskedNumber?.includes('*') ||
        !Number.isFinite(instrument.amount) ||
        (instrument.amount ?? -1) < 0 ||
        Object.keys(instrument).some(
            (key) => !['paymentInstrumentId', 'paymentMethodId', 'amount', 'paymentCard'].includes(key)
        ) ||
        Object.keys(card).some(
            (key) =>
                ![
                    'cardType',
                    'holder',
                    'maskedNumber',
                    'expirationMonth',
                    'expirationYear',
                    'valid',
                    'creditCardExpired',
                    'numberLastDigits',
                ].includes(key)
        )
    )
        return null;
    return instrument;
}
