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
    integrationServerInfo,
    integrationsMayConfigureVite,
    resolveIntegrations,
    validateIntegrations,
    type PlatformIntegration,
} from './index';

describe('resolveIntegrations', () => {
    it('resolves the default list when omitted', () => {
        expect(resolveIntegrations(undefined).map((i) => i.id)).toEqual(['scapi']);
    });

    it('resolves an empty list to no integrations', () => {
        expect(resolveIntegrations([])).toEqual([]);
    });

    it('rejects an unknown id and names the known ones', () => {
        expect(() => resolveIntegrations(['connect'])).toThrow(
            'Unknown integration "connect" in runtime.integrations. Known integrations: scapi.'
        );
    });

    it('rejects the retired boolean shape', () => {
        expect(() => resolveIntegrations({ scapi: false })).toThrow('runtime.integrations must be a list');
    });
});

describe('hook runners', () => {
    const calls: string[] = [];
    const a: PlatformIntegration = { id: 'a', validate: () => void calls.push('a'), serverInfo: () => [['A', '1']] };
    const b: PlatformIntegration = { id: 'b', serverInfo: () => [['B', '2']] };

    it('runs every validate hook in order and skips integrations without one', () => {
        validateIntegrations([a, b], { env: {} });
        expect(calls).toEqual(['a']);
    });

    it('collects banner lines in list order', () => {
        expect(integrationServerInfo([a, b], { env: {} })).toEqual([
            ['A', '1'],
            ['B', '2'],
        ]);
    });
});

describe('integrationsMayConfigureVite', () => {
    it('is false without any trigger variable', () => {
        expect(integrationsMayConfigureVite({})).toBe(false);
    });

    it('is true when a known integration trigger is set', () => {
        expect(integrationsMayConfigureVite({ SCAPI_PROXY_HOST: 'http://scw' })).toBe(true);
    });
});
