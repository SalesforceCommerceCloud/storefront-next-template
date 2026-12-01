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
import { describe, it, expect, beforeEach } from 'vitest';
import { setCacheFamilyOverrides, getCacheFamilyOverride } from './cache-config';

describe('cache-config — family overrides', () => {
    // The override slot is module-level singleton state; reset between
    // tests so each suite starts from a clean slate.
    beforeEach(() => {
        setCacheFamilyOverrides({});
    });

    it('returns undefined when no overrides are set', () => {
        expect(getCacheFamilyOverride('shopper-products')).toBeUndefined();
    });

    it('returns the override after setCacheFamilyOverrides registers one', () => {
        setCacheFamilyOverrides({
            'shopper-products': { freshMs: 60_000 },
        });
        expect(getCacheFamilyOverride('shopper-products')).toEqual({ freshMs: 60_000 });
    });

    it('returns undefined for families not in the override map', () => {
        setCacheFamilyOverrides({ 'shopper-products': { freshMs: 60_000 } });
        expect(getCacheFamilyOverride('shopper-search')).toBeUndefined();
    });

    it('an empty object clears prior overrides', () => {
        setCacheFamilyOverrides({ 'shopper-products': { freshMs: 60_000 } });
        setCacheFamilyOverrides({});
        expect(getCacheFamilyOverride('shopper-products')).toBeUndefined();
    });

    it('a later setCacheFamilyOverrides replaces (not merges) prior overrides', () => {
        setCacheFamilyOverrides({
            'shopper-products': { freshMs: 60_000 },
            'shopper-search': { freshMs: 30_000 },
        });
        setCacheFamilyOverrides({
            'shopper-products': { staleMs: 600_000 },
        });
        // shopper-products replaced (no freshMs anymore), shopper-search gone.
        expect(getCacheFamilyOverride('shopper-products')).toEqual({ staleMs: 600_000 });
        expect(getCacheFamilyOverride('shopper-search')).toBeUndefined();
    });

    it('takes a copy of the input — mutating after registration does not leak', () => {
        const input: Record<string, { freshMs?: number }> = {
            'shopper-products': { freshMs: 60_000 },
        };
        setCacheFamilyOverrides(input);
        // Mutate the input AFTER registration — should not affect what
        // the registry returns.
        input['shopper-products'] = { freshMs: 999 };
        delete input['shopper-products'];
        input['shopper-search'] = { freshMs: 1 };
        expect(getCacheFamilyOverride('shopper-products')).toEqual({ freshMs: 60_000 });
        expect(getCacheFamilyOverride('shopper-search')).toBeUndefined();
    });

    it('supports cacheable: false to opt a family off', () => {
        setCacheFamilyOverrides({
            'shopper-experience': { cacheable: false },
        });
        expect(getCacheFamilyOverride('shopper-experience')).toEqual({ cacheable: false });
    });
});
