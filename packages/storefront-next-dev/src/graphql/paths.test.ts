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
import { isPortableRelativePath } from './paths';

describe('isPortableRelativePath', () => {
    it.each(['CON', 'prn.ts', 'Aux', 'NUL.txt', 'COM1.ts', 'lpt9'])('rejects the reserved device name %s', (name) => {
        expect(isPortableRelativePath(name)).toBe(false);
        expect(isPortableRelativePath(`dir/${name}`)).toBe(false);
    });

    it.each([
        '',
        '.',
        '..',
        'a//b',
        'a/../b',
        'a/',
        'bad:name',
        'a|b',
        'name.',
        'name ',
        'tab\tname',
    ])('rejects %j', (path) => {
        expect(isPortableRelativePath(path)).toBe(false);
    });

    it('rejects a segment longer than 255 characters and accepts one of exactly 255', () => {
        expect(isPortableRelativePath(`${'a'.repeat(256)}`)).toBe(false);
        expect(isPortableRelativePath(`dir/${'a'.repeat(256)}.ts`)).toBe(false);
        expect(isPortableRelativePath(`${'a'.repeat(252)}.ts`)).toBe(true);
        expect(isPortableRelativePath(`${'a'.repeat(255)}/${'b'.repeat(255)}`)).toBe(true);
    });

    it('accepts ordinary names and keeps case', () => {
        expect(isPortableRelativePath('ProductQuery.ts')).toBe(true);
        expect(isPortableRelativePath('a/b/console.ts')).toBe(true);
    });
});
