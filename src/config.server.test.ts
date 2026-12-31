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

import { afterEach, describe, expect, it, vi } from 'vitest';
import config from '@/config/server';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
});

describe('test site configuration', () => {
    it('keeps the RefArch test sites aligned with their URL aliases', () => {
        const siteIds = config.app.commerce.sites.map(({ id }) => id);
        const aliasesBySite = Object.fromEntries(
            Object.entries(config.app.siteAliasMap ?? {}).filter(([siteId]) => siteIds.includes(siteId))
        );

        expect(siteIds).toContain(config.app.defaultSiteId);
        expect(siteIds).toEqual(['RefArchGlobal', 'RefArch']);
        expect(aliasesBySite).toEqual({ RefArchGlobal: 'global', RefArch: 'us' });
    });
});

// @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
describe('deliverySlots.mode config', () => {
    it('defaults to a valid mode when env var is not set', async () => {
        const { default: freshConfig } = await import('@/config/server');
        // Base config defaults to 'address'; vertical configs (e.g. grocery) may hardcode 'store'.
        expect(['address', 'store']).toContain(freshConfig.app.deliverySlots?.mode);
    });

    it('is store when PUBLIC__app__deliverySlots__mode=store', async () => {
        vi.stubEnv('PUBLIC__app__deliverySlots__mode', 'store');
        const { default: freshConfig } = await import('@/config/server');
        expect(freshConfig.app.deliverySlots?.mode).toBe('store');
    });

    it('is address when PUBLIC__app__deliverySlots__mode=address', async () => {
        vi.stubEnv('PUBLIC__app__deliverySlots__mode', 'address');
        const { default: freshConfig } = await import('@/config/server');
        expect(freshConfig.app.deliverySlots?.mode).toBe('address');
    });
});
// @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

// @sfdc-extension-block-start SFDC_EXT_AUTH_SESSIONS
it('keeps shopper sessions out of the site/locale prefix', () => {
    expect(config.app.url?.excludeRoutes).toContain('/api/v1/sessions/**');
});
// @sfdc-extension-block-end SFDC_EXT_AUTH_SESSIONS

// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
describe('url.excludeRoutes', () => {
    it('keeps every BFF endpoint out of the site/locale prefix', () => {
        expect(config.app.url?.excludeRoutes).toEqual(
            expect.arrayContaining(['/api/graphql/**', '/api/graphiql/**', '/api/v1/oauth/**', '/.well-known/**'])
        );
    });
});

describe('security-relevant config paths', () => {
    it('refuses to let an environment variable decide whether /api/graphql accepts cookie sessions', async () => {
        vi.stubEnv('PUBLIC__app__security__graphql__allowCookieSessions', 'true');
        vi.resetModules();

        await expect(import('../config.server')).rejects.toThrow(
            /protected config path "app__security__graphql__allowCookieSessions"/
        );
    });

    it('refuses to let an environment variable decide whether /api/graphiql answers', async () => {
        vi.stubEnv('PUBLIC__app__security__graphql__allowGraphiql', 'true');
        vi.resetModules();

        await expect(import('../config.server')).rejects.toThrow(
            /protected config path "app__security__graphql__allowGraphiql"/
        );
    });
});
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP

// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE
describe('url.excludeRoutes of the remote executor', () => {
    it('keeps the executor endpoint out of the site/locale prefix', () => {
        expect(config.app.url?.excludeRoutes).toEqual(expect.arrayContaining(['/api/graphql-remote/**']));
    });
});
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE
