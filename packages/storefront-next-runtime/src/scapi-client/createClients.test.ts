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
// happy-dom removes DNT from Request headers; use Node to test server-side SCAPI requests.
// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { createServer } from 'node:http';
import { createCommerceApiClients, type Clients } from './createClients';
import { ApiError } from './ApiError';
import createFetchClient, { type Middleware } from 'openapi-fetch';
import { wrapPlatformFetch } from './cloudflare-scapi-fetch';
import { runWithCloudflareContext } from '../cloudflare/registry';
import type { CloudflarePlatformContext } from '../cloudflare/types';
import { resetClientContextTokenCacheForTests } from './auth/client-context-cache';

describe('createCommerceApiClients', () => {
    const baseUrl = 'https://test.commercecloud.salesforce.com';
    const organizationId = 'org123';
    const siteId = 'RefArch';
    const clientId = 'test-client-id';
    const redirectUri = 'https://example.com/callback';

    // Default config with required injection parameters
    const defaultConfig = { baseUrl, organizationId, siteId, clientId, redirectUri };

    describe('operation path security', () => {
        it.each([
            { '../../../../custom/secret#': '' },
            ['../secret'],
        ])('rejects a non-primitive path value %j before dispatch', async (id) => {
            const fetch = vi.fn(() => Promise.resolve(Response.json({})));
            const clients = createCommerceApiClients({ ...defaultConfig, fetch });
            await expect(clients.shopperProducts.getProduct({ params: { path: { id } } } as never)).rejects.toThrow();
            expect(fetch).not.toHaveBeenCalled();
        });

        // URL-significant characters are encoded into a single path segment, so the
        // request still resolves to the declared operation and cannot reach another path.
        it.each([
            '../secret',
            'a/b',
            'a?b',
            'a#b',
            'a\\b',
        ])('encodes URL-significant path value %j into one segment', async (id) => {
            let requestUrl: URL | undefined;
            const fetch = vi.fn((request: Request) => {
                requestUrl = new URL(request.url);
                return Promise.resolve(Response.json({}));
            });
            const clients = createCommerceApiClients({ ...defaultConfig, fetch });
            await clients.shopperProducts.getProduct({ params: { path: { id } } });
            expect(fetch).toHaveBeenCalledOnce();
            expect(requestUrl?.pathname.endsWith(`/products/${encodeURIComponent(id)}`)).toBe(true);
            expect(requestUrl?.hash).toBe('');
        });
    });

    it('blocks a middleware-altered operation path before dispatch', async () => {
        const fetch = vi.fn(() => Promise.resolve(Response.json({})));
        const clients = createCommerceApiClients({ ...defaultConfig, fetch });
        clients.use({
            onRequest: ({ request }) =>
                new Request(
                    new URL(
                        `/custom/secret/organizations/${new URL(request.url).pathname.split('/organizations/')[1]}`,
                        request.url
                    ),
                    request
                ),
        });
        await expect(clients.shopperProducts.getProduct({ params: { path: { id: 'sku' } } })).rejects.toThrow();
        expect(fetch).not.toHaveBeenCalled();
    });

    it('rejects a caller organizationId that pivots away from the configured org', async () => {
        // organizationId is server-owned. A caller-supplied path value must not be able to
        // redirect the request to another tenant's organization.
        const fetch = vi.fn(() => Promise.resolve(Response.json({})));
        const clients = createCommerceApiClients({ ...defaultConfig, fetch });
        await expect(
            clients.shopperProducts.getProduct({
                params: { path: { id: 'sku', organizationId: 'f_ecom_other_prd' } },
            } as never)
        ).rejects.toThrow();
        expect(fetch).not.toHaveBeenCalled();
    });

    it('allows a trusted middleware to append a query parameter', async () => {
        // The guard validates the caller's declared params, not the final URL, so a trusted
        // client middleware (e.g. the non-personalized-response classifier) may append its own
        // query key without being rejected as undeclared.
        let requestUrl: URL | undefined;
        const fetch = vi.fn((request: Request) => {
            requestUrl = new URL(request.url);
            return Promise.resolve(Response.json({}));
        });
        const clients = createCommerceApiClients({ ...defaultConfig, fetch });
        clients.use({
            onRequest: ({ request }) => {
                const url = new URL(request.url);
                url.searchParams.set('personalized', 'none');
                return new Request(url, request);
            },
        });
        await clients.shopperProducts.getProduct({ params: { path: { id: 'sku' } } });
        expect(fetch).toHaveBeenCalledOnce();
        expect(requestUrl?.searchParams.get('personalized')).toBe('none');
    });

    it('does not follow redirects by default', async () => {
        const fetch = vi.fn((request: Request) => {
            expect(request.redirect).toBe('error');
            return Promise.resolve(Response.json({}));
        });
        const clients = createCommerceApiClients({ ...defaultConfig, fetch });
        await clients.shopperProducts.getProduct({ params: { path: { id: 'sku' } } });
    });

    describe('server-owned parameters with legacy resource sanitization', () => {
        it.each([
            { 'x&siteId=other': 'value' },
            { 'site%49d': 'other' },
            { filter: { 'x&siteId=other': 'value' } },
            { filter: { siteId: 'other' } },
        ])('prevents a query from introducing another siteId: %j', async (query) => {
            const fetch = vi.fn(() => Promise.resolve(Response.json({})));
            const clients = createCommerceApiClients({ ...defaultConfig, fetch });
            // Older customer-owned policies remove only top-level server-owned keys.
            const sanitizedQuery = Object.fromEntries(
                Object.entries(query).filter(([key]) => !['siteId', 'locale'].includes(key))
            );
            await expect(
                clients.shopperProducts.getProduct({ params: { path: { id: 'sku' }, query: sanitizedQuery } } as never)
            ).rejects.toThrow();
            expect(fetch).not.toHaveBeenCalled();
        });

        it('fills omitted site and locale from the configured context', async () => {
            const fetch = vi.fn((request: Request) => {
                const url = new URL(request.url);
                expect(url.pathname).toContain(`/organizations/${organizationId}/`);
                expect(url.searchParams.getAll('siteId')).toEqual([siteId]);
                expect(url.searchParams.getAll('locale')).toEqual(['en-US']);
                return Promise.resolve(Response.json({}));
            });
            const clients = createCommerceApiClients({ ...defaultConfig, locale: 'en-US', fetch });
            await clients.shopperProducts.getProduct({ params: { path: { id: 'sku' } } });
            expect(fetch).toHaveBeenCalledOnce();
        });

        it('rejects a caller site or locale that pivots away from the configured context', async () => {
            const fetch = vi.fn(() => Promise.resolve(Response.json({})));
            const clients = createCommerceApiClients({ ...defaultConfig, locale: 'en-US', fetch });
            await expect(
                clients.shopperProducts.getProduct({
                    params: { path: { id: 'sku' }, query: { siteId: 'other', locale: 'fr-FR' } },
                } as never)
            ).rejects.toThrow();
            expect(fetch).not.toHaveBeenCalled();
        });

        it('preserves a caller locale when no locale was configured', async () => {
            const fetch = vi.fn((request: Request) => {
                expect(new URL(request.url).searchParams.getAll('locale')).toEqual(['fr-FR']);
                return Promise.resolve(Response.json({}));
            });
            const clients = createCommerceApiClients({ ...defaultConfig, fetch });
            await clients.shopperProducts.getProduct({ params: { path: { id: 'sku' }, query: { locale: 'fr-FR' } } });
            expect(fetch).toHaveBeenCalledOnce();
        });

        it('rejects a custom serializer that inserts a second server-owned parameter', async () => {
            const fetch = vi.fn(() => Promise.resolve(Response.json({})));
            const clients = createCommerceApiClients({
                ...defaultConfig,
                fetch,
                querySerializer: () => `siteId=${siteId}&siteId=other`,
            });
            await expect(clients.shopperProducts.getProduct({ params: { path: { id: 'sku' } } })).rejects.toThrow();
            expect(fetch).not.toHaveBeenCalled();
        });
    });

    // The guard runs for every proxied client, not just the resource-route allowlist.
    describe('guard applies to factory-built and SLAS clients', () => {
        const customOperations = {
            getThing: { m: 'GET', b: '', s: '/organizations/{organizationId}/things/{id}' },
        } as const;
        type CustomClient = {
            getThing: (options?: unknown) => Promise<unknown>;
            use: (middleware: Middleware) => void;
        };

        it('enforces the configured context on a createSCAPIClient custom client', async () => {
            const fetch = vi.fn(() => Promise.resolve(Response.json({})));
            const clients = createCommerceApiClients({ ...defaultConfig, fetch });
            const custom = clients.createSCAPIClient(createFetchClient({ baseUrl, fetch }), customOperations, {
                organizationId,
                siteId,
            }) as unknown as CustomClient;
            await expect(
                custom.getThing({ params: { path: { id: 'x' }, query: { siteId: 'other' } } })
            ).rejects.toThrow();
            expect(fetch).not.toHaveBeenCalled();
        });

        it('blocks a middleware-altered path on a createSCAPIClient custom client', async () => {
            const fetch = vi.fn(() => Promise.resolve(Response.json({})));
            const clients = createCommerceApiClients({ ...defaultConfig, fetch });
            const custom = clients.createSCAPIClient(createFetchClient({ baseUrl, fetch }), customOperations, {
                organizationId,
                siteId,
            }) as unknown as CustomClient;
            custom.use({ onRequest: ({ request }) => new Request(new URL('/custom/secret', request.url), request) });
            await expect(custom.getThing({ params: { path: { id: 'x' } } })).rejects.toThrow();
            expect(fetch).not.toHaveBeenCalled();
        });

        it('enforces the configured context on a createSLASClient', async () => {
            const slasOperations = {
                token: { m: 'post', b: '/organizations/{organizationId}', s: '/oauth2/token' },
            } as const;
            const fetch = vi.fn(() => Promise.resolve(Response.json({})));
            const clients = createCommerceApiClients({ ...defaultConfig, fetch });
            const slas = clients.createSLASClient(createFetchClient({ baseUrl, fetch }), slasOperations, {
                organizationId,
                siteId,
            }) as unknown as { token: (options?: unknown) => Promise<unknown> };
            await expect(slas.token({ params: { query: { siteId: 'other' } } })).rejects.toThrow();
            expect(fetch).not.toHaveBeenCalled();
        });
    });

    it('does not send a redirected SCAPI request to the redirect target', async () => {
        let redirectTargetReached = false;
        const server = createServer((request, response) => {
            if (request.url?.startsWith('/redirect-target')) {
                redirectTargetReached = true;
                response.end('{}');
            } else {
                response.writeHead(302, { Location: '/redirect-target' });
                response.end();
            }
        });
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        try {
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Missing server address');
            const clients = createCommerceApiClients({ ...defaultConfig, baseUrl: `http://127.0.0.1:${address.port}` });
            await expect(clients.shopperProducts.getProduct({ params: { path: { id: 'sku' } } })).rejects.toThrow();
            expect(redirectTargetReached).toBe(false);
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
        }
    });

    describe('required parameter validation', () => {
        it('should throw error when clientId is missing', () => {
            expect(() =>
                createCommerceApiClients({
                    ...defaultConfig,
                    clientId: '',
                })
            ).toThrow('Missing required configuration: clientId');
        });

        it('should throw error when organizationId is missing', () => {
            expect(() =>
                createCommerceApiClients({
                    ...defaultConfig,
                    organizationId: '',
                })
            ).toThrow('Missing required configuration: organizationId');
        });

        it('should throw error when baseUrl is missing', () => {
            expect(() =>
                createCommerceApiClients({
                    ...defaultConfig,
                    baseUrl: '',
                })
            ).toThrow('Missing required configuration: baseUrl');
        });

        it('should throw error when siteId is missing', () => {
            expect(() =>
                createCommerceApiClients({
                    ...defaultConfig,
                    siteId: '',
                })
            ).toThrow('Missing required configuration: siteId');
        });

        it('should throw error when redirectUri is missing', () => {
            expect(() =>
                createCommerceApiClients({
                    ...defaultConfig,
                    redirectUri: '',
                })
            ).toThrow('Missing required configuration: redirectUri');
        });

        it('should list all missing parameters in error message', () => {
            expect(() =>
                createCommerceApiClients({
                    baseUrl: '',
                    organizationId: '',
                    siteId: '',
                    clientId: '',
                    redirectUri: '',
                })
            ).toThrow('Missing required configuration: baseUrl, organizationId, siteId, clientId, redirectUri');
        });
    });

    describe('client creation', () => {
        it('should create all required client instances', () => {
            const clients = createCommerceApiClients(defaultConfig);

            expect(clients.shopperAvailability).toBeDefined();
            expect(clients.shopperBasketsV1).toBeDefined();
            expect(clients.shopperBasketsV2).toBeDefined();
            expect(clients.shopperConsents).toBeDefined();
            expect(clients.shopperContext).toBeDefined();
            expect(clients.shopperCustomers).toBeDefined();
            expect(clients.shopperDeliveryEstimates).toBeDefined();
            expect(clients.shopperExperience).toBeDefined();
            expect(clients.shopperGiftCertificates).toBeDefined();
            expect(clients.shopperLogin).toBeDefined();
            expect(clients.shopperOrders).toBeDefined();
            expect(clients.shopperProducts).toBeDefined();
            expect(clients.shopperPromotions).toBeDefined();
            expect(clients.shopperSearch).toBeDefined();
            expect(clients.shopperSeo).toBeDefined();
            expect(clients.shopperStores).toBeDefined();
        });

        it('should create auth namespace with all methods', () => {
            const clients = createCommerceApiClients(defaultConfig);

            expect(clients.auth).toBeDefined();
            expect(typeof clients.auth.loginAsGuest).toBe('function');
            expect(typeof clients.auth.loginWithCredentials).toBe('function');
            expect(typeof clients.auth.refreshToken).toBe('function');
            expect(typeof clients.auth.logout).toBe('function');
        });

        it('should create a use method', () => {
            const clients = createCommerceApiClients(defaultConfig);

            expect(clients.use).toBeDefined();
            expect(typeof clients.use).toBe('function');
        });

        it('exposes separate factories for SCAPI and SLAS clients', () => {
            const clients = createCommerceApiClients(defaultConfig);

            expect(typeof clients.createSCAPIClient).toBe('function');
            expect(typeof clients.createSLASClient).toBe('function');
        });
    });

    describe('custom fetch', () => {
        it('should use custom fetch when provided', () => {
            const customFetch = vi.fn();
            const clients = createCommerceApiClients({
                ...defaultConfig,
                fetch: customFetch,
            });

            // Verify clients are created
            expect(clients.shopperBasketsV1).toBeDefined();
            expect(clients.shopperProducts).toBeDefined();
        });

        it('should work without custom fetch', () => {
            const clients = createCommerceApiClients(defaultConfig);

            expect(clients.shopperBasketsV1).toBeDefined();
            expect(clients.shopperProducts).toBeDefined();
        });
    });

    describe('SLAS overrides generated without security metadata', () => {
        const oldOperations = {
            requestOtp: { m: 'post', b: '/organizations/{organizationId}', s: '/oauth2/otp/request' },
            verifyOtp: { m: 'post', b: '/organizations/{organizationId}', s: '/oauth2/otp/verify' },
            token: { m: 'post', b: '/organizations/{organizationId}', s: '/oauth2/token' },
        } as const;

        it.each([
            ['legacy-guest', false],
            ['legacy-guest', true],
            ['registered', false],
            ['registered', true],
        ] as const)('preserves OTP bearer and token Basic credentials for %s with CCT enabled=%s', async (type, enabled) => {
            const fetch = vi.fn((_request: Request) => Promise.resolve(new Response(null, { status: 204 })));
            const clients = createCommerceApiClients({
                ...defaultConfig,
                clientSecret: 'secret',
                clientContextTokenEnabled: enabled,
                getRequestAuth: () => Promise.resolve({ type, accessToken: 'shopper-token' }),
                fetch,
            });
            const client = clients.createSLASClient(createFetchClient({ baseUrl, fetch }), oldOperations, {
                organizationId,
                siteId,
            }) as unknown as {
                requestOtp: () => Promise<unknown>;
                verifyOtp: () => Promise<unknown>;
                token: (options: { headers: { Authorization: string } }) => Promise<unknown>;
            };
            await client.requestOtp();
            await client.verifyOtp();
            await client.token({ headers: { Authorization: 'Basic credentials' } });
            const requests = fetch.mock.calls.map(([request]) => request as Request);
            expect(requests.map((request) => request.headers.get('Authorization'))).toEqual([
                'Bearer shopper-token',
                'Bearer shopper-token',
                'Basic credentials',
            ]);
        });

        it('rejects a shopper-token-only OTP for a CCT session when metadata is missing', async () => {
            const fetch = vi.fn((_request: Request) => Promise.resolve(new Response(null, { status: 204 })));
            const clients = createCommerceApiClients({
                ...defaultConfig,
                clientSecret: 'secret',
                clientContextTokenEnabled: true,
                getRequestAuth: () => Promise.resolve({ type: 'client-context-token', usid: 'usid-a' }),
                fetch,
            });
            const client = clients.createSLASClient(createFetchClient({ baseUrl, fetch }), oldOperations, {
                organizationId,
                siteId,
            }) as unknown as {
                requestOtp: () => Promise<unknown>;
                verifyOtp: () => Promise<unknown>;
                token: (options: { headers: { Authorization: string } }) => Promise<unknown>;
            };
            await expect(client.requestOtp()).rejects.toThrow('does not allow client-context authorization');
            expect(fetch).not.toHaveBeenCalled();
            await client.token({ headers: { Authorization: 'Basic credentials' } });
            expect(fetch.mock.calls[0][0].headers.get('Authorization')).toBe('Basic credentials');
        });
    });

    describe('client-context authorization', () => {
        it.each([
            'legacy-guest',
            'registered',
        ] as const)('uses the %s shopper token for both SLAS OTP operations', async (type) => {
            const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
            const clients = createCommerceApiClients({
                ...defaultConfig,
                clientSecret: 'private-secret',
                getRequestAuth: () => Promise.resolve({ type, accessToken: 'shopper-token' }),
                fetch,
            });
            await clients.auth.otp.request({ userId: 'user@example.com', email: 'user@example.com', mode: 'email' });
            await clients.auth.otp.verify({ userId: 'user@example.com', pwdActionToken: '123456' });
            expect(fetch).toHaveBeenCalledTimes(2);
            for (const [request] of fetch.mock.calls as unknown as [Request][]) {
                expect(request.headers.get('Authorization')).toBe('Bearer shopper-token');
                expect(request.headers.get('sfdc_usid')).toBeNull();
            }
        });

        it('uses CCT and USID for both SLAS OTP operations when allowed by the spec', async () => {
            const fetch = vi.fn((request: Request) => {
                if (new URL(request.url).pathname.endsWith('/oauth2/token')) {
                    return Promise.resolve(
                        new Response(
                            JSON.stringify({ access_token: 'otp-cct', expires_in: 86_400, token_type: 'BEARER' }),
                            { headers: { 'content-type': 'application/json' } }
                        )
                    );
                }
                return Promise.resolve(new Response(null, { status: 204 }));
            });
            const clients = createCommerceApiClients({
                ...defaultConfig,
                clientSecret: 'private-secret',
                clientId: 'otp-cct-test-client',
                clientContextTokenEnabled: true,
                getRequestAuth: () => Promise.resolve({ type: 'client-context-token', usid: 'usid-a' }),
                fetch,
            });
            await clients.auth.otp.request({ userId: 'user@example.com', email: 'user@example.com', mode: 'email' });
            await clients.auth.otp.verify({ userId: 'user@example.com', pwdActionToken: '123456' });
            expect(fetch).toHaveBeenCalledTimes(3);
            const [tokenRequest, ...otpRequests] = fetch.mock.calls.map(([request]) => request);
            expect(tokenRequest.headers.get('Authorization')).toBe(
                `Basic ${btoa('otp-cct-test-client:private-secret')}`
            );
            expect(otpRequests.map((request) => new URL(request.url).pathname)).toEqual([
                `/shopper/auth/v1/organizations/${organizationId}/oauth2/otp/request`,
                `/shopper/auth/v1/organizations/${organizationId}/oauth2/otp/verify`,
            ]);
            for (const request of otpRequests) {
                expect(request.headers.get('Authorization')).toBe('Bearer otp-cct');
                expect(request.headers.get('sfdc_usid')).toBe('usid-a');
            }
        });

        it('does not retry an invalid OTP or mint a replacement CCT', async () => {
            const errorBody = { error: 'invalid_grant', error_description: 'Invalid OTP' };
            const fetch = vi.fn((request: Request) => {
                const isTokenRequest = new URL(request.url).pathname.endsWith('/oauth2/token');
                const response = new Response(
                    JSON.stringify(
                        isTokenRequest
                            ? { access_token: 'otp-error-cct', expires_in: 86_400, token_type: 'BEARER' }
                            : errorBody
                    ),
                    { status: isTokenRequest ? 200 : 401, headers: { 'content-type': 'application/json' } }
                );
                Object.defineProperty(response, 'url', { value: request.url });
                return Promise.resolve(response);
            });
            const onAuthTokenInvalid = vi.fn();
            const clients = createCommerceApiClients({
                ...defaultConfig,
                clientId: 'invalid-otp-cct-test-client',
                clientSecret: 'private-secret',
                clientContextTokenEnabled: true,
                getRequestAuth: () => Promise.resolve({ type: 'client-context-token', usid: 'usid-a' }),
                onAuthTokenInvalid,
                fetch,
            });

            await expect(
                clients.auth.otp.verify({ userId: 'user@example.com', pwdActionToken: 'wrong-code' })
            ).rejects.toMatchObject({ name: 'ApiError', status: 401, rawBody: JSON.stringify(errorBody) });

            expect(fetch.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual([
                `/shopper/auth/v1/organizations/${organizationId}/oauth2/token`,
                `/shopper/auth/v1/organizations/${organizationId}/oauth2/otp/verify`,
            ]);
            expect(onAuthTokenInvalid).not.toHaveBeenCalled();
        });

        it('uses the registered token after a CCT guest signs in during the same request', async () => {
            const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
            let registered = false;
            const clients = createCommerceApiClients({
                ...defaultConfig,
                clientSecret: 'private-secret',
                clientContextTokenEnabled: true,
                getRequestAuth: () =>
                    Promise.resolve(
                        registered
                            ? { type: 'registered' as const, accessToken: 'registered-token' }
                            : { type: 'client-context-token' as const, usid: 'guest-usid' }
                    ),
                fetch,
            });
            registered = true;
            await clients.auth.otp.request({ userId: 'user@example.com', email: 'user@example.com', mode: 'email' });
            const [request] = fetch.mock.calls[0] as unknown as [Request];
            expect(request.headers.get('Authorization')).toBe('Bearer registered-token');
        });

        it.each([
            'legacy-guest',
            'registered',
        ] as const)('preserves SLAS Basic credentials for a %s session', async (type) => {
            const fetch = vi.fn(() =>
                Promise.resolve(new Response('{}', { headers: { 'content-type': 'application/json' } }))
            );
            const clients = createCommerceApiClients({
                ...defaultConfig,
                clientSecret: 'private-secret',
                getRequestAuth: () => Promise.resolve({ type, accessToken: 'shopper-token' }),
                fetch,
            });
            await clients.shopperLogin.getAccessToken({
                params: { header: { Authorization: 'Basic client-credentials' } },
                body: { grant_type: 'client_credentials', channel_id: siteId },
            });
            const [request] = fetch.mock.calls[0] as unknown as [Request];
            expect(request.headers.get('Authorization')).toBe('Basic client-credentials');
        });
        it('does not acquire a CCT when middleware returns a local response', async () => {
            const fetch = vi.fn().mockRejectedValue(new Error('network must not be called'));
            const clients = createCommerceApiClients({
                ...defaultConfig,
                clientSecret: 'private-secret',
                clientContextTokenEnabled: true,
                getRequestAuth: () => Promise.resolve({ type: 'client-context-token', usid: 'usid-a' }),
                fetch,
            });
            clients.shopperProducts.use({
                onRequest: () =>
                    new Response(JSON.stringify({ data: [] }), {
                        headers: { 'content-type': 'application/json' },
                    }),
            });

            await expect(
                clients.shopperProducts.getProducts({ params: { query: { ids: ['product-a'] } } })
            ).resolves.toBeDefined();
            expect(fetch).not.toHaveBeenCalled();
        });

        it('does not invoke legacy recovery for a middleware-generated 401', async () => {
            const fetch = vi.fn((_request: Request) => Promise.reject(new Error('network must not be called')));
            const onAuthTokenInvalid = vi.fn();
            const clients = createCommerceApiClients({
                ...defaultConfig,
                clientSecret: 'secret',
                clientContextTokenEnabled: true,
                getRequestAuth: () => Promise.resolve({ type: 'client-context-token', usid: 'usid-a' }),
                fetch,
                onAuthTokenInvalid,
            });
            clients.shopperProducts.use({
                onRequest: () =>
                    new Response(JSON.stringify({ title: 'Unauthorized' }), {
                        status: 401,
                        headers: { 'content-type': 'application/json' },
                    }),
            });
            await expect(
                clients.shopperProducts.getProducts({ params: { query: { ids: ['product-a'] } } })
            ).rejects.toBeInstanceOf(ApiError);
            expect(fetch).not.toHaveBeenCalled();
            expect(onAuthTokenInvalid).not.toHaveBeenCalled();
        });

        it('recovers a rejected CCT at the network boundary without legacy recovery', async () => {
            let tokens = 0;
            const requests: Request[] = [];
            const fetch = vi.fn((request: Request) => {
                if (request.url.includes('/oauth2/token')) {
                    tokens++;
                    return Promise.resolve(
                        new Response(
                            JSON.stringify({ access_token: `cct-${tokens}`, expires_in: 86400, token_type: 'BEARER' }),
                            { headers: { 'content-type': 'application/json' } }
                        )
                    );
                }
                requests.push(request);
                return Promise.resolve(
                    requests.length === 1
                        ? new Response(JSON.stringify({ title: 'Unauthorized' }), {
                              status: 401,
                              headers: { 'content-type': 'application/json' },
                          })
                        : new Response(JSON.stringify({ data: [] }), {
                              headers: { 'content-type': 'application/json' },
                          })
                );
            });
            const onAuthTokenInvalid = vi.fn();
            const clients = createCommerceApiClients({
                ...defaultConfig,
                clientId: 'recovery-test-client',
                clientSecret: 'secret',
                clientContextTokenEnabled: true,
                getRequestAuth: () => Promise.resolve({ type: 'client-context-token', usid: 'usid-a', dnt: '1' }),
                onAuthTokenInvalid,
                fetch,
            });
            await clients.shopperProducts.getProducts({ params: { query: { ids: ['product-a'] } } });
            expect(requests.map((request) => request.headers.get('Authorization'))).toEqual([
                'Bearer cct-1',
                'Bearer cct-2',
            ]);
            expect(
                requests.every(
                    (request) => request.headers.get('sfdc_usid') === 'usid-a' && request.headers.get('DNT') === '1'
                )
            ).toBe(true);
            expect(onAuthTokenInvalid).not.toHaveBeenCalled();
        });

        it('acquires a CCT lazily and attaches it only through the generated operation dispatcher', async () => {
            const fetch = vi.fn((request: Request) => {
                if (new URL(request.url).pathname.endsWith('/oauth2/token')) {
                    return Promise.resolve(
                        new Response(
                            JSON.stringify({ access_token: 'cct-a', expires_in: 86_400, token_type: 'BEARER' }),
                            { headers: { 'content-type': 'application/json' } }
                        )
                    );
                }
                return Promise.resolve(
                    new Response(JSON.stringify({ data: [] }), {
                        headers: { 'content-type': 'application/json' },
                    })
                );
            });
            const clients = createCommerceApiClients({
                ...defaultConfig,
                clientSecret: 'private-secret',
                clientContextTokenEnabled: true,
                getRequestAuth: () => Promise.resolve({ type: 'client-context-token', usid: 'usid-a', dnt: '1' }),
                fetch,
            });

            expect(fetch).not.toHaveBeenCalled();
            await clients.shopperProducts.getProducts({ params: { query: { ids: ['product-a'] } } });

            expect(fetch).toHaveBeenCalledTimes(2);
            const [tokenRequest] = fetch.mock.calls[0] as [Request];
            const [productRequest] = fetch.mock.calls[1] as [Request];
            expect(tokenRequest.headers.get('Authorization')).toBe(`Basic ${btoa(`${clientId}:private-secret`)}`);
            expect(productRequest.headers.get('Authorization')).toBe('Bearer cct-a');
            expect(productRequest.headers.get('sfdc_usid')).toBe('usid-a');
            expect(productRequest.headers.get('DNT')).toBe('1');
            expect(productRequest.headers.get('sfdc_dw_dnt')).toBeNull();
        });
    });

    describe('middleware', () => {
        it('should apply middleware to all clients via use method', () => {
            const clients = createCommerceApiClients(defaultConfig);

            // Spy on each client's use method
            const availabilitySpy = vi.spyOn(clients.shopperAvailability, 'use');
            const basketsV1Spy = vi.spyOn(clients.shopperBasketsV1, 'use');
            const basketsV2Spy = vi.spyOn(clients.shopperBasketsV2, 'use');
            const consentsSpy = vi.spyOn(clients.shopperConsents, 'use');
            const contextSpy = vi.spyOn(clients.shopperContext, 'use');
            const customersSpy = vi.spyOn(clients.shopperCustomers, 'use');
            const deliveryEstimatesSpy = vi.spyOn(clients.shopperDeliveryEstimates, 'use');
            const experienceSpy = vi.spyOn(clients.shopperExperience, 'use');
            const giftCertsSpy = vi.spyOn(clients.shopperGiftCertificates, 'use');
            const loginSpy = vi.spyOn(clients.shopperLogin, 'use');
            const ordersSpy = vi.spyOn(clients.shopperOrders, 'use');
            const productsSpy = vi.spyOn(clients.shopperProducts, 'use');
            const promotionsSpy = vi.spyOn(clients.shopperPromotions, 'use');
            const searchSpy = vi.spyOn(clients.shopperSearch, 'use');
            const seoSpy = vi.spyOn(clients.shopperSeo, 'use');
            const storesSpy = vi.spyOn(clients.shopperStores, 'use');

            const middleware: Middleware = {
                onRequest: vi.fn((req) => req),
            };

            clients.use(middleware);

            // Verify that use was called on all clients
            expect(availabilitySpy).toHaveBeenCalledWith(middleware);
            expect(basketsV1Spy).toHaveBeenCalledWith(middleware);
            expect(basketsV2Spy).toHaveBeenCalledWith(middleware);
            expect(consentsSpy).toHaveBeenCalledWith(middleware);
            expect(contextSpy).toHaveBeenCalledWith(middleware);
            expect(customersSpy).toHaveBeenCalledWith(middleware);
            expect(deliveryEstimatesSpy).toHaveBeenCalledWith(middleware);
            expect(experienceSpy).toHaveBeenCalledWith(middleware);
            expect(giftCertsSpy).toHaveBeenCalledWith(middleware);
            expect(loginSpy).toHaveBeenCalledWith(middleware);
            expect(ordersSpy).toHaveBeenCalledWith(middleware);
            expect(productsSpy).toHaveBeenCalledWith(middleware);
            expect(promotionsSpy).toHaveBeenCalledWith(middleware);
            expect(searchSpy).toHaveBeenCalledWith(middleware);
            expect(seoSpy).toHaveBeenCalledWith(middleware);
            expect(storesSpy).toHaveBeenCalledWith(middleware);
        });

        it('should apply multiple middlewares to all clients', () => {
            const clients = createCommerceApiClients(defaultConfig);

            const middleware1: Middleware = { onRequest: vi.fn((req) => req) };
            const middleware2: Middleware = { onResponse: vi.fn((res) => res) };

            // Should not throw
            clients.use(middleware1);
            clients.use(middleware2);

            // Verify both middlewares were applied (we can't directly check,
            // but we can verify no errors occurred)
            expect(clients.shopperProducts).toBeDefined();
        });
    });

    describe('client types', () => {
        it('should return properly typed Clients object', () => {
            const clients: Clients = createCommerceApiClients(defaultConfig);

            // Type checking - these should compile without errors
            expect(clients.shopperAvailability).toBeDefined();
            expect(clients.shopperBasketsV1).toBeDefined();
            expect(clients.shopperBasketsV2).toBeDefined();
            expect(clients.shopperConsents).toBeDefined();
            expect(clients.shopperContext).toBeDefined();
            expect(clients.shopperCustomers).toBeDefined();
            expect(clients.shopperDeliveryEstimates).toBeDefined();
            expect(clients.shopperExperience).toBeDefined();
            expect(clients.shopperGiftCertificates).toBeDefined();
            expect(clients.shopperLogin).toBeDefined();
            expect(clients.shopperOrders).toBeDefined();
            expect(clients.shopperProducts).toBeDefined();
            expect(clients.shopperPromotions).toBeDefined();
            expect(clients.shopperSearch).toBeDefined();
            expect(clients.shopperSeo).toBeDefined();
            expect(clients.shopperStores).toBeDefined();
            expect(clients.use).toBeDefined();
        });
    });

    describe('type safety and runtime integration tests', () => {
        // Type mockFetch as Mock with fetch signature for Vitest 4.x compatibility
        let mockFetch: Mock<typeof fetch>;

        // Helper to create a proper mock Response object
        const createMockResponse = (data: unknown, status = 200, ok = true) => {
            const response = {
                ok,
                status,
                statusText: ok ? 'OK' : 'Error',
                headers: new Headers({ 'content-type': 'application/json' }),
                json: () => Promise.resolve(data),
                text: () => Promise.resolve(JSON.stringify(data)),
                blob: () => Promise.resolve(new Blob([JSON.stringify(data)])),
                arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
                clone: () => createMockResponse(data, status, ok),
            };
            return response as Response;
        };

        beforeEach(() => {
            mockFetch = vi.fn();
        });

        describe('GET requests - shopperProducts.getProducts', () => {
            it('should call underlying GET method with correct parameters', async () => {
                mockFetch.mockResolvedValue(createMockResponse({ data: [] }));

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                await clients.shopperProducts.getProducts({
                    params: {
                        path: { organizationId: 'org123' },
                        query: { siteId: 'RefArch', ids: ['product1', 'product2'] },
                    },
                });

                expect(mockFetch).toHaveBeenCalledTimes(1);
                const [request] = mockFetch.mock.calls[0];
                const url = request instanceof Request ? request.url : String(request);
                expect(url).toContain('/organizations/org123/products');
                expect(url).toContain('siteId=RefArch');
                expect(url).toContain('ids=product1');
            });

            it('should work with optional query parameters', async () => {
                mockFetch.mockResolvedValue(createMockResponse({ data: [] }));

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                await clients.shopperProducts.getProducts({
                    params: {
                        path: { organizationId: 'org123' },
                        query: {
                            siteId: 'RefArch',
                            ids: ['product1'],
                            allImages: true,
                        },
                    },
                });

                expect(mockFetch).toHaveBeenCalledTimes(1);
            });
        });

        describe('GET requests with path params - shopperProducts.getProduct', () => {
            it('should call underlying GET method with path parameters', async () => {
                mockFetch.mockResolvedValue({
                    ok: true,
                    status: 200,
                    headers: new Headers({ 'content-type': 'application/json' }),
                    json: () => Promise.resolve({ id: 'product123' }),
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                await clients.shopperProducts.getProduct({
                    params: {
                        path: { organizationId: 'org123', id: 'product123' },
                        query: { siteId: 'RefArch' },
                    },
                });

                expect(mockFetch).toHaveBeenCalledTimes(1);
                const [request] = mockFetch.mock.calls[0];
                const url = request instanceof Request ? request.url : String(request);
                expect(url).toContain('/organizations/org123/products/product123');
            });

            /*
             * Type safety tests - these should fail at compile time:
             * - Missing required path parameter id
             * - Wrong type for id (number instead of string)
             * These are validated by TypeScript, see proxy-types.test-d.ts
             */
        });

        describe('POST requests - shopperBaskets.createBasket', () => {
            it('should call underlying POST method', async () => {
                mockFetch.mockResolvedValue({
                    ok: true,
                    status: 201,
                    headers: new Headers({ 'content-type': 'application/json' }),
                    json: () => Promise.resolve({ basketId: 'basket123' }),
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                await clients.shopperBasketsV1.createBasket({
                    params: {
                        path: { organizationId: 'org123' },
                        query: { siteId: 'RefArch' },
                    },
                    body: {},
                });

                expect(mockFetch).toHaveBeenCalledTimes(1);
                const [request] = mockFetch.mock.calls[0];
                const url = request instanceof Request ? request.url : String(request);
                expect(url).toContain('/organizations/org123/baskets');
                if (request instanceof Request) {
                    expect(request.method).toBe('POST');
                }
            });
        });

        describe('POST requests with body - shopperBaskets.addItemToBasket', () => {
            it('should call underlying POST method with body', async () => {
                mockFetch.mockResolvedValue({
                    ok: true,
                    status: 200,
                    headers: new Headers({ 'content-type': 'application/json' }),
                    json: () => Promise.resolve({ basketId: 'basket123' }),
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                await clients.shopperBasketsV1.addItemToBasket({
                    params: {
                        path: { organizationId: 'org123', basketId: 'basket123' },
                        query: { siteId: 'RefArch' },
                    },
                    body: [{ productId: 'product123', quantity: 1 }],
                });

                expect(mockFetch).toHaveBeenCalledTimes(1);
                const [request] = mockFetch.mock.calls[0];
                const url = request instanceof Request ? request.url : String(request);
                expect(url).toContain('/baskets/basket123/items');
                if (request instanceof Request) {
                    expect(request.method).toBe('POST');
                }
            });

            /*
             * Type safety: TypeScript enforces body must be an array
             * See proxy-types.test-d.ts for compile-time validation
             */
        });

        describe('PATCH requests - shopperBaskets.updateBasket', () => {
            it('should call underlying PATCH method', async () => {
                mockFetch.mockResolvedValue({
                    ok: true,
                    status: 200,
                    headers: new Headers({ 'content-type': 'application/json' }),
                    json: () => Promise.resolve({ basketId: 'basket123' }),
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                await clients.shopperBasketsV1.updateBasket({
                    params: {
                        path: { organizationId: 'org123', basketId: 'basket123' },
                        query: { siteId: 'RefArch' },
                    },
                    body: {},
                });

                expect(mockFetch).toHaveBeenCalledTimes(1);
                const [request] = mockFetch.mock.calls[0];
                if (request instanceof Request) {
                    expect(request.method).toBe('PATCH');
                }
            });
        });

        describe('PUT requests - shopperBaskets.updateBillingAddressForBasket', () => {
            it('should call underlying PUT method', async () => {
                mockFetch.mockResolvedValue({
                    ok: true,
                    status: 200,
                    headers: new Headers({ 'content-type': 'application/json' }),
                    json: () => Promise.resolve({ basketId: 'basket123' }),
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                await clients.shopperBasketsV1.updateBillingAddressForBasket({
                    params: {
                        path: { organizationId: 'org123', basketId: 'basket123' },
                        query: { siteId: 'RefArch' },
                    },
                    body: {
                        address1: '123 Main St',
                        city: 'Boston',
                        countryCode: 'US',
                        firstName: 'John',
                        lastName: 'Doe',
                        postalCode: '02101',
                    },
                });

                expect(mockFetch).toHaveBeenCalledTimes(1);
                const [request] = mockFetch.mock.calls[0];
                if (request instanceof Request) {
                    expect(request.method).toBe('PUT');
                }
            });
        });

        describe('DELETE requests - shopperBaskets.deleteBasket', () => {
            it('should call underlying DELETE method', async () => {
                mockFetch.mockResolvedValue({
                    ok: true,
                    status: 204,
                    headers: new Headers(),
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                await clients.shopperBasketsV1.deleteBasket({
                    params: {
                        path: { organizationId: 'org123', basketId: 'basket123' },
                        query: { siteId: 'RefArch' },
                    },
                });

                expect(mockFetch).toHaveBeenCalledTimes(1);
                const [request] = mockFetch.mock.calls[0];
                if (request instanceof Request) {
                    expect(request.method).toBe('DELETE');
                }
            });

            /*
             * Type safety: TypeScript enforces required basketId parameter
             * See proxy-types.test-d.ts for compile-time validation
             */
        });

        describe('DELETE with multiple path params - shopperBaskets.removeItemFromBasket', () => {
            it('should call underlying DELETE method with all path params', async () => {
                mockFetch.mockResolvedValue({
                    ok: true,
                    status: 200,
                    headers: new Headers({ 'content-type': 'application/json' }),
                    json: () => Promise.resolve({ basketId: 'basket123' }),
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                await clients.shopperBasketsV1.removeItemFromBasket({
                    params: {
                        path: {
                            organizationId: 'org123',
                            basketId: 'basket123',
                            itemId: 'item123',
                        },
                        query: { siteId: 'RefArch' },
                    },
                });

                expect(mockFetch).toHaveBeenCalledTimes(1);
                const [request] = mockFetch.mock.calls[0];
                const url = request instanceof Request ? request.url : String(request);
                expect(url).toContain('/baskets/basket123/items/item123');
            });
        });

        describe('custom headers and options', () => {
            it('should pass custom headers through', async () => {
                mockFetch.mockResolvedValue({
                    ok: true,
                    status: 200,
                    headers: new Headers({ 'content-type': 'application/json' }),
                    json: () => Promise.resolve({ data: [] }),
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                await clients.shopperProducts.getProducts({
                    params: {
                        path: { organizationId: 'org123' },
                        query: { siteId: 'RefArch', ids: ['product1'] },
                    },
                    headers: {
                        Authorization: 'Bearer token123',
                    },
                });

                expect(mockFetch).toHaveBeenCalledTimes(1);
                const [request] = mockFetch.mock.calls[0];
                if (request instanceof Request) {
                    expect(request.headers.get('Authorization')).toBe('Bearer token123');
                }
            });

            it('ignores a per-call baseUrl override and keeps the configured origin', async () => {
                // baseUrl is fixed at client creation. Honoring a per-call override would let a
                // caller point the request at another origin while the guard validates against
                // that same caller-chosen origin, so the override is dropped.
                mockFetch.mockResolvedValue({
                    ok: true,
                    status: 200,
                    headers: new Headers({ 'content-type': 'application/json' }),
                    json: () => Promise.resolve({ data: [] }),
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                await clients.shopperProducts.getProducts({
                    params: {
                        path: { organizationId: 'org123' },
                        query: { siteId: 'RefArch', ids: ['product1'] },
                    },
                    baseUrl: 'https://custom.api.com',
                });

                expect(mockFetch).toHaveBeenCalledTimes(1);
                const [request] = mockFetch.mock.calls[0];
                const url = request instanceof Request ? request.url : String(request);
                expect(url).not.toContain('custom.api.com');
                expect(url).toContain('test.commercecloud.salesforce.com');
            });
        });

        describe('response handling', () => {
            it('should return data and response on successful response', async () => {
                const mockData = { total: 10, data: [{ id: 'product1' }] };
                mockFetch.mockResolvedValue({
                    ok: true,
                    status: 200,
                    statusText: 'OK',
                    headers: new Headers({ 'content-type': 'application/json' }),
                    json: () => Promise.resolve(mockData),
                    url: 'https://test.commercecloud.salesforce.com/product/shopper-products/v1/organizations/org123/products',
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                const result = await clients.shopperProducts.getProducts({
                    params: {
                        path: { organizationId: 'org123' },
                        query: { siteId: 'RefArch', ids: ['product1'] },
                    },
                });

                expect(result.data).toEqual(mockData);
                expect(result.response).toBeDefined();
                expect(result.response.status).toBe(200);
                expect(result).not.toHaveProperty('error');
            });

            it('should throw ApiError on failed response', async () => {
                const errorData = { message: 'Not found', code: 'PRODUCT_NOT_FOUND' };
                mockFetch.mockResolvedValue({
                    ok: false,
                    status: 404,
                    statusText: 'Not Found',
                    headers: new Headers({ 'content-type': 'application/json' }),
                    json: () => Promise.resolve(errorData),
                    text: () => Promise.resolve(JSON.stringify(errorData)),
                    url: 'https://test.commercecloud.salesforce.com/product/shopper-products/v1/organizations/org123/products/invalid',
                    clone() {
                        return this;
                    },
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                await expect(async () => {
                    await clients.shopperProducts.getProduct({
                        params: {
                            path: { organizationId: 'org123', id: 'invalid' },
                            query: { siteId: 'RefArch' },
                        },
                    });
                }).rejects.toThrow(ApiError);
            });

            it('should throw ApiError with correct error details', async () => {
                // RFC 7807 error format
                const errorData = {
                    type: 'ForbiddenException',
                    title: 'Forbidden',
                    detail: 'Authenticated user does not have access to this resource',
                };
                const errorHeaders = new Headers({
                    'content-type': 'application/json',
                    'www-authenticate': 'Bearer realm="example"',
                });
                mockFetch.mockResolvedValue({
                    ok: false,
                    status: 403,
                    statusText: 'Forbidden',
                    headers: errorHeaders,
                    json: () => Promise.resolve(errorData),
                    text: () => Promise.resolve(JSON.stringify(errorData)),
                    url: 'https://test.commercecloud.salesforce.com/shopper/baskets/v1/organizations/org123/baskets',
                    clone() {
                        return this;
                    },
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                try {
                    await clients.shopperBasketsV1.createBasket({
                        params: {
                            path: { organizationId: 'org123' },
                            query: { siteId: 'RefArch' },
                        },
                        body: {},
                    });
                    expect.fail('Should have thrown ApiError');
                } catch (error) {
                    expect(error).toBeInstanceOf(ApiError);
                    const apiError = error as ApiError;
                    expect(apiError.status).toBe(403);
                    expect(apiError.statusText).toBe('Forbidden');
                    expect(apiError.body).toEqual(errorData);
                    expect(apiError.rawBody).toBe(JSON.stringify(errorData));
                    expect(apiError.headers).toBe(errorHeaders);
                    expect(apiError.method).toBe('POST');
                    expect(apiError.url).toContain('/baskets');
                }
            });

            it('should provide access to response headers on success', async () => {
                const mockData = { id: 'basket123' };
                const responseHeaders = new Headers({
                    'content-type': 'application/json',
                    etag: '"abc123"',
                    'x-custom-header': 'custom-value',
                });
                mockFetch.mockResolvedValue({
                    ok: true,
                    status: 201,
                    statusText: 'Created',
                    headers: responseHeaders,
                    json: () => Promise.resolve(mockData),
                    url: 'https://test.commercecloud.salesforce.com/shopper/baskets/v1/organizations/org123/baskets',
                } as Response);

                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    fetch: mockFetch,
                });

                const result = await clients.shopperBasketsV1.createBasket({
                    params: {
                        path: { organizationId: 'org123' },
                        query: { siteId: 'RefArch' },
                    },
                    body: {},
                });

                expect(result.data).toEqual(mockData);
                expect(result.response.headers.get('etag')).toBe('"abc123"');
                expect(result.response.headers.get('x-custom-header')).toBe('custom-value');
            });
        });
    });

    describe('proxyHost (workspace mode)', () => {
        it('should strip f_ecom_ prefix from organizationId when proxyHost is set', () => {
            const mockFetch = vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                headers: new Headers({ 'content-type': 'application/json' }),
                json: () => Promise.resolve({}),
            } as Response);

            const clients = createCommerceApiClients({
                ...defaultConfig,
                organizationId: 'f_ecom_zzzz_s01',
                proxyHost: 'https://scw:25010',
                fetch: mockFetch,
            });

            // Clients should be created
            expect(clients.shopperProducts).toBeDefined();
            expect(clients.auth).toBeDefined();
        });

        it('should register org ID rewriting middleware when proxyHost is set', async () => {
            const mockFetch = vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                headers: new Headers({ 'content-type': 'application/json' }),
                json: () => Promise.resolve({ data: [] }),
            } as Response);

            const clients = createCommerceApiClients({
                ...defaultConfig,
                organizationId: 'f_ecom_zzzz_s01',
                proxyHost: 'https://scw:25010',
                fetch: mockFetch,
            });

            // Make a product API call — the middleware should rewrite the org ID
            await clients.shopperProducts.getProducts({
                params: {
                    query: { ids: ['p1'] },
                },
            });

            expect(mockFetch).toHaveBeenCalledTimes(1);
            const [request] = mockFetch.mock.calls[0];
            const url = request instanceof Request ? request.url : String(request);
            // Non-SLAS endpoint should have full org ID restored
            expect(url).toContain('/organizations/f_ecom_zzzz_s01/');
        });

        it('should NOT rewrite org ID for SLAS auth endpoints', async () => {
            const mockFetch = vi.fn().mockResolvedValue({
                ok: true,
                status: 303,
                headers: new Headers({
                    location: 'https://example.com/callback?code=abc&usid=123',
                }),
                json: () => Promise.resolve({}),
            } as Response);

            const clients = createCommerceApiClients({
                ...defaultConfig,
                organizationId: 'f_ecom_zzzz_s01',
                proxyHost: 'https://scw:25010',
                fetch: mockFetch,
            });

            // Call an SLAS endpoint
            await clients.shopperLogin.authorizeCustomer({
                params: {
                    query: {
                        client_id: clientId,
                        channel_id: siteId,
                        redirect_uri: redirectUri,
                        response_type: 'code',
                    },
                },
                redirect: 'manual',
            });

            expect(mockFetch).toHaveBeenCalledTimes(1);
            const [request] = mockFetch.mock.calls[0];
            const url = request instanceof Request ? request.url : String(request);
            // SLAS auth endpoint should keep stripped org ID
            expect(url).toContain('/organizations/zzzz_s01/');
            expect(url).not.toContain('/organizations/f_ecom_zzzz_s01/');
        });

        it('should not register middleware when proxyHost is not set', async () => {
            const mockFetch = vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                headers: new Headers({ 'content-type': 'application/json' }),
                json: () => Promise.resolve({ data: [] }),
            } as Response);

            const clients = createCommerceApiClients({
                ...defaultConfig,
                organizationId: 'f_ecom_zzzz_s01',
                fetch: mockFetch,
            });

            await clients.shopperProducts.getProducts({
                params: {
                    query: { ids: ['p1'] },
                },
            });

            expect(mockFetch).toHaveBeenCalledTimes(1);
            const [request] = mockFetch.mock.calls[0];
            const url = request instanceof Request ? request.url : String(request);
            // Without proxyHost, org ID should remain as-is
            expect(url).toContain('/organizations/f_ecom_zzzz_s01/');
        });
    });

    describe('Cloudflare', () => {
        const SECRET = 'private-slas-secret';
        const BASIC = `Basic ${btoa(`${clientId}:${SECRET}`)}`;

        const json = (body: unknown, status = 200) =>
            new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
        const tokenResponse = (accessToken: string) =>
            json({
                access_token: accessToken,
                refresh_token: 'refresh-1',
                expires_in: 1800,
                token_type: 'BEARER',
                usid: 'usid-1',
                customer_id: 'customer-1',
                enc_user_id: 'enc-1',
                id_token: '',
                idp_access_token: '',
                refresh_token_expires_in: 7776000,
            });

        /** Stand-in for SLAS, reached by the user worker over direct HTTPS. */
        function slasResponse(request: Request): Response {
            const { pathname } = new URL(request.url);
            if (pathname.endsWith('/oauth2/authorize') || pathname.endsWith('/oauth2/login')) {
                return new Response(null, {
                    status: 303,
                    headers: { location: `${redirectUri}?code=auth-code&usid=usid-1` },
                });
            }
            if (pathname.endsWith('/oauth2/token') || pathname.endsWith('/oauth2/passwordless/token')) {
                return tokenResponse('shopper-token');
            }
            return json({});
        }

        type SentRequest = { url: string; method: string; headers: Headers; body: string };
        async function capture(request: Request): Promise<SentRequest> {
            return {
                url: request.url,
                method: request.method,
                headers: request.headers,
                body: request.body ? await request.clone().text() : '',
            };
        }

        /**
         * A platform-context stub shaped like a remote-call stub: every property read returns a function.
         * Reads other than `scapi.fetch` are recorded so tests can assert no SLAS RPC is ever used.
         */
        function setup() {
            const fetchScapi = vi.fn((_path: string, _options?: unknown) =>
                Promise.resolve(json({ id: 'product123' }))
            );
            const otherReads: string[] = [];
            const platformContext = new Proxy({} as CloudflarePlatformContext, {
                get(_target, prop) {
                    if (prop === 'scapi') return { fetch: fetchScapi };
                    otherReads.push(String(prop));
                    return vi.fn();
                },
            });
            const slasRequests: SentRequest[] = [];
            const directFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
                const request = new Request(input as RequestInfo, init);
                slasRequests.push(await capture(request));
                return slasResponse(request);
            });
            const configuredFetch = vi.fn();
            return { fetchScapi, otherReads, platformContext, slasRequests, directFetch, configuredFetch };
        }

        const inCloudflare = <T>(
            platformContext: CloudflarePlatformContext,
            fn: () => Promise<T>,
            scope: { clientIp?: string } = {}
        ) => runWithCloudflareContext(platformContext, fn, scope);

        const formBody = (request: SentRequest) => new URLSearchParams(request.body);
        const allSentToPlatform = (fetchScapi: Mock) => JSON.stringify(fetchScapi.mock.calls);

        beforeEach(() => {
            resetClientContextTokenCacheForTests();
        });

        afterEach(() => {
            vi.restoreAllMocks();
        });

        describe('private client: registered-shopper flows match Lambda', () => {
            it('runs every SLAS flow directly against SLAS, with channel_id, and never through env.PLATFORM', async () => {
                const { fetchScapi, otherReads, platformContext, slasRequests, configuredFetch } = setup();

                await inCloudflare(platformContext, async () => {
                    const clients = createCommerceApiClients({
                        ...defaultConfig,
                        clientSecret: SECRET,
                        fetch: configuredFetch,
                    });

                    await clients.auth.loginWithCredentials({ username: 'shopper@example.com', password: 'pw' });
                    await clients.auth.refreshToken({ refreshToken: 'refresh-1' });
                    await clients.auth.social.exchangeCode({ code: 'c', codeVerifier: 'cv', redirectUri });
                    await clients.auth.passwordless.authorize({ userId: 'shopper@example.com', mode: 'email' });
                    await clients.auth.passwordless.exchangeToken({
                        pwdlessLoginToken: 'otp',
                        loginId: 'shopper@example.com',
                    });
                    await clients.auth.password.requestReset({ userId: 'shopper@example.com', mode: 'email' });
                    await clients.auth.password.reset({ userId: 'shopper@example.com', token: 't', newPassword: 'np' });
                    await clients.auth.logout({ accessToken: 'shopper-token', refreshToken: 'refresh-1' });
                });

                // Criterion 1: no SLAS method on env.PLATFORM, and no SLAS traffic through scapi.fetch.
                expect(otherReads).toEqual([]);
                expect(fetchScapi).not.toHaveBeenCalled();
                expect(configuredFetch).not.toHaveBeenCalled();
                expect(slasRequests.every((r) => new URL(r.url).pathname.includes('/shopper/auth/'))).toBe(true);

                const byPath = (suffix: string) => slasRequests.filter((r) => new URL(r.url).pathname.endsWith(suffix));

                // Credentials login: shopper credentials on /login, client secret only in x-slas-client-auth.
                const [login] = byPath('/oauth2/login');
                expect(login.headers.get('authorization')).toBe(`Basic ${btoa('shopper@example.com:pw')}`);
                expect(formBody(login).get('channel_id')).toBe(siteId);

                // Token exchanges (code, refresh, social) are signed with the client secret and carry channel_id.
                const tokenCalls = byPath('/oauth2/token');
                expect(tokenCalls.length).toBeGreaterThanOrEqual(3);
                for (const call of tokenCalls) {
                    expect(call.headers.get('authorization')).toBe(BASIC);
                    expect(formBody(call).get('channel_id')).toBe(siteId);
                }
                expect(tokenCalls.map((c) => formBody(c).get('grant_type'))).toEqual(
                    expect.arrayContaining(['authorization_code_pkce', 'refresh_token'])
                );

                // Passwordless: authorize is signed and carries channel_id ...
                const [pwdlessLogin] = byPath('/oauth2/passwordless/login');
                expect(pwdlessLogin.headers.get('authorization')).toBe(BASIC);
                expect(formBody(pwdlessLogin).get('channel_id')).toBe(siteId);
                // ... and the token exchange is the documented channel_id exception: same path as Lambda.
                const [pwdlessToken] = byPath('/oauth2/passwordless/token');
                expect(pwdlessToken.headers.get('authorization')).toBe(BASIC);

                // Password reset is signed with the client secret.
                for (const call of [...byPath('/oauth2/password/reset'), ...byPath('/oauth2/password/action')]) {
                    expect(call.headers.get('authorization')).toBe(BASIC);
                }
                expect(byPath('/oauth2/password/reset')).toHaveLength(1);
                expect(byPath('/oauth2/password/action')).toHaveLength(1);

                // Logout uses the shopper's bearer token.
                const [logout] = byPath('/oauth2/logout');
                expect(logout.headers.get('authorization')).toBe('Bearer shopper-token');
            });

            it("sends SCAPI calls through scapi.fetch with the shopper's own token and never the secret", async () => {
                const { fetchScapi, platformContext } = setup();

                await inCloudflare(platformContext, async () => {
                    const clients = createCommerceApiClients({
                        ...defaultConfig,
                        clientSecret: SECRET,
                        getRequestAuth: () =>
                            Promise.resolve({ type: 'registered' as const, accessToken: 'registered-token' }),
                    });
                    await clients.shopperProducts.getProduct({ params: { path: { id: 'product123' } } });
                });

                expect(fetchScapi).toHaveBeenCalledOnce();
                const [path, options] = fetchScapi.mock.calls[0] as [string, { headers: Record<string, string> }];
                expect(path).toContain('/products/product123');
                expect(options.headers.authorization).toBe('Bearer registered-token');
                // Criterion 6: the platform never sees the secret or Basic client credentials.
                expect(allSentToPlatform(fetchScapi)).not.toContain(SECRET);
                expect(allSentToPlatform(fetchScapi)).not.toContain(btoa(`${clientId}:${SECRET}`));
                expect(allSentToPlatform(fetchScapi)).not.toMatch(/Basic /);
            });

            it('rejects a SCAPI call that has no token instead of sending it unauthenticated', async () => {
                const { fetchScapi, platformContext } = setup();

                await inCloudflare(platformContext, async () => {
                    const clients = createCommerceApiClients({ ...defaultConfig, clientSecret: SECRET });
                    await expect(
                        clients.shopperProducts.getProduct({ params: { path: { id: 'product123' } } })
                    ).rejects.toThrow(/has no Authorization header/);
                });

                expect(fetchScapi).not.toHaveBeenCalled();
            });
        });

        describe('private client: CCT guests', () => {
            it('mints one CCT directly against SLAS, caches it, and sends it with the guest headers', async () => {
                const { fetchScapi, otherReads, platformContext, slasRequests } = setup();

                await inCloudflare(
                    platformContext,
                    async () => {
                        const clients = createCommerceApiClients({
                            ...defaultConfig,
                            clientSecret: SECRET,
                            clientContextTokenEnabled: true,
                            getRequestAuth: () =>
                                Promise.resolve({
                                    type: 'client-context-token' as const,
                                    usid: 'guest-usid' as never,
                                    dnt: '1',
                                }),
                        });
                        await Promise.all([
                            clients.shopperProducts.getProduct({ params: { path: { id: 'product123' } } }),
                            clients.shopperProducts.getProduct({ params: { path: { id: 'product456' } } }),
                        ]);
                        await clients.shopperProducts.getProduct({ params: { path: { id: 'product789' } } });
                    },
                    { clientIp: '203.0.113.7' }
                );

                // One mint for three calls (concurrent + sequential), sent directly, signed with the secret.
                expect(slasRequests).toHaveLength(1);
                const [mint] = slasRequests;
                expect(new URL(mint.url).pathname).toMatch(/\/shopper\/auth\/v1\/organizations\/.+\/oauth2\/token$/);
                expect(mint.headers.get('authorization')).toBe(BASIC);
                expect(formBody(mint).get('grant_type')).toBe('client_credentials');
                expect(formBody(mint).get('hint')).toBe('client_context');
                expect(formBody(mint).get('channel_id')).toBe(siteId);

                // Criteria 3 and 4: every SCAPI call carries the CCT and the guest headers.
                expect(fetchScapi).toHaveBeenCalledTimes(3);
                for (const [, options] of fetchScapi.mock.calls as Array<
                    [string, { headers: Record<string, string> }]
                >) {
                    expect(options.headers.authorization).toBe('Bearer shopper-token');
                    expect(options.headers.sfdc_usid).toBe('guest-usid');
                    expect(options.headers.dnt).toBe('1');
                    expect(JSON.parse(options.headers.sfdc_shopper_context)).toEqual({ clientIp: '203.0.113.7' });
                }
                expect(allSentToPlatform(fetchScapi)).not.toContain(SECRET);
                expect(allSentToPlatform(fetchScapi)).not.toMatch(/Basic /);
                expect(otherReads).toEqual([]);
            });
        });

        describe('public client (no secret)', () => {
            it('mints a per-shopper guest token with public PKCE and no CCT, directly against SLAS', async () => {
                const { fetchScapi, otherReads, platformContext, slasRequests } = setup();

                await inCloudflare(platformContext, async () => {
                    const clients = createCommerceApiClients({ ...defaultConfig });
                    const tokens = await clients.auth.loginAsGuest();
                    expect(tokens.access_token).toBe('shopper-token');
                    expect(tokens.refresh_token).toBe('refresh-1');
                });

                const paths = slasRequests.map((r) => new URL(r.url).pathname);
                expect(paths.some((p) => p.endsWith('/oauth2/authorize'))).toBe(true);
                const tokenCall = slasRequests.find((r) => new URL(r.url).pathname.endsWith('/oauth2/token'));
                expect(tokenCall).toBeDefined();
                const tokenForm = formBody(tokenCall as SentRequest);
                expect(tokenForm.get('grant_type')).toBe('authorization_code_pkce');
                expect(tokenForm.get('hint')).not.toBe('client_context');
                expect(slasRequests.some((r) => r.headers.get('authorization')?.startsWith('Basic '))).toBe(false);
                expect(fetchScapi).not.toHaveBeenCalled();
                expect(otherReads).toEqual([]);
            });

            it("sends guest SCAPI calls with the shopper's own token and no CCT guest headers", async () => {
                const { fetchScapi, platformContext } = setup();

                await inCloudflare(
                    platformContext,
                    async () => {
                        const clients = createCommerceApiClients({
                            ...defaultConfig,
                            getRequestAuth: () =>
                                Promise.resolve({ type: 'legacy-guest' as const, accessToken: 'guest-token' }),
                        });
                        await clients.shopperProducts.getProduct({ params: { path: { id: 'product123' } } });
                    },
                    { clientIp: '203.0.113.7' }
                );

                const [, options] = fetchScapi.mock.calls[0] as [string, { headers: Record<string, string> }];
                expect(options.headers.authorization).toBe('Bearer guest-token');
                expect(options.headers.sfdc_usid).toBeUndefined();
                expect(options.headers.sfdc_shopper_context).toBeUndefined();
            });

            it('uses the public flows for registered login, refresh, and logout', async () => {
                const { platformContext, slasRequests } = setup();

                await inCloudflare(platformContext, async () => {
                    const clients = createCommerceApiClients({ ...defaultConfig });
                    await clients.auth.loginWithCredentials({ username: 'shopper@example.com', password: 'pw' });
                    await clients.auth.refreshToken({ refreshToken: 'refresh-1' });
                    await clients.auth.logout({ accessToken: 'shopper-token', refreshToken: 'refresh-1' });
                });

                const tokenCalls = slasRequests.filter((r) => new URL(r.url).pathname.endsWith('/oauth2/token'));
                expect(tokenCalls.map((c) => formBody(c).get('grant_type'))).toEqual([
                    'authorization_code_pkce',
                    'refresh_token',
                ]);
                for (const call of tokenCalls) {
                    expect(call.headers.get('authorization')).toBeNull();
                    expect(formBody(call).get('client_id')).toBe(clientId);
                }
                expect(slasRequests.some((r) => new URL(r.url).pathname.endsWith('/oauth2/logout'))).toBe(true);
            });

            it('rejects passwordless without a secret and sends password reset unsigned, as on Lambda', async () => {
                const { fetchScapi, platformContext, slasRequests } = setup();

                await inCloudflare(platformContext, async () => {
                    const clients = createCommerceApiClients({ ...defaultConfig });
                    await expect(
                        clients.auth.passwordless.authorize({ userId: 'shopper@example.com', mode: 'email' })
                    ).rejects.toThrow('Client secret is required for passwordless login');
                    await clients.auth.password.requestReset({ userId: 'shopper@example.com', mode: 'email' });
                });

                expect(slasRequests).toHaveLength(1);
                const [reset] = slasRequests;
                expect(new URL(reset.url).pathname).toMatch(/\/oauth2\/password\/reset$/);
                expect(reset.headers.get('authorization')).toBeNull();
                expect(fetchScapi).not.toHaveBeenCalled();
            });

            it('logs the likely misconfiguration when SLAS rejects the client as invalid', async () => {
                const { platformContext, directFetch } = setup();
                directFetch.mockImplementation(() =>
                    Promise.resolve(
                        json({ error: 'invalid_client', error_description: 'Client authentication failed' }, 401)
                    )
                );
                const authLogger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };

                await inCloudflare(platformContext, async () => {
                    const clients = createCommerceApiClients({ ...defaultConfig, authLogger });
                    await expect(clients.auth.refreshToken({ refreshToken: 'refresh-1' })).rejects.toThrow();
                });

                expect(authLogger.error).toHaveBeenCalledWith(
                    expect.stringContaining('no COMMERCE_API_SLAS_SECRET is set'),
                    { status: 401 }
                );
            });

            it('does not log the public-client hint when a secret is configured', async () => {
                const { platformContext, directFetch } = setup();
                directFetch.mockImplementation(() => Promise.resolve(json({ error: 'invalid_client' }, 401)));
                const authLogger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };

                await inCloudflare(platformContext, async () => {
                    const clients = createCommerceApiClients({ ...defaultConfig, clientSecret: SECRET, authLogger });
                    await expect(clients.auth.refreshToken({ refreshToken: 'refresh-1' })).rejects.toThrow();
                });

                expect(authLogger.error).not.toHaveBeenCalledWith(
                    expect.stringContaining('COMMERCE_API_SLAS_SECRET'),
                    expect.anything()
                );
                expect(JSON.stringify(authLogger.error.mock.calls)).not.toContain(SECRET);
            });
        });

        describe('Lambda regression (no Cloudflare context)', () => {
            it('sends SLAS and SCAPI calls through the configured fetch, exactly as before', async () => {
                const { fetchScapi, directFetch } = setup();
                const configuredFetch = vi.fn((input: Request) =>
                    Promise.resolve(
                        new URL(input.url).pathname.includes('/shopper/auth/')
                            ? slasResponse(input)
                            : json({ id: 'product123' })
                    )
                );
                const clients = createCommerceApiClients({
                    ...defaultConfig,
                    clientSecret: SECRET,
                    fetch: configuredFetch,
                    getRequestAuth: () =>
                        Promise.resolve({ type: 'legacy-guest' as const, accessToken: 'guest-token' }),
                });

                const guest = await clients.auth.loginAsGuest();
                await clients.shopperProducts.getProduct({ params: { path: { id: 'product123' } } });

                expect(guest.access_token).toBe('shopper-token');
                const [guestMint, productCall] = configuredFetch.mock.calls.map(([request]) => request);
                expect(guestMint.headers.get('authorization')).toBe(BASIC);
                expect(new URLSearchParams(await guestMint.clone().text()).get('grant_type')).toBe(
                    'client_credentials'
                );
                expect(productCall.headers.get('authorization')).toBe('Bearer guest-token');
                expect(fetchScapi).not.toHaveBeenCalled();
                expect(directFetch).not.toHaveBeenCalled();
            });
        });

        describe('Cloudflare SCAPI fetch wiring', () => {
            const makeFakeCloudflareContext = () => ({ scapi: { fetch: vi.fn() } });
            // Every non-SLAS call on Cloudflare must carry the shopper's token.
            const authedConfig = {
                ...defaultConfig,
                getRequestAuth: () => Promise.resolve({ type: 'legacy-guest' as const, accessToken: 'guest-token' }),
            };
            const productResponse = () =>
                new Response(JSON.stringify({ id: 'product123' }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            const getProduct = (clients: ReturnType<typeof createCommerceApiClients>) =>
                clients.shopperProducts.getProduct({
                    params: {
                        path: { organizationId: 'org123', id: 'product123' },
                        query: { siteId: 'RefArch' },
                    },
                });

            it('routes a built-in GET call through scapi.fetch when no fetch is configured', async () => {
                const fakeCloudflare = makeFakeCloudflareContext();
                fakeCloudflare.scapi.fetch.mockResolvedValue(productResponse());

                await runWithCloudflareContext(fakeCloudflare as unknown as CloudflarePlatformContext, async () => {
                    await getProduct(createCommerceApiClients(authedConfig));
                });

                expect(fakeCloudflare.scapi.fetch).toHaveBeenCalledOnce();
                const [path] = fakeCloudflare.scapi.fetch.mock.calls[0] as [string];
                expect(path).toContain('/organizations/org123/products/product123');
            });

            it('honors a fetch built by wrapPlatformFetch: its layer runs and its base is scapi.fetch', async () => {
                const fakeCloudflare = makeFakeCloudflareContext();
                fakeCloudflare.scapi.fetch.mockResolvedValue(productResponse());
                const layerRan = vi.fn();

                await runWithCloudflareContext(fakeCloudflare as unknown as CloudflarePlatformContext, async () => {
                    const wrapped = wrapPlatformFetch((transport) => (input, init) => {
                        layerRan();
                        return transport(input, init);
                    });
                    await getProduct(createCommerceApiClients({ ...authedConfig, fetch: wrapped }));
                });

                expect(layerRan).toHaveBeenCalledOnce();
                expect(fakeCloudflare.scapi.fetch).toHaveBeenCalledOnce();
            });

            it('replaces a fetch that wrapPlatformFetch built outside the context, whose base is globalThis.fetch', async () => {
                const fakeCloudflare = makeFakeCloudflareContext();
                fakeCloudflare.scapi.fetch.mockResolvedValue(productResponse());
                const globalFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(productResponse());
                try {
                    const wrapped = wrapPlatformFetch((transport) => (input, init) => transport(input, init));

                    await runWithCloudflareContext(fakeCloudflare as unknown as CloudflarePlatformContext, async () => {
                        await getProduct(createCommerceApiClients({ ...authedConfig, fetch: wrapped }));
                    });

                    expect(globalFetch).not.toHaveBeenCalled();
                    expect(fakeCloudflare.scapi.fetch).toHaveBeenCalledOnce();
                } finally {
                    globalFetch.mockRestore();
                }
            });

            it('lets a layer of wrapPlatformFetch that never calls its base answer the call itself', async () => {
                const fakeCloudflare = makeFakeCloudflareContext();
                const answer = vi.fn().mockResolvedValue(productResponse());

                await runWithCloudflareContext(fakeCloudflare as unknown as CloudflarePlatformContext, async () => {
                    const wrapped = wrapPlatformFetch(() => answer);
                    await getProduct(createCommerceApiClients({ ...authedConfig, fetch: wrapped }));
                });

                expect(answer).toHaveBeenCalledOnce();
                expect(fakeCloudflare.scapi.fetch).not.toHaveBeenCalled();
            });

            it('replaces a fetch not built by wrapPlatformFetch with scapi.fetch', async () => {
                const fakeCloudflare = makeFakeCloudflareContext();
                fakeCloudflare.scapi.fetch.mockResolvedValue(productResponse());
                const plain = vi.fn().mockResolvedValue(productResponse());

                await runWithCloudflareContext(fakeCloudflare as unknown as CloudflarePlatformContext, async () => {
                    await getProduct(createCommerceApiClients({ ...authedConfig, fetch: plain }));
                });

                expect(plain).not.toHaveBeenCalled();
                expect(fakeCloudflare.scapi.fetch).toHaveBeenCalledOnce();
            });

            it('uses a fetch built by wrapPlatformFetch as given where no platform is registered', async () => {
                const globalFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(productResponse());
                try {
                    const wrapped = wrapPlatformFetch((transport) => (input, init) => transport(input, init));
                    await getProduct(createCommerceApiClients({ ...authedConfig, fetch: wrapped }));

                    expect(globalFetch).toHaveBeenCalledOnce();
                } finally {
                    globalFetch.mockRestore();
                }
            });
        });
    });
});
