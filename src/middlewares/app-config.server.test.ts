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
import { RouterContextProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    config: {
        app: {
            defaultSiteId: 'site',
            hybrid: { enabled: false },
            auth: { clientContextTokenEnabled: true },
            commerce: {
                api: {
                    clientId: 'client',
                    organizationId: 'organization',
                    shortCode: 'shortcode',
                    privateKeyEnabled: true,
                    guestSessionExpirySeconds: 0 as number | undefined,
                    guestRefreshTokenExpirySeconds: undefined as number | undefined,
                },
                sites: [{ id: 'site' }],
            },
        },
    },
}));
vi.mock('@/config/server', () => ({ default: mocks.config }));
vi.mock('@/lib/app-config-client', () => ({ extractClientConfig: () => ({}) }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => ({ debug: vi.fn(), info: vi.fn(), error: vi.fn() }) }));

describe('CCT guest session configuration', () => {
    afterEach(() => {
        mocks.config.app.commerce.api.guestSessionExpirySeconds = 0;
        mocks.config.app.commerce.api.guestRefreshTokenExpirySeconds = undefined;
        mocks.config.app.auth.clientContextTokenEnabled = true;
        vi.unstubAllEnvs();
        vi.resetModules();
    });

    it.each([0, -1, 60, 299, Number.NaN])('rejects an invalid CCT session lifetime of %s', async (value) => {
        vi.stubEnv('NODE_ENV', 'development');
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', 'test-secret');
        mocks.config.app.commerce.api.guestSessionExpirySeconds = value;
        mocks.config.app.auth.clientContextTokenEnabled = true;
        const { appConfigMiddlewareServer } = await import('./app-config.server');
        const request = new Request('https://example.com');
        expect(() =>
            appConfigMiddlewareServer(
                { request, context: new RouterContextProvider(), params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn()
            )
        ).toThrow('commerce.api.guestSessionExpirySeconds must be at least 300 seconds');
    });

    it.each([300, 1_800])('accepts a CCT session lifetime of %s seconds', async (value) => {
        vi.stubEnv('NODE_ENV', 'development');
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', 'test-secret');
        mocks.config.app.commerce.api.guestSessionExpirySeconds = value;
        mocks.config.app.auth.clientContextTokenEnabled = true;
        const { appConfigMiddlewareServer } = await import('./app-config.server');
        const request = new Request('https://example.com');
        const next = vi.fn();
        expect(() =>
            appConfigMiddlewareServer(
                { request, context: new RouterContextProvider(), params: {}, pattern: '/', url: new URL(request.url) },
                next
            )
        ).not.toThrow();
        expect(next).toHaveBeenCalled();
    });

    it('does not apply guest session lifetime validation to the legacy refresh-token setting', async () => {
        vi.stubEnv('NODE_ENV', 'development');
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', 'test-secret');
        mocks.config.app.commerce.api.guestSessionExpirySeconds = undefined;
        mocks.config.app.commerce.api.guestRefreshTokenExpirySeconds = 299;
        mocks.config.app.auth.clientContextTokenEnabled = true;
        const { appConfigMiddlewareServer } = await import('./app-config.server');
        const request = new Request('https://example.com');
        const next = vi.fn();
        expect(() =>
            appConfigMiddlewareServer(
                { request, context: new RouterContextProvider(), params: {}, pattern: '/', url: new URL(request.url) },
                next
            )
        ).not.toThrow();
        expect(next).toHaveBeenCalled();
    });

    it('does not validate the CCT session setting when CCT is disabled', async () => {
        vi.stubEnv('NODE_ENV', 'development');
        mocks.config.app.commerce.api.guestSessionExpirySeconds = 0;
        mocks.config.app.auth.clientContextTokenEnabled = false;
        mocks.config.app.commerce.api.guestRefreshTokenExpirySeconds = 60;
        const { appConfigMiddlewareServer } = await import('./app-config.server');
        const request = new Request('https://example.com');
        const next = vi.fn();
        expect(() =>
            appConfigMiddlewareServer(
                { request, context: new RouterContextProvider(), params: {}, pattern: '/', url: new URL(request.url) },
                next
            )
        ).not.toThrow();
        expect(next).toHaveBeenCalled();
    });
});
