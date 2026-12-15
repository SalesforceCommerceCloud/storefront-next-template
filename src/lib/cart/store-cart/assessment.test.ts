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
import { describe, it, expect } from 'vitest';
import {
    assessStoreCartItems,
    flattenStoreCartItems,
    isStoreCartAssessmentForBasket,
    type StoreCartAssessment,
    type StoreCartSelection,
} from '@/lib/cart/store-cart/assessment';
import { type InventoryRecord, type ShopperBasketsV2 } from '@/scapi';
type Item = ShopperBasketsV2.schemas['ProductItem'];
const line = (overrides: Partial<Item> = {}): Item => ({
    itemId: 'line',
    productId: 'sku',
    productName: 'Papaya',
    quantity: 1,
    inventoryId: 'B',
    ...overrides,
});
const stock = (overrides: Partial<InventoryRecord> = {}) =>
    new Map([['sku', { id: 'B', stockLevel: 10, ats: 10, orderable: true, ...overrides }]]);

describe('current-store inventory assessment', () => {
    it('requires the active inventory even when the previous store has stock', () => {
        const result = assessStoreCartItems([line({ inventoryId: 'A' })], 'B', stock());
        expect(result.lines[0].status).toBe('needs-inventory-update');
        expect(result.inventoryReady).toBe(false);
        expect(assessStoreCartItems([line({ inventoryId: 'A' })], 'B', new Map()).lines[0].status).toBe('unavailable');
    });
    it.each([30, 80])('preserves identity/options for %i retained lines', (count) => {
        const items = Array.from({ length: count }, (_, i) =>
            line({
                itemId: `l-${i}`,
                productId: `sku-${i}`,
                optionItems: [{ optionId: 'size', optionValueId: 'large' }],
            })
        );
        const records = new Map(
            items.map((item) => [String(item.productId), { id: 'B', orderable: true, stockLevel: 2, ats: 2 }])
        );
        const result = assessStoreCartItems(items, 'B', records);
        expect(result.inventoryReady).toBe(true);
        expect(result.lines).toHaveLength(count);
        expect(result.lines[0].options).toEqual([{ optionId: 'size', value: 'large' }]);
    });
    it('combines duplicate variant demand across different options without allocating scarce units', () => {
        const items = [
            line({ itemId: 'one', quantity: 2 }),
            line({ itemId: 'two', quantity: 2, optionItems: [{ optionId: 'wrap', optionValueId: 'yes' }] }),
        ];
        const result = assessStoreCartItems(items, 'B', stock({ stockLevel: 3, ats: 3 }));
        expect(result.lines.map((item) => item.status)).toEqual(['insufficient-quantity', 'insufficient-quantity']);
        expect(result.lines.map((item) => item.skuQuantity)).toEqual([4, 4]);
        expect(result.lines.map((item) => item.availableQuantity)).toEqual([3, 3]);
    });
    it('uses exact fractional demand instead of binary addition', () => {
        expect(
            assessStoreCartItems(
                [line({ itemId: 'one', quantity: 0.1 }), line({ itemId: 'two', quantity: 0.2 })],
                'B',
                stock({ stockLevel: 0.3, ats: 0.3 })
            ).inventoryReady
        ).toBe(true);
    });
    it.each([
        { orderable: false },
        { stockLevel: 0 },
        { ats: 0 },
    ])('marks native non-orderability/zero stock unavailable: %j', (record) => {
        expect(assessStoreCartItems([line()], 'B', stock(record)).lines[0].status).toBe('unavailable');
    });
    it.each([
        { stockLevel: NaN },
        { stockLevel: -1 },
        { ats: Infinity },
        { id: 'A' },
    ])('keeps malformed stock unverified: %j', (record) => {
        const result = assessStoreCartItems([line()], 'B', stock(record));
        expect(result.status).toBe('unverified');
        expect(result.inventoryReady).toBe(false);
    });
    it('does not use a master SKU record for a variant', () => {
        expect(assessStoreCartItems([line({ productId: 'variant' })], 'B', stock()).lines[0].status).toBe(
            'unavailable'
        );
    });
    it('checks native components and shares their extended demand with loose items', () => {
        const bundle = line({
            quantity: 2,
            bundledProductItems: [{ itemId: 'ingredient', productId: 'child', quantity: 4 }],
        });
        const loose = line({ itemId: 'loose', productId: 'child', quantity: 2 });
        const records = stock();
        records.set('child', { id: 'B', orderable: true, stockLevel: 5, ats: 5 });
        const result = assessStoreCartItems([bundle, loose], 'B', records);
        expect(flattenStoreCartItems([bundle, loose]).map((item) => item.quantity)).toEqual([2, 4, 2]);
        expect(result.lines.map((item) => item.status)).toEqual(['insufficient-quantity', 'insufficient-quantity']);
        expect(result.lines[0].components?.[0].skuQuantity).toBe(6);
        expect(result.lines[0].components?.[0].quantity).toBe(4);
        expect(result.lines[0].availableQuantity).toBeUndefined();
        records.set('child', { id: 'B', orderable: true, stockLevel: 6, ats: 6 });
        expect(assessStoreCartItems([bundle, loose], 'B', records).inventoryReady).toBe(true);
    });
    it('keeps healthy ordinary lines independent of an unavailable recipe ingredient', () => {
        const result = assessStoreCartItems(
            [line({ bundledProductItems: [{ productId: 'child', quantity: 2 }] }), line({ itemId: 'loose' })],
            'B',
            stock()
        );
        expect(result.lines.map((item) => item.status)).toEqual(['unavailable', 'available']);
        expect(result.inventoryReady).toBe(false);
    });
    it('supports inventory-less native parents only when every component has verified stock and assignment', () => {
        const bundle = line({
            inventoryId: undefined,
            bundledProductItems: [{ productId: 'child', quantity: 2, inventoryId: 'B' }],
        });
        const records = new Map([['child', { id: 'B', orderable: true, stockLevel: 3, ats: 3 }]]);
        expect(assessStoreCartItems([bundle], 'B', records).inventoryReady).toBe(true);
        expect(assessStoreCartItems([{ ...bundle, inventoryId: 'A' }], 'B', records).inventoryReady).toBe(false);
        expect(assessStoreCartItems([{ ...bundle, inventoryId: 'A' }], 'B', records).lines[0].status).toBe(
            'needs-inventory-update'
        );
        expect(assessStoreCartItems([bundle], 'B', new Map()).lines[0].status).toBe('unavailable');
    });
    it('includes repeated ingredients from separate recipes and native parent stock constraints', () => {
        const children = [{ productId: 'child', quantity: 2 }];
        const records = stock({ stockLevel: 1 });
        records.set('child', { id: 'B', orderable: true, stockLevel: 3, ats: 3 });
        const result = assessStoreCartItems(
            [line({ bundledProductItems: children }), line({ itemId: 'recipe-2', bundledProductItems: children })],
            'B',
            records
        );
        expect(result.lines.every((item) => item.status === 'insufficient-quantity')).toBe(true);
        expect(result.lines[0].components?.[0].skuQuantity).toBe(4);
    });
    it('detects explicit old child assignments and malformed component stock', () => {
        const bundle = line({ bundledProductItems: [{ productId: 'child', quantity: 2, inventoryId: 'A' }] });
        const records = stock();
        records.set('child', { id: 'B', orderable: true, stockLevel: 3, ats: 3 });
        expect(assessStoreCartItems([bundle], 'B', records).lines[0].status).toBe('needs-inventory-update');
        records.set('child', { id: 'A', orderable: true, stockLevel: 3, ats: 3 });
        expect(assessStoreCartItems([bundle], 'B', records).lines[0].status).toBe('unverified');
    });
    it('binds visible assessments to exact nested identities, quantities, options and assignments', () => {
        const bundle = line({
            bundledProductItems: [
                {
                    itemId: 'ingredient',
                    productId: 'child',
                    quantity: 2,
                    optionItems: [{ optionId: 'size', optionValueId: 'large' }],
                },
            ],
        });
        const records = stock();
        records.set('child', { id: 'B', orderable: true, stockLevel: 3, ats: 3 });
        const selection = {
            siteId: 'site',
            storeId: 'B',
            inventoryId: 'B',
            fulfillmentMode: 'pickup' as const,
            contextRevision: 'rev',
        };
        const assessment = {
            ...assessStoreCartItems([bundle], 'B', records),
            selection,
            basketId: 'basket',
            assessmentId: 'assessment',
            observedAt: 0,
        };
        expect(
            isStoreCartAssessmentForBasket(assessment, { basketId: 'basket', productItems: [bundle] }, selection)
        ).toBe(true);
        for (const change of [{ quantity: 3 }, { itemId: 'other' }, { inventoryId: 'A' }, { optionItems: [] }]) {
            const modified = { ...bundle, bundledProductItems: [{ ...bundle.bundledProductItems?.[0], ...change }] };
            expect(
                isStoreCartAssessmentForBasket(assessment, { basketId: 'basket', productItems: [modified] }, selection)
            ).toBe(false);
        }
    });
    it.each([0, -1, NaN, Infinity])('rejects invalid quantities %s', (quantity) => {
        expect(() => assessStoreCartItems([line({ quantity })], 'B', stock())).toThrow('STORE_CART_UNVERIFIED');
    });
    it('rejects ambiguous item identity and never projects customer/payment details', () => {
        expect(() => assessStoreCartItems([line(), line()], 'B', stock())).toThrow('STORE_CART_UNVERIFIED');
        const result = assessStoreCartItems([line({ c_private: 'private-value', price: 99 })], 'B', stock());
        expect(JSON.stringify(result)).not.toContain('private-value');
        expect(JSON.stringify(result)).not.toContain('99');
    });
});

describe('visible basket assessment association', () => {
    const selection: StoreCartSelection = {
        siteId: 'site',
        storeId: 'store-B',
        inventoryId: 'B',
        fulfillmentMode: 'pickup',
        contextRevision: 'context-B',
    };
    const fixture = (count = 1) => {
        const items = Array.from({ length: count }, (_, index) =>
            line({
                itemId: `line-${index}`,
                optionItems: [
                    { optionId: 'size', optionValueId: 'large' },
                    { optionId: 'wrap', optionValueId: 'yes' },
                ],
            })
        );
        const basket = { basketId: 'basket', productItems: items };
        const assessment: StoreCartAssessment = {
            ...assessStoreCartItems(items, 'B', stock({ stockLevel: 100, ats: 100 })),
            selection,
            basketId: 'basket',
            assessmentId: 'assessment',
            observedAt: 1,
        };
        return { basket, assessment };
    };
    it.each([30, 80])('associates all %i lines by item identity rather than ordering', (count) => {
        const { basket, assessment } = fixture(count);
        assessment.lines.reverse();
        assessment.lines[0].options.reverse();
        expect(isStoreCartAssessmentForBasket(assessment, basket, selection)).toBe(true);
    });
    it.each([
        'siteId',
        'storeId',
        'inventoryId',
        'contextRevision',
        'fulfillmentMode',
    ] as const)('rejects another %s scope', (key) => {
        const { basket, assessment } = fixture();
        expect(isStoreCartAssessmentForBasket(assessment, basket, { ...selection, [key]: 'other' })).toBe(false);
    });
    it.each([
        { itemId: 'other' },
        { productId: 'other-variant' },
        { quantity: 2 },
        { inventoryId: 'A' },
        { optionItems: [{ optionId: 'wrap', optionValueId: 'no' }] },
    ])('rejects changed native identity/demand/assignment: %j', (change) => {
        const { basket, assessment } = fixture();
        Object.assign(basket.productItems[0], change);
        expect(isStoreCartAssessmentForBasket(assessment, basket, selection)).toBe(false);
    });
    it('rejects incomplete, duplicated and malformed assessment lines instead of reviving readiness', () => {
        for (const mutate of [
            (value: StoreCartAssessment) => value.lines.pop(),
            (value: StoreCartAssessment) => {
                value.lines[1].itemId = value.lines[0].itemId;
            },
            (value: StoreCartAssessment) => {
                value.inventoryReady = false;
            },
            (value: StoreCartAssessment) => {
                value.basketId = 'other';
            },
            (value: StoreCartAssessment) => {
                value.lines[0] = null as never;
            },
            (value: StoreCartAssessment) => {
                value.lines[0].options = [null as never];
            },
        ]) {
            const { basket, assessment } = fixture(2);
            mutate(assessment);
            expect(isStoreCartAssessmentForBasket(assessment, basket, selection)).toBe(false);
        }
    });
});
