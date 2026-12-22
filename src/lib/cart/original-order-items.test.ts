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
import { parseOriginalLineSelector, selectOriginalOrderLine, hasGuestReorderFields } from './original-order-items';
describe('original native line identity trust boundary', () => {
    it.each([
        'null',
        '[]',
        '{}',
        '{"productId":1}',
        '{"productId":""}',
        '{"productId":"p","itemId":null}',
        '{"productId":"p","optionItems":null}',
        '{"productId":"p","optionItems":[{"optionId":"cut","optionValueId":"a"},{"optionId":"cut","optionValueId":"b"}]}',
    ])('rejects malformed or ambiguous selector %s', (raw) => {
        expect(parseOriginalLineSelector(raw)).toBeUndefined();
    });
    it('treats omitted and empty native option sets equally', () => {
        const original = { itemId: 'native', productId: 'p', quantity: 0.5 };
        expect(selectOriginalOrderLine([original], { productId: 'p', optionItems: [] })).toBe(original);
    });
    it('does not choose a duplicate source native ID even with a matching product', () => {
        expect(
            selectOriginalOrderLine(
                [
                    { itemId: 'same', productId: 'p' },
                    { itemId: 'same', productId: 'p' },
                ],
                { itemId: 'same', productId: 'p' }
            )
        ).toBeUndefined();
    });
    it('does not join by shipment IDs from different systems or choose the first duplicate product', () => {
        expect(
            selectOriginalOrderLine(
                [
                    { itemId: 'a', productId: 'p', shipmentId: 'B2C-A' },
                    { itemId: 'b', productId: 'p', shipmentId: 'B2C-B' },
                ],
                { itemId: 'CORE', productId: 'p' }
            )
        ).toBeUndefined();
    });
});

it('ignores same-SKU bonus awards for fallback while preserving exact-ID bonus rejection', () => {
    const paid = { itemId: 'paid', productId: 'p', quantity: 0.5 };
    const bonus = { itemId: 'bonus', productId: 'p', quantity: 1, bonusProductLineItem: true };
    expect(selectOriginalOrderLine([paid, bonus], { itemId: 'enriched', productId: 'p' })).toBe(paid);
    expect(selectOriginalOrderLine([paid, bonus], { itemId: 'bonus', productId: 'p' })).toBe(bonus);
    expect(selectOriginalOrderLine([paid, bonus], { itemId: 'bonus', productId: 'different' })).toBeUndefined();
});

it('gates guest repeat against every field disclosed by its new basket', () => {
    expect(hasGuestReorderFields(['productItems'])).toBe(true);
    expect(hasGuestReorderFields(['productItems.productId', 'productItems.quantity'])).toBe(false);
    expect(hasGuestReorderFields([])).toBe(false);
});
