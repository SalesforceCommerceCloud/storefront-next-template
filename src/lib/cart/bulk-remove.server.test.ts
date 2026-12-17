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
import { describe, expect, test } from 'vitest';
import {
    BulkRemoveInputError,
    getBulkRemovalItems,
    MAX_BULK_REMOVE_ITEMS,
    parseBulkRemoveItemIds,
} from './bulk-remove.server';

function selection(values: Array<string | File>) {
    const formData = new FormData();
    for (const value of values) formData.append('itemId', value);
    return formData;
}

describe('bulk removal selection', () => {
    test('accepts distinct opaque IDs in their submitted order', () => {
        expect(parseBulkRemoveItemIds(selection(['line-b', 'line-a']))).toEqual(['line-b', 'line-a']);
    });

    test.each(
        [[], [''], [' line'], ['line '], ['line\nother'], ['line', 'line'], ['x'.repeat(257)]].map((values) => ({
            values,
        }))
    )('rejects malformed or ambiguous selection $values', ({ values }) =>
        expect(() => parseBulkRemoveItemIds(selection(values))).toThrow(BulkRemoveInputError));

    test('rejects file values instead of coercing them to strings', () => {
        expect(() => parseBulkRemoveItemIds(selection([new File(['line'], 'selection.txt')]))).toThrow(
            BulkRemoveInputError
        );
    });

    test('bounds the count before building a mutation payload', () => {
        const values = Array.from({ length: MAX_BULK_REMOVE_ITEMS + 1 }, (_, index) => `line-${index}`);
        expect(() => parseBulkRemoveItemIds(selection(values))).toThrow(BulkRemoveInputError);
    });

    test('supports more than eighty lines in one payload', () => {
        const ids = Array.from({ length: 90 }, (_, index) => `line-${index}`);
        const basket = { productItems: ids.map((itemId) => ({ itemId, quantity: 0.25 })) };
        expect(getBulkRemovalItems(basket, parseBulkRemoveItemIds(selection(ids)))).toHaveLength(90);
    });

    test('allows a top-level bundle but rejects its child and foreign or stale IDs', () => {
        const basket = {
            productItems: [{ itemId: 'bundle', bundledProductItems: [{ itemId: 'child' }] }, { itemId: 'ordinary' }],
        };
        expect(getBulkRemovalItems(basket, ['bundle'])).toEqual([{ itemId: 'bundle', quantity: 0 }]);
        for (const id of ['child', 'foreign', 'stale']) {
            expect(() => getBulkRemovalItems(basket, ['ordinary', id])).toThrow(BulkRemoveInputError);
        }
    });

    test('does not reconstruct or mutate measured amounts, gifts or bonus metadata', () => {
        const basket = {
            productItems: [
                { itemId: 'weight', productId: 'apples', quantity: 0.75, gift: true, giftMessage: 'For you' },
                { itemId: 'bonus', quantity: 1, bonusProductLineItem: true, bonusDiscountLineItemId: 'choice' },
            ],
            bonusDiscountLineItems: [{ id: 'choice', bonusProducts: [{ productId: 'bonus-product' }] }],
        };
        const before = structuredClone(basket);
        expect(getBulkRemovalItems(basket, ['weight', 'bonus'])).toEqual([
            { itemId: 'weight', quantity: 0 },
            { itemId: 'bonus', quantity: 0 },
        ]);
        expect(basket).toEqual(before);
    });

    test('rejects automatic gifts but permits purchased and shopper-selected bonus lines', () => {
        const basket = {
            productItems: [
                { itemId: 'purchased' },
                { itemId: 'auto', bonusProductLineItem: true },
                { itemId: 'choice', bonusProductLineItem: true, bonusDiscountLineItemId: 'choice-discount' },
            ],
            bonusDiscountLineItems: [{ id: 'choice-discount', bonusProducts: [{ productId: 'chosen' }] }],
        };
        expect(getBulkRemovalItems(basket, ['purchased', 'choice'])).toEqual([
            { itemId: 'purchased', quantity: 0 },
            { itemId: 'choice', quantity: 0 },
        ]);
        expect(() => getBulkRemovalItems(basket, ['purchased', 'auto'])).toThrow(BulkRemoveInputError);
    });

    test('fails closed on a malformed basket with duplicate top-level IDs', () => {
        expect(() => getBulkRemovalItems({ productItems: [{ itemId: 'same' }, { itemId: 'same' }] }, ['same'])).toThrow(
            BulkRemoveInputError
        );
    });
});
