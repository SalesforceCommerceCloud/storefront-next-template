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
import { selectCustomAttributes } from './custom-attributes.server';

const source = { id: 'p1', c_color: 'red', c_size: 'M', c_empty: null, name: 'Shirt' };

describe('selectCustomAttributes', () => {
    test('returns every c_ property when no keys are given', () => {
        expect(selectCustomAttributes(source)).toEqual({ c_color: 'red', c_size: 'M', c_empty: null });
        expect(selectCustomAttributes(source, null)).toEqual({ c_color: 'red', c_size: 'M', c_empty: null });
    });

    test('returns only the requested c_ keys, once each, in first-requested order', () => {
        expect(selectCustomAttributes(source, ['c_size', 'c_color', 'c_size'])).toEqual({
            c_size: 'M',
            c_color: 'red',
        });
        expect(Object.keys(selectCustomAttributes(source, ['c_size', 'c_color']) ?? {})).toEqual(['c_size', 'c_color']);
    });

    test('never exposes keys without the c_ prefix', () => {
        expect(selectCustomAttributes(source, ['name', 'id', 'cc_x'])).toBeNull();
    });

    test('skips requested keys the source does not own, including inherited ones', () => {
        expect(selectCustomAttributes(source, ['c_missing', 'toString', 'c_color'])).toEqual({ c_color: 'red' });
        expect(selectCustomAttributes(Object.create({ c_inherited: 1 }), ['c_inherited'])).toBeNull();
    });

    test('returns null when nothing matches', () => {
        expect(selectCustomAttributes({ id: 'p1' })).toBeNull();
        expect(selectCustomAttributes(source, [])).toBeNull();
    });
});
