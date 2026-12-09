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

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    FEATURE_SCOPE_REQUIREMENTS,
    findMissingFeatureScopes,
    formatMissingScopeWarning,
    loadAppConfig,
} from './slas-scope-requirements';

const SEO = 'sfcc.shopper-seo';

describe('findMissingFeatureScopes', () => {
    // Shopper SEO is always required: the template calls it for every unmatched route.
    it.each([
        { name: 'scope missing', app: {}, scopes: ['sfcc.shopper-products'], missing: [SEO] },
        {
            name: 'scope missing with seoFallback.sites configured',
            app: { seoFallback: { sites: { RefArchGlobal: {} } } },
            scopes: [],
            missing: [SEO],
        },
        { name: 'scope present', app: {}, scopes: [SEO], missing: [] },
    ])('$name', ({ app, scopes, missing }) => {
        expect(findMissingFeatureScopes(app, scopes).map((m) => m.scope)).toEqual(missing);
    });

    // The enabled-feature gate still works for requirements that depend on config.
    it.each([
        { name: 'enabled, scope missing', app: { flag: true }, scopes: [], missing: ['x.scope'] },
        { name: 'enabled, scope present', app: { flag: true }, scopes: ['x.scope'], missing: [] },
        { name: 'disabled, scope missing', app: { flag: false }, scopes: [], missing: [] },
    ])('custom requirement: $name', ({ app, scopes, missing }) => {
        const requirements = [
            { feature: 'X', scope: 'x.scope', isEnabled: (a: Record<string, unknown>) => a.flag === true },
        ];
        expect(findMissingFeatureScopes(app, scopes, requirements).map((m) => m.scope)).toEqual(missing);
    });

    it.each([
        { name: 'passwordless enabled', features: { passwordlessLogin: { enabled: true } } },
        { name: 'passkey enabled', features: { passkey: { enabled: true } } },
    ])('requires sfcc.pwdless_login when $name', ({ features }) => {
        expect(findMissingFeatureScopes({ features }, [SEO]).map((m) => m.scope)).toEqual(['sfcc.pwdless_login']);
        expect(findMissingFeatureScopes({ features }, [SEO, 'sfcc.pwdless_login'])).toEqual([]);
    });

    it('does not require sfcc.pwdless_login when passwordless and passkey are disabled', () => {
        const features = { passwordlessLogin: { enabled: false }, passkey: { enabled: false } };
        expect(findMissingFeatureScopes({ features }, [SEO])).toEqual([]);
    });

    it('documents the shopper SEO feature in the requirement map', () => {
        expect(FEATURE_SCOPE_REQUIREMENTS.map((r) => r.scope)).toContain(SEO);
    });
});

describe('formatMissingScopeWarning', () => {
    it('names the feature, the missing scope and the client', () => {
        const text = formatMissingScopeWarning({ feature: 'Feature X', scope: SEO }, 'client-1');
        expect(text).toContain('client-1');
        expect(text).toContain(SEO);
        expect(text).toContain('Feature X');
        expect(text).toMatch(/Add sfcc\.shopper-seo/);
    });
});

describe('loadAppConfig', () => {
    let dir: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slas-scope-'));
    });
    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('returns undefined when config.server.ts is absent', async () => {
        await expect(loadAppConfig(dir)).resolves.toBeUndefined();
    });

    it('returns the app section of config.server.ts', async () => {
        fs.writeFileSync(
            path.join(dir, 'config.server.ts'),
            'export default { app: { seoFallback: { sites: { a: {} } } } };'
        );
        await expect(loadAppConfig(dir)).resolves.toEqual({ seoFallback: { sites: { a: {} } } });
    });
});
