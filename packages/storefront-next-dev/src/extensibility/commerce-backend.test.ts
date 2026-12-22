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
import { getCompatibleExtensionKeys, parseCommerceBackend, validateTemplateBackend } from './commerce-backend';
import type { ExtensionConfig } from './dependency-utils';

describe('commerce backend compatibility', () => {
    it.each([
        undefined,
        null,
        '',
        'B2B',
        'both',
        ['b2b', 'b2c'],
    ])('rejects a missing or ambiguous resolved choice %j', (value) => {
        expect(() => parseCommerceBackend(value)).toThrow('exactly one');
    });

    it('defaults undeclared templates to B2C but requires explicit B2B support', () => {
        expect(() => validateTemplateBackend({}, 'b2c')).not.toThrow();
        expect(() => validateTemplateBackend({}, 'b2b')).toThrow('compatible --template');
        expect(() => validateTemplateBackend({ supportedCommerceBackends: ['b2b'] }, 'b2b')).not.toThrow();
    });

    it('does not treat an already selected project as a template containing both implementations', () => {
        expect(() =>
            validateTemplateBackend({ commerceBackend: 'b2b', supportedCommerceBackends: ['b2c', 'b2b'] }, 'b2c')
        ).toThrow('does not support B2C');
    });

    it.each([[], ['invalid'], 'b2b'])('rejects invalid compatibility declarations %j', (value) => {
        expect(() => validateTemplateBackend({ supportedCommerceBackends: value as never }, 'b2b')).toThrow();
    });

    it('checks compatibility across the entire dependency chain without changing the full inventory', () => {
        const config = {
            extensions: {
                RETAIL: { dependencies: [] },
                SHARED: { supportedCommerceBackends: ['b2c', 'b2b'], dependencies: [] },
                NATIVE: { supportedCommerceBackends: ['b2b'], dependencies: ['SHARED'] },
                BLOCKED: { supportedCommerceBackends: ['b2b'], dependencies: ['RETAIL'] },
                INDIRECT: { supportedCommerceBackends: ['b2b'], dependencies: ['BLOCKED'] },
            },
        } as unknown as ExtensionConfig;
        expect(getCompatibleExtensionKeys(config, 'b2b')).toEqual(['SHARED', 'NATIVE']);
        expect(getCompatibleExtensionKeys(config, 'b2c')).toEqual(['RETAIL', 'SHARED']);
        expect(Object.keys(config.extensions)).toHaveLength(5);
    });

    it('rejects missing dependencies rather than silently accepting an incomplete feature', () => {
        const config = { extensions: { BROKEN: { dependencies: ['MISSING'] } } } as unknown as ExtensionConfig;
        expect(() => getCompatibleExtensionKeys(config, 'b2c')).toThrow('Unknown extension dependency');
    });

    it('rejects cycles even when the extensions are not compatible with the backend', () => {
        const config = {
            extensions: { FIRST: { dependencies: ['SECOND'] }, SECOND: { dependencies: ['FIRST'] } },
        } as unknown as ExtensionConfig;
        expect(() => getCompatibleExtensionKeys(config, 'b2b')).toThrow('Circular extension dependency');
    });
});
