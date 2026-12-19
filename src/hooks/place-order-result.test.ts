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
import { normalizePlaceOrderResult, type PlaceOrderFailureReason } from './place-order-result';

describe('normalizePlaceOrderResult', () => {
    it('maps a string to a successful result', () => {
        expect(normalizePlaceOrderResult('ORD-1')).toEqual({ ok: true, orderNo: 'ORD-1' });
    });

    it('maps null to an unknown failure', () => {
        expect(normalizePlaceOrderResult(null)).toEqual({ ok: false, reason: 'unknown' });
    });

    it('maps a blank string to an unknown failure', () => {
        expect(normalizePlaceOrderResult('   ')).toEqual({ ok: false, reason: 'unknown' });
    });

    it('passes through a structured success', () => {
        expect(normalizePlaceOrderResult({ ok: true, orderNo: 'ORD-2' })).toEqual({
            ok: true,
            orderNo: 'ORD-2',
        });
    });

    it('maps structured success without an orderNo to unknown failure', () => {
        expect(normalizePlaceOrderResult({ ok: true, orderNo: '' })).toEqual({
            ok: false,
            reason: 'unknown',
        });
    });

    it('passes through a structured payment failure', () => {
        expect(
            normalizePlaceOrderResult({
                ok: false,
                reason: 'payment',
                orderNo: 'ORD-3',
                basketRecovered: true,
                paymentMethodId: 'Salesforce Payments',
            })
        ).toEqual({
            ok: false,
            reason: 'payment',
            orderNo: 'ORD-3',
            basketRecovered: true,
            paymentMethodId: 'Salesforce Payments',
        });
    });

    it('passes through a structured unknown failure', () => {
        expect(
            normalizePlaceOrderResult({
                ok: false,
                reason: 'unknown',
                basketRecovered: true,
            })
        ).toEqual({ ok: false, reason: 'unknown', basketRecovered: true });
    });

    it('coerces an unrecognized failure reason to unknown', () => {
        expect(
            normalizePlaceOrderResult({
                ok: false,
                reason: 'inventory' as PlaceOrderFailureReason,
            })
        ).toEqual({ ok: false, reason: 'unknown' });
    });
});
