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
import { groupBasketItemsByDepartment } from './group-by-department';

const options = { departmentOrder: ['produce', 'dairy', 'pantry'], otherLabel: 'Autres articles' };
const oatMilk = {
    primaryCategoryId: 'dairy-milk',
    primaryCategory: {
        id: 'dairy-milk',
        name: 'Lait et crème',
        parentCategoryTree: [
            { id: 'dairy', name: 'Produits laitiers' },
            { id: 'dairy-milk', name: 'Lait et crème' },
        ],
    },
};
const apples = { primaryCategory: { id: 'produce', name: 'Fruits et légumes' } };

describe('department grouping', () => {
    test('resolves native leaf ancestry and orders departments instead of basket order', () => {
        const items = [
            { itemId: 'milk', quantity: 2 },
            { itemId: 'apples', quantity: 0.75 },
        ];
        expect(groupBasketItemsByDepartment(items, { milk: oatMilk, apples }, options)).toEqual([
            { id: 'produce', label: 'Fruits et légumes', items: [items[1]] },
            { id: 'dairy', label: 'Produits laitiers', items: [items[0]] },
        ]);
        expect(items[1].quantity).toBe(0.75);
    });

    test('preserves basket line order and duplicate SKUs within their department', () => {
        const items = [
            { itemId: 'a', productId: 'milk' },
            { itemId: 'b', productId: 'milk' },
        ];
        expect(groupBasketItemsByDepartment(items, { a: oatMilk, b: oatMilk }, options)[0].items).toEqual(items);
    });

    test('places missing enrichment, unknown departments and absent line IDs in translated Other last', () => {
        const items = [{ itemId: 'missing' }, { itemId: 'unknown' }, {}, { itemId: 'apples' }];
        const products = { apples, unknown: { primaryCategory: { id: 'unmapped', name: 'Unmapped' } } };
        expect(groupBasketItemsByDepartment(items, products, options)).toEqual([
            { id: 'produce', label: 'Fruits et légumes', items: [items[3]] },
            { id: '__other__', label: 'Autres articles', items: items.slice(0, 3), isFallback: true },
        ]);
    });

    test('does not mistake a leaf primaryCategoryId or an unlocalized ID for a department name', () => {
        expect(
            groupBasketItemsByDepartment([{ itemId: 'milk' }], { milk: { primaryCategoryId: 'dairy-milk' } }, options)
        ).toEqual([{ id: '__other__', label: 'Autres articles', items: [{ itemId: 'milk' }], isFallback: true }]);
    });

    test('returns no empty groups for an empty cart', () => {
        expect(groupBasketItemsByDepartment([], { milk: oatMilk }, options)).toEqual([]);
    });

    test('handles eighty-plus native lines without merging distinct basket entries', () => {
        const items = Array.from({ length: 90 }, (_, index) => ({ itemId: `line-${index}` }));
        const products = Object.fromEntries(items.map((item) => [item.itemId, oatMilk]));
        const groups = groupBasketItemsByDepartment(items, products, options);
        expect(groups).toHaveLength(1);
        expect(groups[0].items).toEqual(items);
    });
});
