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
import { assertConsistentExtensionStates } from './extension-states';
import type { ExtensionConfig } from './dependency-utils';

const entry = (overrides: Record<string, unknown> = {}) => ({
    name: 'x',
    description: 'x',
    installationInstructions: '',
    uninstallationInstructions: '',
    folder: 'x',
    dependencies: [],
    ...overrides,
});

describe('assertConsistentExtensionStates', () => {
    it('accepts a registry where every extension is enabled', () => {
        const config = {
            extensions: { A: entry(), B: entry({ dependencies: ['A'] }) },
        } as ExtensionConfig;
        expect(() => assertConsistentExtensionStates(config)).not.toThrow();
    });

    it('accepts a disabled extension that nothing enabled depends on', () => {
        const config = {
            extensions: { A: entry({ enabled: false }), B: entry({ dependencies: ['A'], enabled: false }) },
        } as ExtensionConfig;
        expect(() => assertConsistentExtensionStates(config)).not.toThrow();
    });

    it('refuses an enabled extension whose dependency is disabled, naming both', () => {
        const config = {
            extensions: { A: entry({ enabled: false }), B: entry({ dependencies: ['A'] }) },
        } as ExtensionConfig;
        expect(() => assertConsistentExtensionStates(config)).toThrow(/B is enabled, but needs A, which is disabled/);
    });

    it('follows dependencies through a disabled link', () => {
        const config = {
            extensions: {
                A: entry({ defaultOn: false }),
                C: entry({ dependencies: ['B'] }),
                B: entry({ dependencies: ['A'], enabled: true }),
            },
        } as ExtensionConfig;
        // C is checked before B, and only its transitive dependencies lead to the disabled A.
        expect(() => assertConsistentExtensionStates(config)).toThrow(/C is enabled, but needs A/);
    });

    it('refuses a registry in which one key is contained in another', () => {
        const config = {
            extensions: { SFDC_EXT_STORE: entry({}), SFDC_EXT_STORE_LOCATOR: entry({}) },
        } as ExtensionConfig;
        expect(() => assertConsistentExtensionStates(config)).toThrow(
            /SFDC_EXT_STORE is contained in SFDC_EXT_STORE_LOCATOR/
        );
    });

    it('refuses a registry that leaves out a required extension', () => {
        const config = {
            required: ['A'],
            extensions: { A: entry({ enabled: false }) },
        } as ExtensionConfig;
        expect(() => assertConsistentExtensionStates(config)).toThrow(/requires the extension A/);
    });

    it('refuses a registry with fewer enabled extensions than required', () => {
        const config = {
            required: 2,
            extensions: { A: entry(), B: entry({ defaultOn: false }) },
        } as ExtensionConfig;
        expect(() => assertConsistentExtensionStates(config)).toThrow(/at least 2 extensions, but 1 selected/);
    });
});
