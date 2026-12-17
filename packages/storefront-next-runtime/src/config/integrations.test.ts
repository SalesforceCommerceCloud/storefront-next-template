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
import { DEFAULT_INTEGRATIONS, isIntegrationEnabled, resolveIntegrationIds } from './integrations';

describe('resolveIntegrationIds', () => {
    it('uses the default when the list is omitted', () => {
        expect(resolveIntegrationIds(undefined)).toEqual(['scapi']);
        expect(DEFAULT_INTEGRATIONS).toEqual(['scapi']);
    });

    it('keeps an empty list empty', () => {
        expect(resolveIntegrationIds([])).toEqual([]);
    });

    it('removes duplicates and keeps order', () => {
        expect(resolveIntegrationIds(['b', 'scapi', 'b'])).toEqual(['b', 'scapi']);
    });

    it.each([false, { scapi: false }, 'scapi', [''], [1]])('rejects %j', (value) => {
        expect(() => resolveIntegrationIds(value)).toThrow('runtime.integrations must be a list');
    });

    it('does not let callers change the default', () => {
        resolveIntegrationIds(undefined).push('other');
        expect(DEFAULT_INTEGRATIONS).toEqual(['scapi']);
    });
});

describe('isIntegrationEnabled', () => {
    it('applies the default to configs without a list', () => {
        expect(isIntegrationEnabled(undefined, 'scapi')).toBe(true);
        expect(isIntegrationEnabled({ runtime: {} }, 'scapi')).toBe(true);
    });

    it('reads a declared list', () => {
        expect(isIntegrationEnabled({ runtime: { integrations: [] } }, 'scapi')).toBe(false);
        expect(isIntegrationEnabled({ runtime: { integrations: ['other'] } }, 'other')).toBe(true);
    });
});
