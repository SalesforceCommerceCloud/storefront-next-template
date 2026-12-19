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
import { it, expect } from 'vitest';
import { fitsReplacementQuantity } from './substitute-quantity';
it('rejects fractional pieces even when native increments allow fractions', () => {
    expect(fitsReplacementQuantity(1.5, { unit: 'piece', minOrderQuantity: 0.5, stepQuantity: 0.5 })).toBe(false);
    expect(fitsReplacementQuantity(2, { unit: 'piece', minOrderQuantity: 0.5, stepQuantity: 0.5 })).toBe(true);
});
it('keeps authored weighted decimal quantities on their native grid', () => {
    expect(fitsReplacementQuantity(0.3, { unit: 'kg', minOrderQuantity: 0.1, stepQuantity: 0.1 })).toBe(true);
    expect(fitsReplacementQuantity(0.35, { unit: 'kg', minOrderQuantity: 0.1, stepQuantity: 0.1 })).toBe(false);
    expect(fitsReplacementQuantity(1e-7, { unit: 'kg', minOrderQuantity: 1e-8, stepQuantity: 1e-8 })).toBe(false);
});

it.each([
    [0.3, 0.1, 0.1, true],
    [0.35, 0.1, 0.1, false],
    [2, 1, 0.5, true],
    [0.5, 1, 1, false],
    [0, 1, 1, false],
    [1, 1, 0, false],
    [1e-7, 1e-8, 1e-8, false],
    [Infinity, 1, 1, false],
])('checks quantity %s/min %s/step %s exactly', (quantity, min, step, expected) => {
    expect(
        fitsReplacementQuantity(Number(quantity), { minOrderQuantity: Number(min), stepQuantity: Number(step) })
    ).toBe(expected);
});
