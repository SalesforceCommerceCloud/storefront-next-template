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
import { requiresSelectionFromHit } from './quick-add-eligibility';

describe('requiresSelectionFromHit', () => {
    test.each([
        ['master', { productType: { master: true } }],
        ['variant', { productType: { variant: true } }],
        ['set', { productType: { set: true } }],
        ['bundle', { productType: { bundle: true } }],
        ['option', { productType: { option: true } }],
        ['variation attributes', { productType: { item: true }, variationAttributes: [{ id: 'size' }] }],
    ])('%s needs a selection', (_name, hit) => {
        expect(requiresSelectionFromHit(hit as never)).toBe(true);
    });

    test.each([
        ['a plain item', { productType: { item: true } }],
        ['a hit with no type data', {}],
        ['an empty variation list', { productType: { item: true }, variationAttributes: [] }],
    ])('%s does not', (_name, hit) => {
        expect(requiresSelectionFromHit(hit as never)).toBe(false);
    });
});
