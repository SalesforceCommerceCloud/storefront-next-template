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
import type { BadgeDetail } from '@/types/config';
import { projectDegradedProduct } from '@/lib/api/degraded-catalog.server';
import { getProductBadges } from './product-badges';

const badgeDetails: BadgeDetail[] = [
    { propertyName: 'c_onOffer', source: 'promotion', label: 'On Offer', color: 'red', priority: 90 },
    { propertyName: 'c_localInventoryLow', source: 'inventory', label: 'Low Stock', color: 'orange', priority: 80 },
    { propertyName: 'c_storageType', value: 'frozen', label: 'Frozen', color: 'blue', priority: 70 },
    { propertyName: 'c_storageType', value: 'fresh', label: 'Fresh', color: 'green', priority: 60 },
    { propertyName: 'c_isOrganic', label: 'Organic', color: 'green', priority: 50 },
    { propertyName: 'c_isVegan', label: 'Vegan', color: 'purple', priority: 30 },
];

const labels = (product: object, maxBadges = 2) =>
    getProductBadges({ product: product as never, badgeDetails, maxBadges }).badges.map((b) => b.label);

describe('getProductBadges (catalog-backed)', () => {
    test('matches an enum value and only that value', () => {
        expect(labels({ representedProduct: { c_storageType: 'frozen' } })).toEqual(['Frozen']);
        expect(labels({ representedProduct: { c_storageType: 'Fresh' } })).toEqual(['Fresh']);
        expect(labels({ representedProduct: { c_storageType: 'ambient' } })).toEqual([]);
        expect(labels({ representedProduct: { c_storageType: { value: 'fresh' } } })).toEqual(['Fresh']);
    });

    test('reads the customProperties fallback for enums and booleans', () => {
        const product = {
            customProperties: [
                { id: 'c_storageType', value: 'frozen' },
                { id: 'c_isOrganic', value: true },
            ],
        };
        expect(labels(product)).toEqual(['Frozen', 'Organic']);
    });

    test('skips malformed customProperties entries instead of throwing', () => {
        const product = {
            customProperties: [null, 'x', { id: 5, value: true }, { value: true }, { id: 'c_isOrganic', value: true }],
        };
        expect(labels(product)).toEqual(['Organic']);
    });

    test('missing data omits the badge and nothing is inferred', () => {
        expect(labels({ representedProduct: {} })).toEqual([]);
        expect(labels({ representedProduct: { c_isOrganic: false, c_isVegan: undefined } })).toEqual([]);
        expect(labels({})).toEqual([]);
    });

    test('caps at maxBadges with deterministic priority', () => {
        const product = { representedProduct: { c_storageType: 'fresh', c_isOrganic: true, c_isVegan: true } };
        expect(labels(product)).toEqual(['Fresh', 'Organic']);
        expect(labels(product, 3)).toEqual(['Fresh', 'Organic', 'Vegan']);
    });

    test('On Offer needs applicable promotion text; empty or missing promotions omit it', () => {
        expect(labels({ productPromotions: [{ promotionId: 'p', calloutMsg: 'Bananas 10% off' }] })).toEqual([
            'On Offer',
        ]);
        expect(labels({ productPromotions: [{ promotionId: 'p', calloutMsg: '  ' }] })).toEqual([]);
        expect(labels({ productPromotions: [{ promotionId: 'p' }] })).toEqual([]);
        expect(labels({ productPromotions: [] })).toEqual([]);
    });

    test('On Offer outranks the others within the 2-badge cap', () => {
        const product = {
            productPromotions: [{ calloutMsg: '3 for 2' }],
            representedProduct: { c_storageType: 'frozen', c_isOrganic: true },
        };
        expect(labels(product)).toEqual(['On Offer', 'Frozen']);
    });

    test('Low Stock is shown only for an explicit true flag', () => {
        expect(labels({ c_localInventoryLow: true })).toEqual(['Low Stock']);
        expect(labels({ c_localInventoryLow: false })).toEqual([]);
        expect(labels({})).toEqual([]);
    });

    test('legacy c_isSale / c_isOutOfStock behavior is unchanged', () => {
        const legacy: BadgeDetail[] = [
            { propertyName: 'c_isSale', label: 'Sale', color: 'orange', priority: 2 },
            { propertyName: 'c_isOutOfStock', label: 'Out of Stock', color: 'red', priority: 7 },
        ];
        const run = (product: object) =>
            getProductBadges({ product: product as never, badgeDetails: legacy }).badges.map((b) => b.label);
        expect(run({ promotions: [{}] })).toEqual(['Sale']);
        expect(run({ representedProduct: { c_isSale: true } })).toEqual(['Sale']);
        expect(run({ inStock: false })).toEqual(['Out of Stock']);
    });

    test('legacy fallbacks keep config order on ties, whichever way `source` is spelled', () => {
        const hit = { promotions: [{}], representedProduct: { c_isNew: true } };
        const run = (sale: Partial<BadgeDetail>) =>
            getProductBadges({
                product: hit as never,
                badgeDetails: [
                    { propertyName: 'c_isSale', label: 'Sale', color: 'orange', priority: 2, ...sale },
                    { propertyName: 'c_isNew', label: 'New', color: 'green', priority: 2 },
                ],
                maxBadges: 1,
            }).badges.map((b) => b.label);
        expect(run({})).toEqual(['Sale']);
        expect(run({ source: 'attribute' })).toEqual(['Sale']);
    });

    test('malformed promotion data is ignored rather than thrown on', () => {
        const run = (productPromotions: unknown) => labels({ productPromotions });
        expect(run('nope')).toEqual([]);
        expect(run([null, { calloutMsg: 5 }, { calloutMsg: '  ' }])).toEqual([]);
        expect(run([{ calloutMsg: '3 for 2' }])).toEqual(['On Offer']);
    });

    test('a degraded catalog read shows no catalog-backed badges (c_* and promotions are stripped by design)', () => {
        const hit = {
            productId: 'p1',
            productPromotions: [{ calloutMsg: '3 for 2' }],
            c_localInventoryLow: true,
            representedProduct: { id: 'p1', c_storageType: 'frozen', c_isOrganic: true },
        };
        expect(labels(hit, 5)).toEqual(['On Offer', 'Low Stock', 'Frozen', 'Organic']);
        expect(labels(projectDegradedProduct(hit), 5)).toEqual([]);
    });
});
