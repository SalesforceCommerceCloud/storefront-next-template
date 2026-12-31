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
/** @sfdc-extension-file SFDC_EXT_GRAPHQL_TRANSPORT_HTTP */
import { afterEach, expect, it, vi } from 'vitest';
import { createTestContext } from '@/lib/test-utils/context-provider';
import { oauthBannerData } from './finish-login.server';

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

it('uses the MRT basename without site prefixes on the OAuth cancellation link', () => {
    vi.stubGlobal('window', undefined);
    vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
    const context = createTestContext({
        appConfig: { url: { prefix: '/:siteId/:localeId', excludeRoutes: ['/api/v1/oauth/**'] } },
    });
    const request = {
        client: {
            clientId: 'app',
            name: 'App',
            redirectUris: ['com.acme.app://callback'],
            kind: 'app' as const,
            allowLoopback: false,
        },
        redirectUri: 'com.acme.app://callback',
        codeChallenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
        state: 'test',
    };
    const url = new URL(oauthBannerData(context, request).cancelUrl, 'https://store.example');
    expect(url.pathname).toBe('/shop/api/v1/oauth/continue');
    expect(url.searchParams.get('state')).toBe('test');
});
