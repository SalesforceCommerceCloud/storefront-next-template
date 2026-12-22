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
import {
    getNextQuantity,
    getQuantityRules,
    getNativeQuantityRules,
    isValidQuantity,
    normalizeQuantity,
} from './quantity';
import { MAX_LINE_QUANTITY } from '@/lib/product/quantity-limit';

describe('native product quantities', () => {
    it('preserves ordinary integer defaults and the API maximum', () => {
        const rules = getQuantityRules();
        expect(rules).toEqual({ min: 1, step: 1, max: MAX_LINE_QUANTITY });
        expect(isValidQuantity(1, rules)).toBe(true);
        expect(isValidQuantity(0.5, rules)).toBe(false);
        expect(isValidQuantity(MAX_LINE_QUANTITY + 1, rules)).toBe(false);
        for (const value of [NaN, Infinity, -Infinity, 0, -1]) expect(isValidQuantity(value, rules)).toBe(false);
    });
    it('supports kg and lb fractional grids without floating point accumulation', () => {
        const kg = getQuantityRules({ minOrderQuantity: 0.1, stepQuantity: 0.1 });
        const lb = getQuantityRules({ minOrderQuantity: 0.25, stepQuantity: 0.25 });
        expect(isValidQuantity(0.5, kg)).toBe(true);
        expect(isValidQuantity(0.55, kg)).toBe(false);
        expect(isValidQuantity(0.75, lb)).toBe(true);
        expect(isValidQuantity(0.6, lb)).toBe(false);
        expect(getNextQuantity(0.2, kg, 1)).toBe(0.3);
        expect(getNextQuantity(0.3, kg, -1)).toBe(0.2);
        expect(getNextQuantity(0.5, lb, 1)).toBe(0.75);
    });
    it('anchors the grid to the minimum instead of zero', () => {
        const rules = getQuantityRules({ minOrderQuantity: 2, stepQuantity: 2.5 });
        expect([2, 4.5, 7].every((value) => isValidQuantity(value, rules))).toBe(true);
        expect(isValidQuantity(5, rules)).toBe(false);
    });
    it('never increments above a stock limit that is between valid steps', () => {
        const rules = getQuantityRules({ minOrderQuantity: 0.1, stepQuantity: 0.1 }, 0.55);
        expect(getNextQuantity(0.5, rules, 1)).toBe(0.5);
        expect(normalizeQuantity(1, rules)).toBe(0.5);
    });
    it('uses zero only for an explicit removal action', () => {
        const rules = getQuantityRules({ minOrderQuantity: 0.25, stepQuantity: 0.25 });
        expect(getNextQuantity(0.25, rules, -1)).toBe(0.25);
        expect(getNextQuantity(0.25, rules, -1, true)).toBe(0);
        expect(getNextQuantity(0, rules, 1)).toBe(0.25);
    });
    it('respects the API minimum without moving off the native grid', () => {
        const rules = getQuantityRules({ minOrderQuantity: 0.005, stepQuantity: 0.01 });
        expect(rules.min).toBe(0.015);
        expect(isValidQuantity(0.005, rules)).toBe(false);
        expect(isValidQuantity(0.015, rules)).toBe(true);
    });
});

describe('native whole-piece grid intersection', () => {
    it('restricts a fractional native grid to whole pieces without changing its anchor', () => {
        const rules = getQuantityRules({ unit: 'piece', minOrderQuantity: 0.5, stepQuantity: 0.5 });
        expect(rules).toEqual({ min: 1, step: 1, max: MAX_LINE_QUANTITY });
        expect(isValidQuantity(1.5, rules)).toBe(false);
        expect(getNextQuantity(1, rules, 1)).toBe(2);
    });
    it('retains sparse valid whole counts and rejects a grid with none', () => {
        expect(getQuantityRules({ unit: 'pcs', minOrderQuantity: 1.5, stepQuantity: 1.5 })).toEqual({
            min: 3,
            step: 3,
            max: MAX_LINE_QUANTITY,
        });
        const unavailable = getQuantityRules({ unit: 'piece', minOrderQuantity: 0.3, stepQuantity: 0.2 });
        expect(unavailable.max).toBeLessThan(unavailable.min);
        expect(isValidQuantity(unavailable.min, unavailable)).toBe(false);
    });
    it('keeps fractional weight and fixed-pack native grids unchanged', () => {
        for (const unit of ['kg', 'g', 'lb', 'ea']) {
            const rules = getQuantityRules({ unit, minOrderQuantity: 0.5, stepQuantity: 0.5 });
            expect(isValidQuantity(1.5, rules)).toBe(true);
        }
    });
});

it.each([
    'kg',
    'g',
    'lb',
    'oz',
    'piece',
    'pcs',
])('does not invent missing or invalid purchasing rules for %s', (unit) => {
    for (const invalid of [undefined, 0, -1, NaN, Infinity]) {
        for (const product of [
            { unit, minOrderQuantity: invalid, stepQuantity: 1 },
            { unit, minOrderQuantity: 1, stepQuantity: invalid },
        ]) {
            const rules = getNativeQuantityRules(product);
            expect(isValidQuantity(1, rules)).toBe(false);
            expect(rules.max).toBe(0);
        }
    }
});

it.each([
    'kg',
    'g',
    'lb',
    'oz',
    'piece',
    'pcs',
])('keeps ordinary %s product defaults without authored limits', (unit) => {
    expect(getQuantityRules({ unit })).toEqual({ min: 1, step: 1, max: MAX_LINE_QUANTITY });
});
it('does not turn unavailable rules into an implicit removal', () => {
    for (const rules of [
        { min: 0, step: 0, max: 0 },
        { min: 1, step: 1, max: 0 },
    ]) {
        expect(getNextQuantity(2, rules, -1, true)).toBe(2);
    }
});
