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
import { assertRequiredExtensions, getPinnedExtensions } from './required-extensions';

describe('assertRequiredExtensions', () => {
    it('accepts any selection when nothing is required', () => {
        expect(() => assertRequiredExtensions([], undefined)).not.toThrow();
    });

    describe('a number', () => {
        it('accepts a selection that reaches the minimum', () => {
            expect(() => assertRequiredExtensions(['SFDC_EXT_A'], 1)).not.toThrow();
            expect(() => assertRequiredExtensions(['SFDC_EXT_A', 'SFDC_EXT_B'], 1)).not.toThrow();
        });

        it('rejects an empty selection when one extension is required', () => {
            expect(() => assertRequiredExtensions([], 1)).toThrow(
                /at least 1 extension, but.*Select at least 1 extension\./i
            );
        });

        it('accepts any selection for a minimum of zero', () => {
            expect(() => assertRequiredExtensions([], 0)).not.toThrow();
        });

        it('rejects a selection below a larger minimum and reports both numbers', () => {
            expect(() => assertRequiredExtensions(['SFDC_EXT_A'], 2)).toThrow(/at least 2 extensions.*1 selected/i);
        });

        it.each([-1, 1.5, Number.NaN])('rejects the invalid minimum %s', (value) => {
            expect(() => assertRequiredExtensions(['SFDC_EXT_A'], value)).toThrow(/Invalid required/);
        });
    });

    describe('a list of keys', () => {
        it('accepts a selection that holds every listed key', () => {
            expect(() => assertRequiredExtensions(['SFDC_EXT_A', 'SFDC_EXT_B'], ['SFDC_EXT_A'])).not.toThrow();
            expect(() => assertRequiredExtensions(['SFDC_EXT_A'], ['SFDC_EXT_A'])).not.toThrow();
        });

        it('accepts any selection for an empty list', () => {
            expect(() => assertRequiredExtensions([], [])).not.toThrow();
        });

        it('rejects a selection that leaves a listed key out and names every missing key', () => {
            expect(() => assertRequiredExtensions(['SFDC_EXT_B'], ['SFDC_EXT_A'])).toThrow(
                /requires the extension SFDC_EXT_A, which cannot be removed/
            );
            expect(() => assertRequiredExtensions([], ['SFDC_EXT_A', 'SFDC_EXT_B'])).toThrow(
                /requires the extensions SFDC_EXT_A, SFDC_EXT_B, which cannot be removed/
            );
        });

        it('does not count the number of selected extensions', () => {
            expect(() => assertRequiredExtensions(['SFDC_EXT_A'], ['SFDC_EXT_A', 'SFDC_EXT_B'])).toThrow(/SFDC_EXT_B/);
        });

        it.each([[[1]], [['']], [[null]]])('rejects the invalid list %j', (value) => {
            expect(() => assertRequiredExtensions(['SFDC_EXT_A'], value as unknown as string[])).toThrow(
                /Invalid required/
            );
        });
    });

    it.each(['1', null, {}, true])('rejects the invalid value %j', (value) => {
        expect(() => assertRequiredExtensions(['SFDC_EXT_A'], value as never)).toThrow(/Invalid required/);
    });
});

describe('getPinnedExtensions', () => {
    it('returns the listed keys', () => {
        expect(getPinnedExtensions(['SFDC_EXT_A', 'SFDC_EXT_B'])).toEqual(['SFDC_EXT_A', 'SFDC_EXT_B']);
    });

    it.each([undefined, 0, 2])('returns nothing for %s', (value) => {
        expect(getPinnedExtensions(value)).toEqual([]);
    });
});
