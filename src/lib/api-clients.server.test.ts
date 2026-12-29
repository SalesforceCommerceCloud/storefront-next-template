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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RouterContextProvider } from 'react-router';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import {
    runWithCloudflareContext,
    type CloudflarePlatformContext,
} from '@salesforce/storefront-next-runtime/cloudflare';
import { Runtime, registerRuntime } from '@salesforce/storefront-next-runtime/runtime';
import { resolvePlatformFetch } from '@/scapi';
import {
    AUTH_TOKEN_INVALID_ERROR,
    authContext,
    authStorageContext,
    authTokenInvalidApiContext,
    scapiAuthenticationContext,
    supersededCredentialsContext,
} from '@/middlewares/auth.utils';
import { fingerprintCredential } from '@/lib/auth/credential-fingerprint';
import type { SessionData } from '@/lib/api/types';
import type { Logger } from '@/lib/logger';
import { loggerContext } from '@/lib/logger.server';
import {
    acquirePageMetaTagsDeadline,
    startPageMetaTagsDeadline,
    getPageMetaTagsRemainingMs,
    getPageMetaTagsSignal,
} from '@/lib/seo/page-meta-tags-policy';
import { createMaintenance, maintenanceContext } from './maintenance';
import { scapiMiddlewareContext, ScapiMiddlewareRegistry } from './scapi-middleware';
import {
    createApiClients,
    createDedupedFetch,
    createHealthObserverFetch,
    createTimeoutFetch,
    type ScapiAuthentication,
} from './api-clients.server';

const scapiMocks = vi.hoisted(() => {
    const mockUse = vi.fn();
    const mockBuiltInUse = vi.fn();
    const mockCustomUse = vi.fn();
    const mockCreateSCAPIClient = vi.fn((..._args: unknown[]) => ({
        use: mockCustomUse,
        getLoyaltyPoints: vi.fn(),
    }));
    const mockCreateSLASClient = vi.fn(() => ({ use: mockCustomUse }));
    const mockCreateOpenApiFetchClient = vi.fn((..._args: unknown[]) => ({}));
    const mockCustomClients: Array<{
        key: string;
        basePath: string;
        ops: Record<string, { m: string; b: string; s: string }>;
        locale: boolean;
        orgPrefix: boolean;
        apiType?: 'scapi' | 'slas';
    }> = [
        {
            key: 'loyalty',
            basePath: '/custom/loyalty/v1',
            ops: { getLoyaltyPoints: { m: 'GET', b: '/customers/{customerId}', s: '/loyalty' } },
            locale: true,
            orgPrefix: true,
            apiType: 'scapi',
        },
    ];
    const mockClients = {
        use: mockUse,
        createSCAPIClient: mockCreateSCAPIClient,
        createSLASClient: mockCreateSLASClient,
        shopperBasketsV2: {},
        shopperProducts: { use: mockBuiltInUse },
    };

    // Canonical single-`loyalty` registry every existing test expects, plus a
    // live-swappable holder so individual tests can override the registry
    // (e.g. to exercise the duplicate-key guard) without leaking into others.
    // Element type mirrors CustomClientConfigEntry so overrides with other
    // ops/keys typecheck (inference alone would pin `ops` to `getLoyaltyPoints`).
    type CustomClientEntry = {
        key: string;
        basePath: string;
        ops: Record<string, { m: string; b: string; s: string }>;
        locale: boolean;
        orgPrefix: boolean;
        apiType?: 'scapi' | 'slas';
    };
    const defaultCustomClients: CustomClientEntry[] = [
        {
            key: 'loyalty',
            basePath: '/custom/loyalty/v1',
            ops: { getLoyaltyPoints: { m: 'GET', b: '/customers/{customerId}', s: '/loyalty' } },
            locale: true,
            orgPrefix: true,
        },
    ];
    const customClientsHolder = { current: [...defaultCustomClients] };

    return {
        mockUse,
        mockBuiltInUse,
        mockCustomUse,
        mockCreateSCAPIClient,
        mockCreateSLASClient,
        mockCreateOpenApiFetchClient,
        mockCustomClients,
        mockClients,
        defaultCustomClients,
        customClientsHolder,
    };
});

// Getter-backed so `createApiClients` re-reads the live holder on every call —
// each test can swap `customClientsHolder.current` and the next invocation sees it.
vi.mock('@/scapi/custom-clients', () => ({
    get customClients() {
        return scapiMocks.customClientsHolder.current;
    },
}));

// Mock dependencies
vi.mock('@/lib/origin', () => ({
    getAppOrigin: vi.fn(() => 'https://example.com'),
}));

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => {
    const actual = await importOriginal<typeof vi.importActual>();
    return {
        ...actual,
        getConfig: vi.fn(() => ({
            auth: { clientContextTokenEnabled: false },
            commerce: {
                api: {
                    shortCode: 'kv7kzm78',
                    clientId: 'test-client-id',
                    organizationId: 'test-org-id',
                    siteId: 'test-site-id',
                    callback: '/callback',
                },
                sites: [
                    {
                        defaultCurrency: 'USD',
                        supportedLocales: [
                            { id: 'en-US', preferredCurrency: 'USD' },
                            { id: 'es-MX', preferredCurrency: 'MXN' },
                        ],
                        supportedCurrencies: ['USD', 'MXN'],
                    },
                ],
            },
        })),
    };
});

const createMockContextProvider = (): RouterContextProvider => {
    const store = new Map<unknown, unknown>();
    return {
        get(key: unknown) {
            // Like the router's provider, a context nobody set answers with its default value.
            return store.has(key) ? store.get(key) : (key as { defaultValue?: unknown }).defaultValue;
        },
        set(key: unknown, value: unknown) {
            store.set(key, value);
            return value;
        },
    } as unknown as RouterContextProvider;
};

// Mock the createCommerceApiClients function. `wrapPlatformFetch` is spread through from
// the real module (via `importOriginal`) rather than mocked — `api-clients.server.ts` calls it
// directly while constructing `dedupedFetch`, so a plain object mock without it would make that
// call `undefined(...)` and throw for every test. Using the real implementation also lets the
// Cloudflare-routing tests below register a real Cloudflare context and observe real resolution behavior.
vi.mock('@salesforce/storefront-next-runtime/scapi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@salesforce/storefront-next-runtime/scapi')>();
    return {
        ...actual,
        BUILT_IN_CLIENT_DEFAULTS: {
            shopperProducts: { basePath: '/product/shopper-products/v1', supportsLocale: true },
        },
        createCommerceApiClients: vi.fn(() => scapiMocks.mockClients),
        createOpenApiFetchClient: scapiMocks.mockCreateOpenApiFetchClient,
        defaultQuerySerializer: vi.fn(),
        SLAS_AUTH_ENDPOINTS: [
            '/oauth2/token',
            '/oauth2/authorize',
            '/oauth2/logout',
            '/oauth2/login',
            '/oauth2/passwordless',
            '/oauth2/password',
            '/oauth2/session-bridge',
            '/oauth2/trusted-agent',
            '/oauth2/trusted-system',
            '/oauth2/revoke',
            '/oauth2/introspect',
        ],
    };
});

/** Runs `createApiClients` inside a registered Cloudflare context (synchronous body). */
const withCloudflare = <T>(fn: () => T): Promise<T> => {
    registerRuntime(Runtime.CLOUDFLARE);
    return runWithCloudflareContext(
        {} as unknown as CloudflarePlatformContext,
        () => new Promise<T>((resolve) => resolve(fn()))
    );
};

afterEach(() => {
    registerRuntime(undefined);
});

describe('createApiClients', () => {
    it('wires metadata cancellation without aborting concurrent authentication or product transports', async () => {
        vi.useFakeTimers();
        const deadline = acquirePageMetaTagsDeadline(mockContextProvider, 50);
        const signals = new Map<string, AbortSignal | null | undefined>();
        const finish = new Map<string, (response: Response) => void>();
        const cancel = vi.fn();
        vi.stubGlobal(
            'fetch',
            vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
                const url = String(input);
                signals.set(url, init?.signal);
                if (url.includes('/page-meta-tags/'))
                    return Promise.resolve(new Response(new ReadableStream({ cancel })));
                return new Promise<Response>((resolve) => {
                    finish.set(url, resolve);
                });
            })
        );
        const root = 'https://kv7kzm78.api.commercecloud.salesforce.com';
        const metadataUrl = `${root}/site/shopper-seo/v1/organizations/test/page-meta-tags/home`;
        const authUrl = `${root}/shopper/auth/v1/organizations/test/oauth2/token`;
        const productUrl = `${root}/product/shopper-products/v1/organizations/test/products/sku`;
        try {
            createApiClients(mockContextProvider);
            const metadata = sdkFetch()(metadataUrl);
            const rejection = expect(metadata).rejects.toMatchObject({ name: 'TimeoutError' });
            const auth = sdkFetch()(authUrl, { method: 'POST' });
            const product = sdkFetch()(productUrl);
            await vi.advanceTimersByTimeAsync(50);
            await rejection;
            expect(cancel).toHaveBeenCalledTimes(1);
            expect(signals.get(metadataUrl)?.aborted).toBe(true);
            expect(signals.get(authUrl)?.aborted ?? false).toBe(false);
            expect(signals.get(productUrl)?.aborted ?? false).toBe(false);
            const finishAuth = finish.get(authUrl);
            const finishProduct = finish.get(productUrl);
            if (!finishAuth || !finishProduct) throw new Error('Unrelated transports did not start');
            finishAuth(Response.json({ access_token: 'fixture-only' }));
            finishProduct(Response.json({ id: 'sku' }));
            expect(await (await auth).json()).toEqual({ access_token: 'fixture-only' });
            expect(await (await product).json()).toEqual({ id: 'sku' });
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            deadline.release();
            vi.useRealTimers();
        }
    });

    let mockContextProvider: RouterContextProvider;
    let mockGetConfig: ReturnType<typeof vi.fn>;
    let mockCreateCommerceApiClients: ReturnType<typeof vi.fn>;

    /** The `fetch` that the clients of the latest `createCommerceApiClients` call send through. */
    const sdkFetch = (): typeof fetch =>
        (mockCreateCommerceApiClients.mock.calls[0][0] as { fetch: typeof fetch }).fetch;

    beforeEach(async () => {
        vi.clearAllMocks();
        scapiMocks.customClientsHolder.current.splice(0, scapiMocks.customClientsHolder.current.length, {
            key: 'loyalty',
            basePath: '/custom/loyalty/v1',
            ops: { getLoyaltyPoints: { m: 'GET', b: '/customers/{customerId}', s: '/loyalty' } },
            locale: true,
            orgPrefix: true,
            apiType: 'scapi',
        });
        mockContextProvider = createMockContextProvider();
        mockContextProvider.set(siteContext, {
            site: {
                id: 'test-site-id',
                defaultCurrency: 'USD',
                defaultLocale: 'en-US',
                supportedCurrencies: ['USD', 'MXN'],
                supportedLocales: [
                    { id: 'en-US', preferredCurrency: 'USD' },
                    { id: 'es-MX', preferredCurrency: 'MXN' },
                ],
            },
            locale: { id: 'en-US', preferredCurrency: 'USD' },
        } as never);

        // Leave the registry unset — the production consumer treats a
        // null context value as "no factories to apply".
        mockContextProvider.set(scapiMiddlewareContext, null);

        // Get mocked functions
        const configModule = await import('@salesforce/storefront-next-runtime/config');
        mockGetConfig = configModule.getConfig as ReturnType<typeof vi.fn>;

        const scapiModule = await import('@/scapi');
        mockCreateCommerceApiClients = scapiModule.createCommerceApiClients as ReturnType<typeof vi.fn>;

        // Reset mock implementations
        mockGetConfig.mockReturnValue({
            auth: { clientContextTokenEnabled: false },
            commerce: {
                api: {
                    shortCode: 'kv7kzm78',
                    clientId: 'test-client-id',
                    organizationId: 'test-org-id',
                    siteId: 'test-site-id',
                    callback: '/callback',
                },
                sites: [
                    {
                        defaultCurrency: 'USD',
                        supportedLocales: [
                            { id: 'en-US', preferredCurrency: 'USD' },
                            { id: 'es-MX', preferredCurrency: 'MXN' },
                        ],
                        supportedCurrencies: ['USD', 'MXN'],
                    },
                ],
            },
        });
        mockCreateCommerceApiClients.mockReturnValue(scapiMocks.mockClients);
        scapiMocks.mockUse.mockClear();
        scapiMocks.mockBuiltInUse.mockClear();
        scapiMocks.mockCustomUse.mockClear();
        scapiMocks.mockCreateSCAPIClient.mockClear();
        scapiMocks.mockCreateSLASClient.mockClear();
        scapiMocks.mockCreateOpenApiFetchClient.mockClear();

        // Reset the custom-clients registry to the canonical single-`loyalty`
        // entry so a per-test override cannot bleed into the next test.
        scapiMocks.customClientsHolder.current = [...scapiMocks.defaultCustomClients];
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    describe('client creation', () => {
        it.each([
            undefined,
            'test-private-secret',
        ])('passes the SLAS secret through without a private-client flag (%s)', (clientSecret) => {
            vi.stubGlobal('window', undefined);
            vi.stubEnv('COMMERCE_API_SLAS_SECRET', clientSecret);
            vi.stubEnv('SCAPI_PROXY_HOST', undefined);

            createApiClients(mockContextProvider);

            expect(mockCreateCommerceApiClients).toHaveBeenCalledWith(
                expect.objectContaining({
                    baseUrl: 'https://kv7kzm78.api.commercecloud.salesforce.com',
                    redirectUri: 'https://example.com/callback',
                    clientSecret,
                })
            );
        });

        it('should create commerce API clients', () => {
            const clients = createApiClients(mockContextProvider);
            expect(clients).toBeDefined();
            // The returned object spreads the base SDK clients and adds custom clients + use
            expect(clients.shopperBasketsV2).toBe(scapiMocks.mockClients.shopperBasketsV2);
            expect(clients.shopperProducts).toBe(scapiMocks.mockClients.shopperProducts);
            expect(mockCreateCommerceApiClients).toHaveBeenCalledTimes(1);
            expect(mockGetConfig).toHaveBeenCalledWith(mockContextProvider);
        });

        it('should handle multiple client creations with same context', () => {
            const clients1 = createApiClients(mockContextProvider);
            const clients2 = createApiClients(mockContextProvider);

            expect(mockCreateCommerceApiClients).toHaveBeenCalledTimes(2);
            expect(clients1).toBeDefined();
            expect(clients2).toBeDefined();
        });

        it('should add authentication middleware', () => {
            createApiClients(mockContextProvider);

            // Three middlewares on client-side: correlation, auth, identifying headers
            expect(scapiMocks.mockUse).not.toHaveBeenCalled();
            expect(scapiMocks.mockCustomUse).toHaveBeenCalledTimes(4);
            expect(scapiMocks.mockBuiltInUse).toHaveBeenCalledTimes(4);
            expect(scapiMocks.mockBuiltInUse).toHaveBeenCalledWith(
                expect.objectContaining({
                    onRequest: expect.any(Function),
                })
            );
        });

        it('should use site and locale from site context', () => {
            mockContextProvider.set(siteContext, {
                site: {
                    id: 'site-context-id',
                    defaultCurrency: 'USD',
                    defaultLocale: 'en-US',
                    supportedCurrencies: ['USD', 'MXN'],
                    supportedLocales: [
                        { id: 'en-US', preferredCurrency: 'USD' },
                        { id: 'es-MX', preferredCurrency: 'MXN' },
                    ],
                },
                locale: { id: 'es-MX', preferredCurrency: 'MXN' },
            } as never);

            createApiClients(mockContextProvider);

            expect(mockCreateCommerceApiClients).toHaveBeenCalledWith(
                expect.objectContaining({
                    siteId: 'site-context-id',
                    locale: 'es-MX',
                })
            );
        });

        it('should throw when site context is not set', () => {
            // Explicitly clear site context to simulate no site context middleware
            mockContextProvider.set(siteContext, null);

            expect(() => createApiClients(mockContextProvider)).toThrow('Site context not initialized');
        });

        it('should throw when site context has no resolved locale', () => {
            mockContextProvider.set(siteContext, {
                site: {
                    id: 'site-context-id',
                    defaultCurrency: 'USD',
                    defaultLocale: 'en-US',
                    supportedCurrencies: ['USD'],
                    supportedLocales: [{ id: 'en-US', preferredCurrency: 'USD' }],
                },
            } as never);

            expect(() => createApiClients(mockContextProvider)).toThrow('Site context not initialized');
        });

        it('should create custom clients from the generated registry', () => {
            mockContextProvider.set(siteContext, {
                site: {
                    id: 'site-context-id',
                    defaultCurrency: 'MXN',
                    defaultLocale: 'es-MX',
                    supportedCurrencies: ['MXN'],
                    supportedLocales: [{ id: 'es-MX', preferredCurrency: 'MXN' }],
                },
                locale: { id: 'es-MX', preferredCurrency: 'MXN' },
            } as never);

            const clients = createApiClients(mockContextProvider);

            expect(clients).toHaveProperty('loyalty');
            expect(scapiMocks.mockCreateOpenApiFetchClient).toHaveBeenCalledWith(
                expect.objectContaining({
                    baseUrl:
                        'https://kv7kzm78.api.commercecloud.salesforce.com/custom/loyalty/v1/organizations/test-org-id',
                })
            );
            expect(scapiMocks.mockCreateSCAPIClient).toHaveBeenCalledWith(
                expect.any(Object),
                { getLoyaltyPoints: { m: 'GET', b: '/customers/{customerId}', s: '/loyalty' } },
                expect.objectContaining({
                    organizationId: 'test-org-id',
                    siteId: 'site-context-id',
                    locale: 'es-MX',
                }),
                { serviceAccount: undefined }
            );
        });

        it('uses the SLAS factory for an SLAS schema regardless of its registry key', () => {
            scapiMocks.customClientsHolder.current.splice(0, scapiMocks.customClientsHolder.current.length, {
                key: 'customLogin',
                basePath: '/shopper/auth/v1',
                ops: { getAccessToken: { m: 'POST', b: '/organizations/{organizationId}', s: '/oauth2/token' } },
                locale: false,
                orgPrefix: false,
                apiType: 'slas',
            });

            createApiClients(mockContextProvider);

            expect(scapiMocks.mockCreateSLASClient).toHaveBeenCalledTimes(1);
            expect(scapiMocks.mockCreateSCAPIClient).not.toHaveBeenCalled();
        });

        it('passes only serviceAccount as client options on Cloudflare', async () => {
            await withCloudflare(() => createApiClients(mockContextProvider));

            const opts = scapiMocks.mockCreateSCAPIClient.mock.calls[0][3] as Record<string, unknown>;
            expect(Object.keys(opts)).toEqual(['serviceAccount']);
        });

        it('exposes a non-loyalty custom client under its entry key on Cloudflare', async () => {
            scapiMocks.customClientsHolder.current = [
                {
                    key: 'reviews',
                    basePath: '/custom/reviews/v1',
                    ops: { getReviews: { m: 'GET', b: '/products/{productId}', s: '/reviews' } },
                    locale: false,
                    orgPrefix: true,
                },
            ];

            const clients = await withCloudflare(() => createApiClients(mockContextProvider));

            expect(clients).toHaveProperty('reviews');
            expect(scapiMocks.mockCreateSCAPIClient).toHaveBeenCalledOnce();
        });

        it('throws when the customClients registry contains a duplicate key', async () => {
            scapiMocks.customClientsHolder.current = [
                {
                    key: 'loyalty',
                    basePath: '/custom/loyalty/v1',
                    ops: { a: { m: 'GET', b: '/x', s: '/loyalty' } },
                    locale: false,
                    orgPrefix: true,
                },
                {
                    key: 'loyalty',
                    basePath: '/custom/other/v1',
                    ops: { b: { m: 'GET', b: '/y', s: '/loyalty' } },
                    locale: false,
                    orgPrefix: true,
                },
            ];

            expect(() => createApiClients(mockContextProvider)).toThrow(/Duplicate custom client key 'loyalty'/);
            await expect(withCloudflare(() => createApiClients(mockContextProvider))).rejects.toThrow(
                /Duplicate custom client key 'loyalty'/
            );
        });

        it('does not throw for a registry with distinct keys', async () => {
            scapiMocks.customClientsHolder.current = [
                {
                    key: 'loyalty',
                    basePath: '/custom/loyalty/v1',
                    ops: { getLoyaltyPoints: { m: 'GET', b: '/customers/{customerId}', s: '/loyalty' } },
                    locale: false,
                    orgPrefix: true,
                },
                {
                    key: 'reviews',
                    basePath: '/custom/reviews/v1',
                    ops: { getReviews: { m: 'GET', b: '/products/{productId}', s: '/reviews' } },
                    locale: false,
                    orgPrefix: true,
                },
            ];

            const clients = await withCloudflare(() => createApiClients(mockContextProvider));

            // One client per registry entry, each exposed under its own key.
            expect(scapiMocks.mockCreateSCAPIClient).toHaveBeenCalledTimes(2);
            expect(clients).toHaveProperty('loyalty');
            expect(clients).toHaveProperty('reviews');
        });

        it('registers synthetic-response middleware before client bookkeeping and classification', () => {
            vi.stubGlobal('window', undefined);
            const registry = new ScapiMiddlewareRegistry();
            const syntheticMiddleware = { onRequest: vi.fn(() => new Response('{}')) };
            registry.register('synthetic-response', {
                clients: ['shopperProducts'],
                mayReturnResponse: true,
                factory: () => syntheticMiddleware,
            });
            mockContextProvider.set(scapiMiddlewareContext, registry);

            createApiClients(mockContextProvider);

            expect(scapiMocks.mockBuiltInUse.mock.calls[0][0]).toBe(syntheticMiddleware);
            expect(scapiMocks.mockBuiltInUse.mock.calls.at(-1)?.[0]).toEqual(
                expect.objectContaining({ onRequest: expect.any(Function) })
            );
        });

        it('masks shopper context USIDs in SCAPI response logs', () => {
            vi.stubGlobal('window', undefined);
            const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
            mockContextProvider.set(loggerContext, logger as unknown as Logger);
            createApiClients(mockContextProvider);
            const loggingMiddleware = scapiMocks.mockBuiltInUse.mock.calls[0][0];
            const request = new Request(
                'https://kv7kzm78.api.commercecloud.salesforce.com/shopper/shopper-context/v1/organizations/org/shopper-context/private-usid'
            );
            loggingMiddleware.onRequest({ request, id: 'context-request' });
            loggingMiddleware.onResponse({
                request,
                response: new Response('{}', { status: 403 }),
                id: 'context-request',
            });
            expect(logger.error).toHaveBeenCalledWith(
                '[ApiClients] fetch GET /shopper/shopper-context/v1/organizations/org/shopper-context/*',
                expect.objectContaining({ status: 403 })
            );
        });
        it('excludes optional metadata from maintenance while preserving primary maintenance detection', async () => {
            vi.stubGlobal('window', undefined);
            const maintenance = createMaintenance();
            mockContextProvider.set(maintenanceContext, maintenance);
            createApiClients(mockContextProvider);
            const middleware = scapiMocks.mockBuiltInUse.mock.calls[4][0];
            const metadata = new Request(
                'https://kv7kzm78.api.commercecloud.salesforce.com/site/shopper-seo/v1/organizations/f_ecom_test_001/page-meta-tags/home'
            );
            middleware.onRequest({ request: metadata, id: 'metadata' });
            expect(maintenance.size).toBe(0);
            middleware.onResponse({ response: new Response('{}', { status: 404 }), id: 'metadata' });
            expect(maintenance.size).toBe(0);
            const primary = new Request('https://kv7kzm78.api.commercecloud.salesforce.com/products');
            middleware.onRequest({ request: primary, id: 'primary' });
            const detection = expect(maintenance.promise).rejects.toMatchObject({ status: 503 });
            middleware.onResponse({
                response: new Response('{}', { status: 503, headers: { sfdc_maintenance: 'site' } }),
                id: 'primary',
            });
            await detection;
        });

        it('correlates logging and maintenance when later middleware replaces the request', async () => {
            vi.stubGlobal('window', undefined);
            const maintenance = createMaintenance();
            const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
            mockContextProvider.set(maintenanceContext, maintenance);
            mockContextProvider.set(loggerContext, logger as unknown as Logger);

            createApiClients(mockContextProvider);

            const loggingMiddleware = scapiMocks.mockBuiltInUse.mock.calls[0][0];
            const maintenanceMiddleware = scapiMocks.mockBuiltInUse.mock.calls[4][0];
            const original = new Request('https://kv7kzm78.api.commercecloud.salesforce.com/products');
            const replacement = new Request(`${original.url}?personalized=none`);
            const id = 'request-id';

            loggingMiddleware.onRequest({ request: original, id });
            maintenanceMiddleware.onRequest({ request: original, id });
            maintenanceMiddleware.onResponse({ request: replacement, response: new Response('{}'), id });
            loggingMiddleware.onResponse({ request: replacement, response: new Response('{}'), id });

            await expect(maintenance.promise).resolves.toBe(false);
            expect(logger.debug).toHaveBeenCalledWith(
                '[ApiClients] fetch GET /products',
                expect.objectContaining({
                    status: 200,
                    duration: expect.any(Number),
                    apiParams: { personalized: 'none' },
                    personalizationMode: 'absent',
                })
            );
        });

        it('observes maintenance tracking rejections before the request settles', () => {
            vi.stubGlobal('window', undefined);
            const maintenance = createMaintenance();
            mockContextProvider.set(maintenanceContext, maintenance);
            createApiClients(mockContextProvider);

            const maintenanceMiddleware = scapiMocks.mockBuiltInUse.mock.calls[4][0];
            const catchSpy = vi.spyOn(Promise.prototype, 'catch');
            try {
                maintenanceMiddleware.onRequest({
                    request: new Request('https://kv7kzm78.api.commercecloud.salesforce.com/products'),
                    id: 'request-id',
                });

                expect(catchSpy).toHaveBeenCalledTimes(1);
            } finally {
                catchSpy.mockRestore();
            }
        });

        it('logs final repeated query values when personalization is absent', () => {
            vi.stubGlobal('window', undefined);
            const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
            mockContextProvider.set(loggerContext, logger as unknown as Logger);
            createApiClients(mockContextProvider);
            const loggingMiddleware = scapiMocks.mockBuiltInUse.mock.calls[0][0];
            const request = new Request(
                'https://kv7kzm78.api.commercecloud.salesforce.com/search?refine=first&refine=second'
            );
            const id = 'request-id';

            loggingMiddleware.onRequest({ request, id });
            loggingMiddleware.onResponse({ request, response: new Response('{}'), id });

            expect(logger.debug).toHaveBeenCalledWith('[ApiClients] fetch GET /search', {
                status: 200,
                duration: expect.any(Number),
                apiParams: { refine: ['first', 'second'] },
                personalizationMode: 'absent',
            });
        });
    });

    describe('baseUrl configuration', () => {
        it('should use direct SCAPI URL from shortCode', () => {
            createApiClients(mockContextProvider);
            expect(mockCreateCommerceApiClients).toHaveBeenCalledWith(
                expect.objectContaining({
                    baseUrl: 'https://kv7kzm78.api.commercecloud.salesforce.com',
                })
            );
        });

        it('should use SCAPI_PROXY_HOST when set (server-side)', () => {
            vi.stubGlobal('window', undefined);
            vi.stubEnv('SCAPI_PROXY_HOST', 'https://scw:25010');

            createApiClients(mockContextProvider);
            expect(mockCreateCommerceApiClients).toHaveBeenCalledWith(
                expect.objectContaining({
                    baseUrl: 'https://scw:25010',
                    proxyHost: 'https://scw:25010',
                })
            );
        });

        it('should use shortCode from config', () => {
            mockGetConfig.mockReturnValue({
                auth: { clientContextTokenEnabled: false },
                commerce: {
                    api: {
                        shortCode: 'custom123',
                    },
                    sites: [
                        {
                            defaultCurrency: 'USD',
                            supportedLocales: [{ id: 'en-US', preferredCurrency: 'USD' }],
                            supportedCurrencies: ['USD'],
                        },
                    ],
                },
            });

            createApiClients(mockContextProvider);
            expect(mockCreateCommerceApiClients).toHaveBeenCalledWith(
                expect.objectContaining({
                    baseUrl: 'https://custom123.api.commercecloud.salesforce.com',
                })
            );
        });
    });

    describe('onAuthTokenInvalid', () => {
        const invalidResponse = (url: string) => ({ url }) as Response;

        it('flags the request and records the first rejecting API without its IDs', () => {
            const storage = new Map();
            mockContextProvider.set(authStorageContext, storage as never);
            createApiClients(mockContextProvider);
            const { onAuthTokenInvalid } = mockCreateCommerceApiClients.mock.calls[0][0] as {
                onAuthTokenInvalid: (response: Response) => void;
            };

            onAuthTokenInvalid(
                invalidResponse(
                    'https://x.api.commercecloud.salesforce.com/checkout/shopper-baskets/v2/organizations/f_ecom_x/baskets/b-123'
                )
            );
            onAuthTokenInvalid(
                invalidResponse(
                    'https://x.api.commercecloud.salesforce.com/customer/shopper-customers/v1/organizations/f_ecom_x/customers/c-1'
                )
            );

            expect(storage.get('error')).toBe('AUTH_TOKEN_INVALID');
            expect(mockContextProvider.get(authTokenInvalidApiContext)).toBe('checkout/shopper-baskets/v2');
        });

        it('ignores a 401 for an access token that recovery already replaced, but not for another token', async () => {
            const storage = new Map();
            mockContextProvider.set(authStorageContext, storage as never);
            mockContextProvider.set(supersededCredentialsContext, [await fingerprintCredential('Bearer old-token')]);
            createApiClients(mockContextProvider);
            const { onAuthTokenInvalid } = mockCreateCommerceApiClients.mock.calls[0][0] as {
                onAuthTokenInvalid: (response: Response) => void;
            };
            const authMiddleware = scapiMocks.mockBuiltInUse.mock.calls[1][0] as {
                onResponse: (args: { request: Request; response: Response }) => Promise<Response>;
            };
            const rejectedWith = async (token: string) => {
                const response = new Response(null, { status: 401 });
                await authMiddleware.onResponse({
                    request: new Request('https://x.api.commercecloud.salesforce.com/search', {
                        headers: { Authorization: `Bearer ${token}` },
                    }),
                    response,
                });
                return response;
            };

            // A loader still in flight with the replaced token: expected, must not fail the recovery.
            onAuthTokenInvalid(await rejectedWith('old-token'));
            expect(storage.has('error')).toBe(false);

            // The token in use now is rejected: a real failure.
            onAuthTokenInvalid(await rejectedWith('new-token'));
            expect(storage.get('error')).toBe('AUTH_TOKEN_INVALID');
        });
    });

    it('does not fail a recovery whose refresh is still running when a late 401 for the old token arrives', async () => {
        const storage = new Map();
        mockContextProvider.set(authStorageContext, storage as never);
        mockContextProvider.set(supersededCredentialsContext, []);
        createApiClients(mockContextProvider);
        const { onAuthTokenInvalid } = mockCreateCommerceApiClients.mock.calls[0][0] as {
            onAuthTokenInvalid: (response: Response) => void;
        };
        const authMiddleware = scapiMocks.mockBuiltInUse.mock.calls[1][0] as {
            onResponse: (args: { request: Request; response: Response }) => Promise<Response>;
        };
        const rejectedWith = async (token: string) => {
            const response = new Response(null, { status: 401 });
            await authMiddleware.onResponse({
                request: new Request('https://x.api.commercecloud.salesforce.com/search', {
                    headers: { Authorization: `Bearer ${token}` },
                }),
                response,
            });
            return response;
        };

        // 1. The first loader to see the rejected token flags the request, which starts recovery.
        const lateResponse = await rejectedWith('old-token');
        onAuthTokenInvalid(await rejectedWith('old-token'));
        expect(storage.get('error')).toBe('AUTH_TOKEN_INVALID');

        // 2. Recovery marks the token as superseded and clears the error before it refreshes.
        mockContextProvider.set(supersededCredentialsContext, [await fingerprintCredential('Bearer old-token')]);
        storage.delete('error');

        // 3. A second loader, still in flight with the old token, gets its 401 while the refresh runs.
        onAuthTokenInvalid(lateResponse);

        // The recovery's refresh can still succeed: nothing re-flagged the request.
        expect(storage.has('error')).toBe(false);
    });

    describe('request origin', () => {
        it('rejects a request to another origin before it reaches the network', async () => {
            vi.stubGlobal('window', undefined);
            const networkFetch = vi.fn(() => Promise.resolve(new Response('{}')));
            vi.stubGlobal('fetch', networkFetch);
            const clients = createApiClients(mockContextProvider);

            await expect(sdkFetch()('https://elsewhere.example/path')).rejects.toThrow(
                'SCAPI request origin does not match the configured origin'
            );
            expect(networkFetch).not.toHaveBeenCalled();
            expect(clients.stats.calls()).toBe(0);
        });
    });

    describe('request signal', () => {
        const scapiUrl = 'https://kv7kzm78.api.commercecloud.salesforce.com/path';

        /** The `fetch` the SDK clients were created with, plus the signal the network call received. */
        async function callSdkFetch(requestOptions?: { signal?: AbortSignal }, init: RequestInit = {}) {
            vi.stubGlobal('window', undefined);
            const networkFetch = vi.fn(() => Promise.resolve(new Response('{}')));
            vi.stubGlobal('fetch', networkFetch);
            createApiClients(mockContextProvider, requestOptions);
            await sdkFetch()(scapiUrl, { method: 'POST', ...init });
            return (networkFetch.mock.calls[0] as unknown as [string, RequestInit])[1].signal;
        }

        it('aborts the network call when the parent signal aborts', async () => {
            const parent = new AbortController();

            const signal = await callSdkFetch({ signal: parent.signal });

            expect(signal?.aborted).toBe(false);
            parent.abort(new Error('gone'));
            expect(signal?.aborted).toBe(true);
        });

        it('sends the call without a signal when there is no parent signal', async () => {
            expect(await callSdkFetch()).toBeUndefined();
        });

        it('aborts the network call on the fetch timeout while a parent signal is also set', async () => {
            vi.stubEnv('MRT_REQUEST_TIMEOUT', '1000');
            vi.useFakeTimers();
            try {
                vi.stubGlobal('window', undefined);
                let networkSignal: AbortSignal | undefined;
                vi.stubGlobal(
                    'fetch',
                    vi.fn((_input: unknown, init?: RequestInit) => {
                        networkSignal = init?.signal ?? undefined;
                        return new Promise<Response>((_resolve, reject) => {
                            networkSignal?.addEventListener('abort', () => reject(networkSignal?.reason));
                        });
                    })
                );
                const parent = new AbortController();
                createApiClients(mockContextProvider, { signal: parent.signal });

                const pending = sdkFetch()(scapiUrl, { method: 'POST' }).catch((error: unknown) => error);
                await vi.advanceTimersByTimeAsync(1100);

                expect(networkSignal?.aborted).toBe(true);
                expect(parent.signal.aborted).toBe(false);
                await expect(pending).resolves.toMatchObject({ name: 'TimeoutError' });
            } finally {
                vi.useRealTimers();
                vi.unstubAllEnvs();
            }
        });
    });

    describe('authentication middleware', () => {
        let authMiddleware: { onRequest: (args: { request: Request }) => Promise<Request> };

        beforeEach(() => {
            createApiClients(mockContextProvider);
            // authMiddleware is at index 1 (correlation at 0)
            authMiddleware = scapiMocks.mockBuiltInUse.mock.calls[1][0];
        });

        it('should have onRequest method', () => {
            expect(authMiddleware).toHaveProperty('onRequest');
            expect(typeof authMiddleware.onRequest).toBe('function');
        });

        describe('onRequest handler', () => {
            it('leaves Authorization to the runtime generated-client dispatcher', async () => {
                const mockRequest = new Request('https://kv7kzm78.api.commercecloud.salesforce.com/test');
                const mockSession: SessionData = {
                    accessToken: 'test-access-token-123',
                    customerId: 'test-customer',
                    userType: 'registered',
                };

                mockContextProvider.set(authContext, {
                    ref: Promise.resolve(mockSession),
                });

                const result = await authMiddleware.onRequest({ request: mockRequest });

                expect(result.headers.get('Authorization')).toBeNull();
            });

            it('should add dwsid header when present in session', async () => {
                const mockRequest = new Request('https://kv7kzm78.api.commercecloud.salesforce.com/test');
                const mockSession: SessionData = {
                    accessToken: 'test-access-token-123',
                    customerId: 'test-customer',
                    userType: 'registered',
                    dwsid: 'test-dwsid-value',
                };

                mockContextProvider.set(authContext, {
                    ref: Promise.resolve(mockSession),
                });

                const result = await authMiddleware.onRequest({ request: mockRequest });

                expect(result.headers.get('sfdc_dwsid')).toBe('test-dwsid-value');
            });

            it('reads auth state from context without attaching credentials itself', async () => {
                const mockRequest = new Request('https://kv7kzm78.api.commercecloud.salesforce.com/test');
                const mockSession: SessionData = {
                    accessToken: 'another-token',
                    customerId: 'customer-456',
                    userType: 'guest',
                };

                mockContextProvider.set(authContext, {
                    ref: Promise.resolve(mockSession),
                });

                const result = await authMiddleware.onRequest({ request: mockRequest });

                expect(result.headers.get('Authorization')).toBeNull();
            });

            it('allows requests without a session for the runtime dispatcher to classify', async () => {
                const mockRequest = new Request('https://kv7kzm78.api.commercecloud.salesforce.com/test');

                mockContextProvider.set(authContext, {
                    ref: Promise.resolve(undefined),
                });

                await expect(authMiddleware.onRequest({ request: mockRequest })).resolves.toBeInstanceOf(Request);
            });

            it('allows requests with a null session for the runtime dispatcher to classify', async () => {
                const mockRequest = new Request('https://kv7kzm78.api.commercecloud.salesforce.com/test');

                mockContextProvider.set(authContext, {
                    ref: Promise.resolve(null as unknown as SessionData),
                });

                await expect(authMiddleware.onRequest({ request: mockRequest })).resolves.toBeInstanceOf(Request);
            });

            it('flags auth recovery and throws AuthTokenInvalidError instead of sending `Bearer undefined` when the session has no access token', async () => {
                const mockRequest = new Request('https://kv7kzm78.api.commercecloud.salesforce.com/test');
                const authStorage = new Map();
                mockContextProvider.set(authStorageContext, authStorage);
                mockContextProvider.set(authContext, {
                    ref: Promise.resolve({ customerId: 'c', userType: 'guest' } as unknown as SessionData),
                });

                await expect(authMiddleware.onRequest({ request: mockRequest })).rejects.toMatchObject({
                    name: 'AuthTokenInvalidError',
                });

                expect(authStorage.get('error')).toBe(AUTH_TOKEN_INVALID_ERROR);
            });

            it('on Cloudflare, flags auth recovery and throws AuthTokenInvalidError when the session has no access token', async () => {
                const mockRequest = new Request('https://kv7kzm78.api.commercecloud.salesforce.com/test');
                const authStorage = new Map();
                mockContextProvider.set(authStorageContext, authStorage);
                mockContextProvider.set(authContext, {
                    ref: Promise.resolve({ customerId: 'c', userType: 'guest' } as unknown as SessionData),
                });

                registerRuntime(Runtime.CLOUDFLARE);

                await runWithCloudflareContext({} as unknown as CloudflarePlatformContext, async () => {
                    await expect(authMiddleware.onRequest({ request: mockRequest })).rejects.toMatchObject({
                        name: 'AuthTokenInvalidError',
                    });
                });

                expect(authStorage.get('error')).toBe(AUTH_TOKEN_INVALID_ERROR);
            });

            it('on Cloudflare, the AuthTokenInvalidError propagates through the real client chain without a network fetch', async () => {
                const actual = await vi.importActual<typeof import('@salesforce/storefront-next-runtime/scapi')>(
                    '@salesforce/storefront-next-runtime/scapi'
                );
                const stubFetch = vi.fn(() => new Response('{}', { status: 200 }));
                const fetchScapi = vi.fn(() => new Response('{}', { status: 200 }));
                const authStorage = new Map();
                mockContextProvider.set(authStorageContext, authStorage);
                mockContextProvider.set(authContext, {
                    ref: Promise.resolve({ customerId: 'c', userType: 'guest' } as unknown as SessionData),
                });

                registerRuntime(Runtime.CLOUDFLARE);

                await runWithCloudflareContext(
                    { scapi: { fetch: fetchScapi } } as unknown as CloudflarePlatformContext,
                    async () => {
                        const openApiClient = actual.createOpenApiFetchClient<Record<string, never>>({
                            baseUrl: 'https://kv7kzm78.api.commercecloud.salesforce.com',
                            fetch: stubFetch as unknown as typeof fetch,
                        });
                        openApiClient.use(authMiddleware as never);
                        const client = actual.createClient(
                            openApiClient as never,
                            { getTest: { m: 'GET', b: '/api', s: '/test' } },
                            undefined,
                            { onAuthTokenInvalid: vi.fn() }
                        ) as unknown as { getTest: () => Promise<unknown> };

                        const error = await client.getTest().catch((e: unknown) => e);

                        expect(error).toBeInstanceOf(Error);
                        expect((error as Error).name).toBe('AuthTokenInvalidError');
                    }
                );

                expect(stubFetch).not.toHaveBeenCalled();
                expect(fetchScapi).not.toHaveBeenCalled();
                expect(authStorage.get('error')).toBe(AUTH_TOKEN_INVALID_ERROR);
            });

            it('should preserve existing request headers', async () => {
                const mockRequest = new Request('https://kv7kzm78.api.commercecloud.salesforce.com/test', {
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Custom-Header': 'custom-value',
                    },
                });
                const mockSession: SessionData = {
                    accessToken: 'test-token',
                    customerId: 'test-customer',
                    userType: 'registered',
                    dwsid: 'session-id-123',
                };

                mockContextProvider.set(authContext, {
                    ref: Promise.resolve(mockSession),
                });

                const result = await authMiddleware.onRequest({ request: mockRequest });

                expect(result.headers.get('Content-Type')).toBe('application/json');
                expect(result.headers.get('X-Custom-Header')).toBe('custom-value');
                expect(result.headers.get('Authorization')).toBeNull();
                expect(result.headers.get('sfdc_dwsid')).toBe('session-id-123');
            });

            it('should handle auth promise rejection', async () => {
                const mockRequest = new Request('https://kv7kzm78.api.commercecloud.salesforce.com/test');
                const authError = new Error('Auth service unavailable');

                mockContextProvider.set(authContext, {
                    ref: Promise.reject(authError),
                });

                await expect(authMiddleware.onRequest({ request: mockRequest })).rejects.toThrow(
                    'Auth service unavailable'
                );
            });

            it('should return the modified request', async () => {
                const mockRequest = new Request('https://kv7kzm78.api.commercecloud.salesforce.com/test');
                const mockSession: SessionData = {
                    accessToken: 'test-token',
                    customerId: 'test-customer',
                    userType: 'registered',
                };

                mockContextProvider.set(authContext, {
                    ref: Promise.resolve(mockSession),
                });

                const result = await authMiddleware.onRequest({ request: mockRequest });

                expect(result).toBeInstanceOf(Request);
                expect(result.url).toBe(mockRequest.url);
            });

            it('should skip Authorization and sfdc_dwsid for non-refresh SLAS auth endpoints', async () => {
                const mockRequest = new Request(
                    'https://kv7kzm78.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/test/oauth2/token',
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                        body: 'grant_type=authorization_code_pkce&code=test-code',
                    }
                );
                const mockSession: SessionData = {
                    accessToken: 'test-token',
                    customerId: 'test-customer',
                    userType: 'registered',
                    dwsid: 'test-dwsid',
                };

                mockContextProvider.set(authContext, {
                    ref: Promise.resolve(mockSession),
                });

                const result = await authMiddleware.onRequest({ request: mockRequest });

                expect(result.headers.get('Authorization')).toBeNull();
                expect(result.headers.get('sfdc_dwsid')).toBeNull();
            });

            it('should inject sfdc_dwsid for SLAS refresh_token calls', async () => {
                const mockRequest = new Request(
                    'https://kv7kzm78.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/test/oauth2/token',
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                        body: 'grant_type=refresh_token&refresh_token=test-refresh',
                    }
                );
                const mockSession: SessionData = {
                    accessToken: 'test-token',
                    customerId: 'test-customer',
                    userType: 'registered',
                    dwsid: 'test-dwsid',
                };

                mockContextProvider.set(authContext, {
                    ref: Promise.resolve(mockSession),
                });

                const result = await authMiddleware.onRequest({ request: mockRequest });

                expect(result.headers.get('Authorization')).toBeNull();
                expect(result.headers.get('sfdc_dwsid')).toBe('test-dwsid');
            });

            it('should preserve a pre-set Authorization header (service-account use case)', async () => {
                const mockRequest = new Request(
                    'https://kv7kzm78.api.commercecloud.salesforce.com/custom/service/v1/organizations/test/operation',
                    {
                        headers: { Authorization: 'Bearer service-account-token' },
                    }
                );
                const mockSession: SessionData = {
                    accessToken: 'shopper-token',
                    customerId: 'test-customer',
                    userType: 'registered',
                };

                mockContextProvider.set(authContext, {
                    ref: Promise.resolve(mockSession),
                });

                const result = await authMiddleware.onRequest({ request: mockRequest });

                // The service-account token must survive; the shopper token must not overwrite it.
                expect(result.headers.get('Authorization')).toBe('Bearer service-account-token');
            });

            it('should not require a session when Authorization is already set', async () => {
                const mockRequest = new Request(
                    'https://kv7kzm78.api.commercecloud.salesforce.com/custom/service/v1/organizations/test/operation',
                    {
                        headers: { Authorization: 'Bearer service-account-token' },
                    }
                );

                // No session at all.
                mockContextProvider.set(authContext, {
                    ref: Promise.resolve(undefined),
                });

                // Should not throw "No session found".
                const result = await authMiddleware.onRequest({ request: mockRequest });
                expect(result.headers.get('Authorization')).toBe('Bearer service-account-token');
            });

            it('should not inject sfdc_dwsid for SLAS auth endpoints when session has no dwsid', async () => {
                const mockRequest = new Request(
                    'https://kv7kzm78.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/test/oauth2/token'
                );
                const mockSession: SessionData = {
                    accessToken: 'test-token',
                    customerId: 'test-customer',
                    userType: 'registered',
                };

                mockContextProvider.set(authContext, {
                    ref: Promise.resolve(mockSession),
                });

                const result = await authMiddleware.onRequest({ request: mockRequest });

                expect(result.headers.get('Authorization')).toBeNull();
                expect(result.headers.get('sfdc_dwsid')).toBeNull();
            });
        });
    });

    describe('Cloudflare routing', () => {
        it('wires authoritative read bypass through the same configured platform transport', async () => {
            const fetchScapi = vi.fn(() => Response.json({}));
            registerRuntime(Runtime.CLOUDFLARE);
            await runWithCloudflareContext(
                { scapi: { fetch: fetchScapi } } as unknown as CloudflarePlatformContext,
                async () => {
                    createApiClients(mockContextProvider, { readCache: 'bypass' });
                    const fresh = mockCreateCommerceApiClients.mock.calls[0][0].fetch as typeof fetch;
                    await fresh('https://kv7kzm78.api.commercecloud.salesforce.com/basket', {
                        headers: { Authorization: 'Bearer fixture-token' },
                    });
                    await fresh('https://kv7kzm78.api.commercecloud.salesforce.com/basket', {
                        headers: { Authorization: 'Bearer fixture-token' },
                    });
                    expect(fetchScapi).toHaveBeenCalledTimes(2);
                    expect(fetchScapi).toHaveBeenLastCalledWith(
                        expect.anything(),
                        expect.objectContaining({ method: 'GET' })
                    );
                }
            );
        });
        it('passes the same dedupedFetch to createCommerceApiClients and to every custom client built via createOpenApiFetchClient', () => {
            createApiClients(mockContextProvider);

            // Both the built-in clients and every custom-API client in the registry loop receive
            // the exact same wrapped fetch — this is what lets Cloudflare routing apply uniformly
            // without this file (or the SDK) branching per client.
            const builtInFetch = sdkFetch();
            const customFetchArg = scapiMocks.mockCreateOpenApiFetchClient.mock.calls[0]?.[0];
            const customFetch = (customFetchArg as { fetch: unknown }).fetch;
            expect(builtInFetch).toBe(customFetch);
        });

        it('routes the shared dedupedFetch through scapi.fetch when a Cloudflare context is registered, and dedupe still collapses duplicate in-request calls', async () => {
            const fetchScapi = vi.fn(
                () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
            );
            const fakeCloudflare = { scapi: { fetch: fetchScapi } } as unknown as CloudflarePlatformContext;
            // Wire a logger so the dedupe cache-hit log has somewhere to go instead of falling
            // back to a real console logger.
            mockContextProvider.set(loggerContext, { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never);

            // `wrapPlatformFetch` reads the registered Cloudflare context synchronously while
            // `createApiClients` builds `dedupedFetch` — the context must be active for this call.
            // `createApiClients` itself is synchronous; the `Promise.resolve()` return just
            // satisfies `runWithCloudflareContext`'s `() => Promise<T>` signature.
            registerRuntime(Runtime.CLOUDFLARE);
            await runWithCloudflareContext(fakeCloudflare, () => {
                createApiClients(mockContextProvider);
                return Promise.resolve();
            });

            const dedupedFetch = sdkFetch();

            // Two concurrent identical GET calls collapse to one real call — proving dedupe still
            // applies — and that one real call reached the platform's `scapi.fetch` RPC rather than
            // `globalThis.fetch`, proving the custom-API (and built-in) Cloudflare bypass is fixed.
            const [a, b] = await Promise.all([
                dedupedFetch('https://kv7kzm78.api.commercecloud.salesforce.com/y', {
                    headers: { Authorization: 'Bearer shopper-token' },
                }),
                dedupedFetch('https://kv7kzm78.api.commercecloud.salesforce.com/y', {
                    headers: { Authorization: 'Bearer shopper-token' },
                }),
            ]);

            expect(fetchScapi).toHaveBeenCalledOnce();
            expect(a.status).toBe(200);
            expect(b.status).toBe(200);
        });

        it('applies the MRT_REQUEST_TIMEOUT hard timeout to a scapi.fetch call that never settles', async () => {
            vi.useFakeTimers();
            vi.stubEnv('MRT_REQUEST_TIMEOUT', '1000');
            try {
                const fetchScapi = vi.fn(() => new Promise<Response>(() => {}));
                const warn = vi.fn();
                mockContextProvider.set(loggerContext, { info: vi.fn(), warn, error: vi.fn() } as never);

                registerRuntime(Runtime.CLOUDFLARE);
                await runWithCloudflareContext(
                    { scapi: { fetch: fetchScapi } } as unknown as CloudflarePlatformContext,
                    () => {
                        createApiClients(mockContextProvider);
                        return Promise.resolve();
                    }
                );
                const dedupedFetch = mockCreateCommerceApiClients.mock.calls[0][0].fetch as typeof fetch;

                const pending = dedupedFetch('https://kv7kzm78.api.commercecloud.salesforce.com/y', {
                    headers: { Authorization: 'Bearer shopper-token' },
                });
                await Promise.all([
                    expect(pending).rejects.toMatchObject({
                        name: 'TimeoutError',
                        message: 'fetch timed out after 1000ms',
                    }),
                    vi.advanceTimersByTimeAsync(1000),
                ]);
                expect(fetchScapi).toHaveBeenCalledOnce();
                expect(warn).toHaveBeenCalledOnce();
            } finally {
                vi.unstubAllEnvs();
                vi.useRealTimers();
            }
        });

        it('does not route through scapi.fetch when no Cloudflare context is registered', async () => {
            const stubFetch = vi.fn(
                () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
            );
            vi.stubGlobal('fetch', stubFetch);

            createApiClients(mockContextProvider);

            const dedupedFetch = sdkFetch();
            await dedupedFetch('https://kv7kzm78.api.commercecloud.salesforce.com/y');

            expect(stubFetch).toHaveBeenCalledOnce();
        });
    });

    describe('credential source', () => {
        const scapiUrl = 'https://kv7kzm78.api.commercecloud.salesforce.com/test';
        const slasUrl =
            'https://kv7kzm78.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/o/oauth2/token';
        const bearer: ScapiAuthentication = {
            type: 'bearer',
            token: 'client-token',
            contextHeaders: { sfdc_usid: 'usid-1', sfdc_dw_dnt: '1', sfdc_shopper_context: 'ctx' },
        };

        function setSession(authMode?: SessionData['authMode'], extra: Partial<SessionData> = {}) {
            mockContextProvider.set(authContext, {
                ref: Promise.resolve({
                    accessToken: 'session-token',
                    accessTokenExpiry: Date.now() + 60_000,
                    customerId: 'c',
                    userType: 'guest',
                    dwsid: 'session-dwsid',
                    authMode,
                    ...extra,
                } satisfies SessionData),
            });
        }

        /** The middleware of clients created after the request's credential source was set, as the edge sets it. */
        function middlewareFor(authentication?: ScapiAuthentication) {
            scapiMocks.mockBuiltInUse.mockClear();
            if (authentication) mockContextProvider.set(scapiAuthenticationContext, authentication);
            createApiClients(mockContextProvider);
            return scapiMocks.mockBuiltInUse.mock.calls[1][0] as {
                onRequest: (args: { request: Request }) => Promise<Request>;
            };
        }

        beforeEach(() => setSession());

        it('ignores a credential source passed as a request option: only the request itself sets it', async () => {
            scapiMocks.mockBuiltInUse.mockClear();
            createApiClients(mockContextProvider, { authentication: bearer } as never);
            const middleware = scapiMocks.mockBuiltInUse.mock.calls[1][0] as {
                onRequest: (args: { request: Request }) => Promise<Request>;
            };

            const result = await middleware.onRequest({ request: new Request(scapiUrl) });

            expect(result.headers.get('Authorization')).toBeNull();
            expect(result.headers.get('sfdc_dwsid')).toBe('session-dwsid');
        });

        it('defaults to the session when the request set no credential source', async () => {
            const result = await middlewareFor().onRequest({ request: new Request(scapiUrl) });

            expect(result.headers.get('Authorization')).toBeNull();
            expect(result.headers.get('sfdc_dwsid')).toBe('session-dwsid');
        });

        it('bridges the session DWSID when the request published the session as its source', async () => {
            const result = await middlewareFor({ type: 'session' }).onRequest({ request: new Request(scapiUrl) });

            expect(result.headers.get('Authorization')).toBeNull();
            expect(result.headers.get('sfdc_dwsid')).toBe('session-dwsid');
        });

        it('reads the source when the request is sent, so a source published later applies', async () => {
            scapiMocks.mockBuiltInUse.mockClear();
            createApiClients(mockContextProvider);
            const middleware = scapiMocks.mockBuiltInUse.mock.calls[1][0] as {
                onRequest: (args: { request: Request }) => Promise<Request>;
            };
            mockContextProvider.set(scapiAuthenticationContext, bearer);

            const result = await middleware.onRequest({ request: new Request(scapiUrl) });

            expect(result.headers.get('Authorization')).toBe('Bearer client-token');
        });

        describe('bearer', () => {
            it('sends the token and the context headers and never the session DWSID', async () => {
                const result = await middlewareFor(bearer).onRequest({ request: new Request(scapiUrl) });

                expect(result.headers.get('Authorization')).toBe('Bearer client-token');
                expect(result.headers.get('sfdc_usid')).toBe('usid-1');
                expect(result.headers.get('sfdc_dw_dnt')).toBe('1');
                expect(result.headers.get('sfdc_shopper_context')).toBe('ctx');
                expect(result.headers.get('sfdc_dwsid')).toBeNull();
            });

            it('replaces an existing Authorization header and drops context headers it was not given', async () => {
                const request = new Request(scapiUrl, {
                    headers: { Authorization: 'Bearer other', sfdc_usid: 'stale', sfdc_dwsid: 'stale' },
                });

                const result = await middlewareFor({ type: 'bearer', token: 'client-token' }).onRequest({ request });

                expect(result.headers.get('Authorization')).toBe('Bearer client-token');
                expect(result.headers.get('sfdc_usid')).toBeNull();
                expect(result.headers.get('sfdc_dwsid')).toBeNull();
            });

            it.each([
                ['token exchange', slasUrl],
                ['credential login', slasUrl.replace('/oauth2/token', '/oauth2/login')],
            ])('lets SLAS authenticate its own %s call: no bearer token, no session DWSID, no context headers', async (_name, url) => {
                setSession(undefined, { dwsid: 'session-dwsid' });
                const request = new Request(url, { headers: { sfdc_dwsid: 'stale' } });

                const result = await middlewareFor(bearer).onRequest({ request });

                expect(result.headers.get('Authorization')).toBeNull();
                expect(result.headers.get('sfdc_dwsid')).toBeNull();
                expect(result.headers.get('sfdc_usid')).toBeNull();
                expect(result.headers.get('sfdc_dw_dnt')).toBeNull();
                expect(result.headers.get('sfdc_shopper_context')).toBeNull();
            });
        });

        // The credential source (where the credentials come from) and `authMode` (whose identity the session carries)
        // are separate axes. Every combination is either served with the credentials of its source or refused.
        describe.each([
            { source: 'session', authentication: { type: 'session' } as ScapiAuthentication },
            { source: 'bearer', authentication: bearer },
        ])('credential source $source', ({ source, authentication }) => {
            it.each([
                'shopper',
                'client-context-token',
                undefined,
            ] as const)('serves a session whose authMode is %s with the credentials of its source', async (authMode) => {
                setSession(authMode);

                const result = await middlewareFor(authentication).onRequest({ request: new Request(scapiUrl) });

                if (source === 'bearer') {
                    expect(result.headers.get('Authorization')).toBe('Bearer client-token');
                    expect(result.headers.get('sfdc_dwsid')).toBeNull();
                } else {
                    expect(result.headers.get('Authorization')).toBeNull();
                    expect(result.headers.get('sfdc_dwsid')).toBe('session-dwsid');
                }
            });

            it('does not serve a trusted-agent session unless it is the active cookie session of its agent', async () => {
                setSession('trusted-agent');
                const middleware = middlewareFor(authentication);

                // No active trusted-agent lifecycle exists in this request: neither source may carry its identity.
                const outcome = middleware.onRequest({ request: new Request(scapiUrl) });

                if (source === 'bearer') {
                    await expect(outcome).rejects.toThrow('Bearer authentication cannot carry a trusted agent session');
                } else {
                    await expect(outcome).rejects.toMatchObject({ name: 'AuthTokenInvalidError' });
                }
            });
        });
    });
});

// ===========================================================================
// Fetch-level dedupe — tests for `createDedupedFetch`, the opinionated reference
// dedupe implementation that wraps the base `fetch` before it's handed to the
// SCAPI clients.
// ===========================================================================

type MockLogger = {
    info: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
};

function makeContext(): RouterContextProvider & { logger: MockLogger } {
    // The registry is keyed by the context object itself (WeakMap), so any
    // unique object instance per "request" is sufficient for test isolation.
    // We wire a mock logger into `loggerContext` so cache-hit logging is
    // observable from tests (and so `getLogger(context)` doesn't fall back
    // to a console logger that would emit noise during the run).
    const store = new Map<unknown, unknown>();
    const logger: MockLogger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    };
    store.set(loggerContext, logger as unknown as Logger);
    const ctx = {
        get(key: unknown) {
            return store.get(key);
        },
        set(key: unknown, value: unknown) {
            store.set(key, value);
            return value;
        },
    } as unknown as RouterContextProvider & { logger: MockLogger };
    ctx.logger = logger;
    return ctx;
}

describe('createDedupedFetch', () => {
    function makeBaseFetch() {
        let counter = 0;
        return vi.fn(() => {
            const id = ++counter;
            return Promise.resolve(
                new Response(JSON.stringify({ id }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                })
            );
        });
    }

    it('does not reuse reads after authentication changes within the request', async () => {
        const ctx = makeContext();
        const storage = new Map([
            ['accessToken', 'guest-token'],
            ['customerId', 'guest'],
            ['userType', 'guest'],
        ]);
        ctx.set(authStorageContext, storage as never);
        const baseFetch = makeBaseFetch();
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);
        const url = 'https://api.example.com/products/product';
        expect(await (await fetch(url)).json()).toEqual({ id: 1 });
        storage.set('accessToken', 'registered-token');
        storage.set('customerId', 'registered');
        storage.set('userType', 'registered');
        expect(await (await fetch(url)).json()).toEqual({ id: 2 });
        expect(await (await fetch(url)).json()).toEqual({ id: 2 });
        storage.clear();
        expect(await (await fetch(url)).json()).toEqual({ id: 3 });
        expect(baseFetch).toHaveBeenCalledTimes(3);
    });

    it('shares one underlying fetch for two parallel identical GETs', async () => {
        const ctx = makeContext();
        const baseFetch = makeBaseFetch();
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        const [r1, r2] = await Promise.all([fetch('https://api.example.com/x'), fetch('https://api.example.com/x')]);

        expect(baseFetch).toHaveBeenCalledTimes(1);
        // The second caller hit the cache and emits an info log.
        expect(ctx.logger.info).toHaveBeenCalledTimes(1);
        expect(ctx.logger.info).toHaveBeenCalledWith('[ApiClients] fetch cache hit GET /x');
        // Both callers must be able to consume the body independently (responses are cloned).
        await expect(r1.json()).resolves.toEqual({ id: 1 });
        await expect(r2.json()).resolves.toEqual({ id: 1 });
    });

    it('treats reordered query parameters as identical', async () => {
        const ctx = makeContext();
        const baseFetch = makeBaseFetch();
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        await Promise.all([fetch('https://api.example.com/x?a=1&b=2'), fetch('https://api.example.com/x?b=2&a=1')]);

        expect(baseFetch).toHaveBeenCalledTimes(1);
        expect(ctx.logger.info).toHaveBeenCalledTimes(1);
        // Query keys are sorted and values are masked, so reordered params produce a stable log line.
        expect(ctx.logger.info).toHaveBeenCalledWith('[ApiClients] fetch cache hit GET /x?a=*&b=*');
    });

    it('masks customer IDs in logged cache-hit paths', async () => {
        const ctx = makeContext();
        const fetch = createDedupedFetch(ctx, makeBaseFetch() as unknown as typeof globalThis.fetch);
        const url = 'https://api.example.com/customer/shopper-customers/v1/customers/derived-id/product-lists';
        await Promise.all([fetch(url), fetch(url)]);
        expect(ctx.logger.info).toHaveBeenCalledWith(
            '[ApiClients] fetch cache hit GET /customer/shopper-customers/v1/customers/*/product-lists'
        );
    });

    it('masks shopper context USIDs in logged cache-hit paths', async () => {
        const ctx = makeContext();
        const fetch = createDedupedFetch(ctx, makeBaseFetch() as unknown as typeof globalThis.fetch);
        const url = 'https://api.example.com/shopper/shopper-context/v1/organizations/org/shopper-context/private-usid';
        await Promise.all([fetch(url), fetch(url)]);
        expect(ctx.logger.info).toHaveBeenCalledWith(
            '[ApiClients] fetch cache hit GET /shopper/shopper-context/v1/organizations/org/shopper-context/*'
        );
    });

    it('does not dedupe POST requests', async () => {
        const ctx = makeContext();
        const baseFetch = makeBaseFetch();
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        await Promise.all([
            fetch('https://api.example.com/x', { method: 'POST', body: 'a' }),
            fetch('https://api.example.com/x', { method: 'POST', body: 'a' }),
        ]);

        expect(baseFetch).toHaveBeenCalledTimes(2);
        // Mutations are never cache hits — no info log should fire.
        expect(ctx.logger.info).not.toHaveBeenCalled();
    });

    it('isolates registries between two contexts (no cross-request leakage)', async () => {
        const ctxA = makeContext();
        const ctxB = makeContext();
        const baseFetch = makeBaseFetch();
        const fetchA = createDedupedFetch(ctxA, baseFetch as unknown as typeof globalThis.fetch);
        const fetchB = createDedupedFetch(ctxB, baseFetch as unknown as typeof globalThis.fetch);

        await fetchA('https://api.example.com/x');
        await fetchB('https://api.example.com/x');

        expect(baseFetch).toHaveBeenCalledTimes(2);
    });

    it('shares a rejected promise across concurrent callers and evicts on rejection', async () => {
        const ctx = makeContext();
        const baseFetch = vi.fn();
        baseFetch.mockRejectedValueOnce(new Error('network'));
        // Second call (after eviction) succeeds.
        baseFetch.mockResolvedValueOnce(new Response('ok'));
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        const p1 = fetch('https://api.example.com/x');
        const p2 = fetch('https://api.example.com/x');
        await expect(p1).rejects.toThrow('network');
        await expect(p2).rejects.toThrow('network');
        expect(baseFetch).toHaveBeenCalledTimes(1);

        // Subsequent identical call retries because the rejected entry was evicted.
        await expect(fetch('https://api.example.com/x')).resolves.toBeInstanceOf(Response);
        expect(baseFetch).toHaveBeenCalledTimes(2);
    });

    it('evicts a 401 response so a credential-recovery retry reaches the network', async () => {
        const ctx = makeContext();
        const baseFetch = vi
            .fn()
            .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
            .mockResolvedValueOnce(new Response('recovered', { status: 200 }));
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        await expect(fetch('https://api.example.com/x')).resolves.toMatchObject({ status: 401 });
        await expect((await fetch('https://api.example.com/x')).text()).resolves.toBe('recovered');

        expect(baseFetch).toHaveBeenCalledTimes(2);
    });

    it('clears the registry on mutation settle (read → mutate → re-read)', async () => {
        const ctx = makeContext();
        const baseFetch = makeBaseFetch();
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        await fetch('https://api.example.com/x');
        await fetch('https://api.example.com/x');
        expect(baseFetch).toHaveBeenCalledTimes(1);
        // Second GET was a cache hit.
        expect(ctx.logger.info).toHaveBeenCalledTimes(1);
        expect(ctx.logger.info).toHaveBeenLastCalledWith('[ApiClients] fetch cache hit GET /x');

        await fetch('https://api.example.com/x', { method: 'POST', body: 'a' });

        await fetch('https://api.example.com/x');
        // 1 GET (deduped) + 1 POST + 1 GET after invalidation = 3.
        expect(baseFetch).toHaveBeenCalledTimes(3);
        // Post-invalidation read missed the cache, so the info log count did not change.
        expect(ctx.logger.info).toHaveBeenCalledTimes(1);
    });

    it('clears the registry across URL boundaries on mutation settle', async () => {
        const ctx = makeContext();
        const baseFetch = makeBaseFetch();
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        await fetch('https://api.example.com/a');
        await fetch('https://api.example.com/b');
        expect(baseFetch).toHaveBeenCalledTimes(2);

        await fetch('https://api.example.com/x', { method: 'POST', body: 'a' });

        await fetch('https://api.example.com/a');
        await fetch('https://api.example.com/b');
        // 2 GETs + 1 POST + 2 fresh GETs after invalidation = 5.
        expect(baseFetch).toHaveBeenCalledTimes(5);
    });

    it('invalidates on mutation rejection (failure must not leave stale cache)', async () => {
        const ctx = makeContext();
        const baseFetch = vi.fn();
        baseFetch.mockResolvedValueOnce(new Response('ok')); // first GET
        baseFetch.mockRejectedValueOnce(new Error('boom')); // POST fails
        baseFetch.mockResolvedValueOnce(new Response('ok')); // second GET (after invalidation)
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        await fetch('https://api.example.com/x');
        await expect(fetch('https://api.example.com/x', { method: 'POST', body: 'a' })).rejects.toThrow('boom');

        await fetch('https://api.example.com/x');
        expect(baseFetch).toHaveBeenCalledTimes(3);
    });

    it('lets concurrent in-flight reads complete against the pre-mutation snapshot', async () => {
        const ctx = makeContext();

        let resolveGet: ((value: Response) => void) | undefined;
        const baseFetch = vi.fn();
        baseFetch.mockImplementationOnce(
            () =>
                new Promise<Response>((resolve) => {
                    resolveGet = resolve;
                })
        );
        baseFetch.mockResolvedValueOnce(new Response('mutated')); // POST
        baseFetch.mockResolvedValueOnce(new Response('fresh')); // GET after invalidation
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        const inFlight = fetch('https://api.example.com/x');

        // Mutation settles while the read is still pending.
        await fetch('https://api.example.com/x', { method: 'POST', body: 'a' });

        // Pending read resolves to its original (pre-mutation) response.
        resolveGet?.(new Response('snapshot'));
        await expect((await inFlight).text()).resolves.toBe('snapshot');

        // 1 pending GET + 1 POST = 2 underlying calls so far.
        expect(baseFetch).toHaveBeenCalledTimes(2);

        // Subsequent read goes to the network.
        await fetch('https://api.example.com/x');
        expect(baseFetch).toHaveBeenCalledTimes(3);
    });

    it('passes a Request object through to the base fetch (reconstructed to neutralize signal)', async () => {
        const ctx = makeContext();
        const baseFetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
            Promise.resolve(new Response('ok'))
        );
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        const req = new Request('https://api.example.com/x', {
            method: 'GET',
            headers: { 'X-Test': 'value' },
        });
        await fetch(req);

        // Underlying fetch must receive a Request (so SDK Request semantics — method, headers, body —
        // survive), but it MUST NOT be the caller's Request: we reconstruct so the inner Request's signal
        // is independent of any signal the caller may have attached to its own Request.
        expect(baseFetch).toHaveBeenCalledTimes(1);
        const passedInput = baseFetch.mock.calls[0][0] as Request;
        expect(passedInput).toBeInstanceOf(Request);
        expect(passedInput).not.toBe(req);
        expect(passedInput.url).toBe(req.url);
        expect(passedInput.method).toBe('GET');
        expect(passedInput.headers.get('X-Test')).toBe('value');
    });

    it('dedupes HEAD requests and shares the response across callers', async () => {
        const ctx = makeContext();
        const baseFetch = makeBaseFetch();
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        const [r1, r2] = await Promise.all([
            fetch('https://api.example.com/x', { method: 'HEAD' }),
            fetch('https://api.example.com/x', { method: 'HEAD' }),
        ]);

        expect(baseFetch).toHaveBeenCalledTimes(1);
        // The HEAD cache hit is logged with the matching method.
        expect(ctx.logger.info).toHaveBeenCalledTimes(1);
        expect(ctx.logger.info).toHaveBeenCalledWith('[ApiClients] fetch cache hit HEAD /x');
        // Each cache hit returns its own clone — both callers can read independently.
        expect(r1).toBeInstanceOf(Response);
        expect(r2).toBeInstanceOf(Response);
    });

    it('logs the URL pathname and query keys with masked values on cache hit', async () => {
        const ctx = makeContext();
        const baseFetch = makeBaseFetch();
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        await Promise.all([
            fetch('https://api.example.com/baskets/abc?siteId=site&locale=en-US&token=secret&customerId=12345'),
            fetch('https://api.example.com/baskets/abc?siteId=site&locale=en-US&token=secret&customerId=12345'),
        ]);

        expect(ctx.logger.info).toHaveBeenCalledTimes(1);
        const message = ctx.logger.info.mock.calls[0][0] as string;
        // Pathname + sorted query keys; values for sensitive keys are masked, but `locale` and `siteId` are
        // global SCAPI routing parameters and kept verbatim for diagnostics.
        expect(message).toBe(
            '[ApiClients] fetch cache hit GET /baskets/abc?customerId=*&locale=en-US&siteId=site&token=*'
        );
        expect(message).not.toContain('api.example.com');
        expect(message).not.toContain('secret');
        expect(message).not.toContain('12345');
    });

    it.each([
        'PUT',
        'PATCH',
        'DELETE',
    ])('invalidates the registry on %s settle (not just POST)', async (mutationMethod) => {
        const ctx = makeContext();
        const baseFetch = makeBaseFetch();
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        await fetch('https://api.example.com/x');
        await fetch('https://api.example.com/x');
        expect(baseFetch).toHaveBeenCalledTimes(1);

        await fetch('https://api.example.com/x', { method: mutationMethod, body: 'a' });

        await fetch('https://api.example.com/x');
        // 1 GET (deduped) + 1 mutation + 1 GET after invalidation = 3.
        expect(baseFetch).toHaveBeenCalledTimes(3);
    });

    it('serializes concurrent mutations and invalidates the registry once each settles', async () => {
        const ctx = makeContext();
        const baseFetch = vi.fn();
        baseFetch.mockResolvedValueOnce(new Response('initial'));
        baseFetch.mockResolvedValueOnce(new Response('m1'));
        baseFetch.mockResolvedValueOnce(new Response('m2'));
        baseFetch.mockResolvedValueOnce(new Response('fresh'));
        const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

        // Prime the cache with one read.
        await fetch('https://api.example.com/x');
        expect(baseFetch).toHaveBeenCalledTimes(1);

        // Two concurrent mutations — each must hit the network (mutations are never deduped).
        await Promise.all([
            fetch('https://api.example.com/x', { method: 'POST', body: '1' }),
            fetch('https://api.example.com/x', { method: 'POST', body: '2' }),
        ]);
        expect(baseFetch).toHaveBeenCalledTimes(3);

        // After both mutations settle the registry is empty, so a fresh read goes to the network.
        await fetch('https://api.example.com/x');
        expect(baseFetch).toHaveBeenCalledTimes(4);
    });

    describe('abort handling', () => {
        // Construct a base fetch that resolves only when we tell it to, so we can interleave aborts.
        function makeControllableFetch() {
            let resolveCurrent: ((response: Response) => void) | undefined;
            const baseFetch = vi.fn(
                (_input: RequestInfo | URL, _init?: RequestInit) =>
                    new Promise<Response>((resolve) => {
                        resolveCurrent = resolve;
                    })
            );
            return {
                baseFetch,
                resolve: (response = new Response('ok')) => {
                    resolveCurrent?.(response);
                    resolveCurrent = undefined;
                },
            };
        }

        it("does not forward the caller's signal to the underlying fetch", async () => {
            const ctx = makeContext();
            const { baseFetch, resolve } = makeControllableFetch();
            const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            const controller = new AbortController();
            const fetchPromise = fetch('https://api.example.com/x', { signal: controller.signal });

            // Whatever init was passed to the underlying fetch must NOT carry the caller's signal — otherwise
            // the next assertion (caller's abort doesn't cancel the underlying fetch) would be a coincidence.
            expect(baseFetch).toHaveBeenCalledTimes(1);
            const passedInit = baseFetch.mock.calls[0]?.[1];
            expect(passedInit?.signal).toBeUndefined();

            controller.abort(new Error('caller aborted'));
            await expect(fetchPromise).rejects.toThrow('caller aborted');

            // Underlying fetch is still running — it has not been aborted.
            resolve();
            // Allow the unraced underlying fetch to settle without errors leaking out.
            await new Promise<void>((r) => setTimeout(r, 0));
        });

        it('aborts only the calling await, not the shared fetch (other callers complete normally)', async () => {
            const ctx = makeContext();
            const { baseFetch, resolve } = makeControllableFetch();
            const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            const controllerA = new AbortController();
            const a = fetch('https://api.example.com/x', { signal: controllerA.signal });
            const b = fetch('https://api.example.com/x'); // no signal

            controllerA.abort(new Error('A only'));
            await expect(a).rejects.toThrow('A only');

            // The underlying fetch was not aborted by A's abort, so B can still resolve.
            resolve(new Response('shared body'));
            await expect((await b).text()).resolves.toBe('shared body');

            expect(baseFetch).toHaveBeenCalledTimes(1);
        });

        it('rejects immediately when the caller signal is already aborted', async () => {
            const ctx = makeContext();
            const baseFetch = makeBaseFetch();
            const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            const controller = new AbortController();
            controller.abort(new Error('already gone'));

            // The signal was already aborted before fetch was called. Caller's await must reject.
            await expect(fetch('https://api.example.com/x', { signal: controller.signal })).rejects.toThrow(
                'already gone'
            );
        });

        it.each([
            'GET',
            'HEAD',
            'POST',
            'PUT',
            'PATCH',
            'DELETE',
        ])('does not call the underlying fetch for a %s when the caller signal is already aborted', async (method) => {
            const ctx = makeContext();
            const baseFetch = makeBaseFetch();
            const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);
            const reason = new Error('already gone');

            await expect(
                fetch('https://api.example.com/x', { method, signal: AbortSignal.abort(reason) })
            ).rejects.toBe(reason);
            expect(baseFetch).not.toHaveBeenCalled();
        });

        it('does not call the underlying fetch when a Request input carries an already-aborted signal', async () => {
            const ctx = makeContext();
            const baseFetch = makeBaseFetch();
            const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);
            const reason = new Error('already gone');
            const req = new Request('https://api.example.com/x', { method: 'POST', signal: AbortSignal.abort(reason) });

            await expect(fetch(req)).rejects.toBe(reason);
            expect(baseFetch).not.toHaveBeenCalled();
        });

        it('does not forward a signal carried on a Request input to the underlying fetch', async () => {
            const ctx = makeContext();
            const { baseFetch, resolve } = makeControllableFetch();
            const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            const controller = new AbortController();
            const req = new Request('https://api.example.com/x', { signal: controller.signal });
            const fetchPromise = fetch(req);

            expect(baseFetch).toHaveBeenCalledTimes(1);
            const passedInput = baseFetch.mock.calls[0][0] as Request;
            // The underlying fetch must receive a Request whose signal is NOT the caller's signal.
            expect(passedInput).toBeInstanceOf(Request);
            expect(passedInput).not.toBe(req);
            expect(passedInput.signal).not.toBe(controller.signal);
            expect(passedInput.signal.aborted).toBe(false);

            controller.abort(new Error('caller aborted via Request'));
            await expect(fetchPromise).rejects.toThrow('caller aborted via Request');

            // Underlying fetch's signal must NOT have followed the caller's abort.
            expect(passedInput.signal.aborted).toBe(false);

            resolve();
            await new Promise<void>((r) => setTimeout(r, 0));
        });

        it('aborts only the calling await when the signal is on a Request input (other callers complete)', async () => {
            const ctx = makeContext();
            const { baseFetch, resolve } = makeControllableFetch();
            const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            const controllerA = new AbortController();
            const reqA = new Request('https://api.example.com/x', { signal: controllerA.signal });
            const a = fetch(reqA);
            const b = fetch('https://api.example.com/x'); // no signal

            controllerA.abort(new Error('A only (Request signal)'));
            await expect(a).rejects.toThrow('A only (Request signal)');

            // Underlying fetch was not aborted — the second caller still observes a normal resolution.
            resolve(new Response('shared body'));
            await expect((await b).text()).resolves.toBe('shared body');

            expect(baseFetch).toHaveBeenCalledTimes(1);
        });

        it('keeps the cache populated for later (non-aborted) callers when the first caller aborts', async () => {
            const ctx = makeContext();
            const { baseFetch, resolve } = makeControllableFetch();
            const fetch = createDedupedFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            const controllerA = new AbortController();
            const a = fetch('https://api.example.com/x', { signal: controllerA.signal });
            controllerA.abort(new Error('A bailed'));
            await expect(a).rejects.toThrow('A bailed');

            // A second caller arrives after A aborted — should still share the in-flight fetch (no new fetch).
            const b = fetch('https://api.example.com/x');
            expect(baseFetch).toHaveBeenCalledTimes(1);

            resolve(new Response('shared'));
            await expect((await b).text()).resolves.toBe('shared');
        });
    });
});

// ===========================================================================
// Hard timeout — tests for `createTimeoutFetch`, the wrapper that brackets
// outgoing fetches with an AbortController-driven hard timeout. Composed with
// `createDedupedFetch` in `createApiClients` so one timer governs each real
// network call.
// ===========================================================================

describe('createTimeoutFetch', () => {
    it('keeps shared metadata readable when one deduped caller aborts, then releases its only timer', async () => {
        vi.useFakeTimers();
        const ctx = makeContext();
        const deadline = acquirePageMetaTagsDeadline(ctx, 1500);
        const controlled = makeControllableFetch();
        const wrapped = createDedupedFetch(
            ctx,
            createTimeoutFetch(
                ctx,
                controlled.baseFetch,
                5000,
                () => getPageMetaTagsRemainingMs(ctx),
                () => getPageMetaTagsSignal(ctx)
            )
        );
        const caller = new AbortController();
        const first = wrapped('https://api.example/page-meta-tags/home', { signal: caller.signal });
        const rejected = expect(first).rejects.toThrow('caller left');
        const second = wrapped('https://api.example/page-meta-tags/home');
        caller.abort(new Error('caller left'));
        await rejected;
        expect(deadline.signal.aborted).toBe(false);
        expect(controlled.baseFetch).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(1);
        controlled.resolve(new Response('{"data":[]}'));
        const response = await second;
        expect(response.bodyUsed).toBe(false);
        expect(await response.json()).toEqual({ data: [] });
        deadline.release();
        expect(vi.getTimerCount()).toBe(0);
        vi.useRealTimers();
    });
    it('cancels a late response from a transport that ignored shared abort', async () => {
        vi.useFakeTimers();
        const ctx = makeContext();
        const deadline = acquirePageMetaTagsDeadline(ctx, 50);
        let finish!: (response: Response) => void;
        const baseFetch = vi.fn(
            () =>
                new Promise<Response>((resolve) => {
                    finish = resolve;
                })
        );
        const wrapped = createTimeoutFetch(
            ctx,
            baseFetch,
            null,
            () => getPageMetaTagsRemainingMs(ctx),
            () => getPageMetaTagsSignal(ctx)
        );
        const pending = wrapped('https://api.example/page-meta-tags/home');
        const rejected = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
        await vi.advanceTimersByTimeAsync(50);
        await rejected;
        const cancel = vi.fn();
        finish(new Response(new ReadableStream({ cancel })));
        await vi.advanceTimersByTimeAsync(0);
        expect(cancel).toHaveBeenCalledTimes(1);
        deadline.release();
        expect(vi.getTimerCount()).toBe(0);
        vi.useRealTimers();
    });

    it('uses the remaining request deadline after page lookup and never restarts an expired budget', async () => {
        vi.useFakeTimers();
        try {
            const ctx = makeContext();
            startPageMetaTagsDeadline(ctx, 1500);
            await vi.advanceTimersByTimeAsync(1000);
            const controlled = makeControllableFetch();
            const wrapped = createTimeoutFetch(ctx, controlled.baseFetch, null, () => getPageMetaTagsRemainingMs(ctx));
            const pending = wrapped('https://api.example.test/page-meta-tags/content_detail');
            const rejection = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
            await vi.advanceTimersByTimeAsync(499);
            expect(controlled.getSignal()?.aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            await rejection;
            startPageMetaTagsDeadline(ctx, 1500);
            await expect(wrapped('https://api.example.test/page-meta-tags/home')).rejects.toMatchObject({
                name: 'TimeoutError',
            });
            expect(controlled.baseFetch).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });
    function makeControllableFetch() {
        let resolveCurrent: ((response: Response) => void) | undefined;
        let rejectCurrent: ((reason: unknown) => void) | undefined;
        let lastSignal: AbortSignal | undefined;
        const baseFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
            const signal = init?.signal ?? undefined;
            lastSignal = signal;
            // Mirror `globalThis.fetch`: when the signal aborts, the fetch promise rejects with the signal's reason.
            return new Promise<Response>((resolve, reject) => {
                resolveCurrent = resolve;
                rejectCurrent = reject;
                if (signal) {
                    if (signal.aborted) {
                        reject(signal.reason);
                        return;
                    }
                    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                }
            });
        });
        return {
            baseFetch,
            resolve: (response = new Response('ok')) => {
                resolveCurrent?.(response);
                resolveCurrent = undefined;
                rejectCurrent = undefined;
            },
            reject: (reason: unknown) => {
                rejectCurrent?.(reason);
                resolveCurrent = undefined;
                rejectCurrent = undefined;
            },
            getSignal: () => lastSignal,
        };
    }

    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it.each([
        { global: null, custom: 1500, deadline: 1500 },
        { global: 1000, custom: 1500, deadline: 1000 },
        { global: 5000, custom: 1500, deadline: 1500 },
    ])('aborts the real fetch at the smaller metadata deadline: $deadline', async ({ global, custom, deadline }) => {
        const ctx = makeContext();
        const controlled = makeControllableFetch();
        const wrapped = createDedupedFetch(
            ctx,
            createTimeoutFetch(ctx, controlled.baseFetch, global, () => custom)
        );
        const first = wrapped('https://api.example.test/page-meta-tags/home');
        const second = wrapped('https://api.example.test/page-meta-tags/home');
        const firstRejection = expect(first).rejects.toMatchObject({ name: 'TimeoutError' });
        const secondRejection = expect(second).rejects.toMatchObject({ name: 'TimeoutError' });
        await vi.advanceTimersByTimeAsync(deadline - 1);
        expect(controlled.getSignal()?.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await Promise.all([firstRejection, secondRejection]);
        expect(controlled.baseFetch).toHaveBeenCalledTimes(1);
        expect(controlled.getSignal()?.aborted).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('leaves unrelated requests without a new deadline when MRT has none', async () => {
        const ctx = makeContext();
        const controlled = makeControllableFetch();
        const wrapped = createTimeoutFetch(ctx, controlled.baseFetch, null, () => null);
        const pending = wrapped('https://api.example.test/products');
        expect(vi.getTimerCount()).toBe(0);
        controlled.resolve();
        await expect(pending).resolves.toBeInstanceOf(Response);
        expect(controlled.getSignal()).toBeUndefined();
    });

    it.each([
        null,
        25,
    ])('keeps the metadata deadline through a stalled body with global budget %s', async (globalBudget) => {
        const ctx = makeContext();
        const cancel = vi.fn();
        let stream!: ReadableStreamDefaultController<Uint8Array>;
        const response = new Response(
            new ReadableStream<Uint8Array>({
                start(controller) {
                    stream = controller;
                    controller.enqueue(new TextEncoder().encode('{"data":'));
                },
                cancel,
            })
        );
        let signal: AbortSignal | null | undefined;
        const baseFetch: typeof fetch = vi.fn((_input, init) => {
            signal = init?.signal;
            return Promise.resolve(response);
        });
        const wrapped = createDedupedFetch(
            ctx,
            createTimeoutFetch(ctx, baseFetch, globalBudget, () => 50)
        );
        const deadline = globalBudget ?? 50;
        const calls = [
            wrapped('https://api.example.test/page-meta-tags/home'),
            wrapped('https://api.example.test/page-meta-tags/home'),
        ];
        const results = Promise.allSettled(calls.map(async (call) => (await call).json()));
        try {
            await vi.advanceTimersByTimeAsync(deadline - 1);
            expect(signal?.aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            expect(signal?.aborted).toBe(true);
            expect(await results).toEqual([
                { status: 'rejected', reason: expect.objectContaining({ name: 'TimeoutError' }) },
                { status: 'rejected', reason: expect.objectContaining({ name: 'TimeoutError' }) },
            ]);
            expect(baseFetch).toHaveBeenCalledTimes(1);
            expect(cancel).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            if (!cancel.mock.calls.length) stream.error(new Error('test cleanup'));
            await results;
        }
    });

    it('returns the original readable metadata response after its body completes within budget', async () => {
        const ctx = makeContext();
        let stream!: ReadableStreamDefaultController<Uint8Array>;
        const response = new Response(
            new ReadableStream<Uint8Array>({
                start(controller) {
                    stream = controller;
                },
            }),
            {
                status: 201,
                statusText: 'Created',
                headers: { 'x-test': 'preserved' },
            }
        );
        const wrapped = createTimeoutFetch(ctx, vi.fn().mockResolvedValue(response), 1000, () => 50);
        let settled = false;
        const pending = wrapped('https://api.example.test/page-meta-tags/home').then((value) => {
            settled = true;
            return value;
        });
        try {
            await vi.advanceTimersByTimeAsync(25);
            expect(settled).toBe(false);
        } finally {
            stream.enqueue(new TextEncoder().encode('{"data":[]}'));
            stream.close();
        }
        expect(await pending).toBe(response);
        expect(response.bodyUsed).toBe(false);
        expect(await response.json()).toEqual({ data: [] });
        expect(vi.getTimerCount()).toBe(0);
        expect(ctx.logger.warn).not.toHaveBeenCalled();
    });

    it('cancels a stalled metadata body on caller abort without logging a timeout', async () => {
        const ctx = makeContext();
        const cancel = vi.fn();
        const response = new Response(new ReadableStream({ cancel }));
        const controller = new AbortController();
        const wrapped = createTimeoutFetch(ctx, vi.fn().mockResolvedValue(response), null, () => 50);
        const pending = wrapped('https://api.example.test/page-meta-tags/home', { signal: controller.signal });
        const rejection = expect(pending).rejects.toThrow('caller left');
        await vi.advanceTimersByTimeAsync(1);
        controller.abort(new Error('caller left'));
        await rejection;
        expect(cancel).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        expect(ctx.logger.warn).not.toHaveBeenCalled();
    });

    it('preserves header-time streaming for responses without a metadata budget', async () => {
        const ctx = makeContext();
        const cancel = vi.fn();
        const response = new Response(new ReadableStream({ cancel }));
        const wrapped = createTimeoutFetch(ctx, vi.fn().mockResolvedValue(response), 1000, () => null);
        expect(await wrapped('https://api.example.test/products')).toBe(response);
        expect(vi.getTimerCount()).toBe(0);
        await response.body?.cancel();
        expect(cancel).toHaveBeenCalledTimes(1);
    });

    it('returns baseFetch unchanged when timeoutMs is null (no wrapping overhead)', () => {
        const ctx = makeContext();
        const baseFetch = vi.fn();
        const wrapped = createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, null);
        // Identity check: a null timeout yields the very same function.
        expect(wrapped).toBe(baseFetch);
        expect(ctx.logger.warn).not.toHaveBeenCalled();
    });

    it('rejects with a TimeoutError and logs once on Cloudflare when scapi.fetch never settles', async () => {
        const ctx = makeContext();
        const fetchScapi = vi.fn(() => new Promise<Response>(() => {}));
        registerRuntime(Runtime.CLOUDFLARE);
        const platformFetch = await runWithCloudflareContext(
            { scapi: { fetch: fetchScapi } } as unknown as CloudflarePlatformContext,
            () => Promise.resolve(resolvePlatformFetch(globalThis.fetch))
        );
        const wrapped = createTimeoutFetch(ctx, platformFetch, 1000);

        const promise = wrapped('https://api.example.com/x?token=secret', {
            headers: { Authorization: 'Bearer shopper-token' },
        });
        await Promise.all([
            expect(promise).rejects.toMatchObject({ name: 'TimeoutError', message: 'fetch timed out after 1000ms' }),
            vi.advanceTimersByTimeAsync(1000),
        ]);
        expect(fetchScapi).toHaveBeenCalledTimes(1);
        expect(ctx.logger.warn).toHaveBeenCalledTimes(1);
    });

    describe('input validation (fail-open with warning)', () => {
        // Misconfiguration at the system boundary (e.g. PUBLIC__ env var typo) must not brick SCAPI.
        // Invalid values become a no-op + one warn log so ops can see what happened.
        it.each([
            ['zero', 0],
            ['negative', -1],
            ['NaN', Number.NaN],
            ['Infinity', Number.POSITIVE_INFINITY],
            ['fractional', 1.5],
        ])('returns baseFetch unchanged for %s and emits one warn log', (_label, value) => {
            const ctx = makeContext();
            const baseFetch = vi.fn();
            const wrapped = createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, value);
            expect(wrapped).toBe(baseFetch);
            expect(ctx.logger.warn).toHaveBeenCalledTimes(1);
            const [message, metadata] = ctx.logger.warn.mock.calls[0];
            expect(message).toBe(
                '[ApiClients] ignoring invalid timeoutMs; expected a positive integer, no timeout will be applied'
            );
            expect(metadata).toEqual({ timeoutMs: value });
        });

        it('warns at most once per request context across repeated invalid calls', () => {
            const ctx = makeContext();
            const baseFetch = vi.fn();
            createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, 0);
            createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, -1);
            createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, Number.NaN);
            // Single shared context → one warn line, not three.
            expect(ctx.logger.warn).toHaveBeenCalledTimes(1);
        });

        it('warns separately per request context (no cross-request bleed)', () => {
            const ctxA = makeContext();
            const ctxB = makeContext();
            const baseFetch = vi.fn();
            createTimeoutFetch(ctxA, baseFetch as unknown as typeof globalThis.fetch, 0);
            createTimeoutFetch(ctxB, baseFetch as unknown as typeof globalThis.fetch, 0);
            // Each context is its own observability scope and gets its own warn line.
            expect(ctxA.logger.warn).toHaveBeenCalledTimes(1);
            expect(ctxB.logger.warn).toHaveBeenCalledTimes(1);
        });
    });

    it('aborts the underlying fetch when the timer fires and rejects with a TimeoutError', async () => {
        const ctx = makeContext();
        const { baseFetch, getSignal } = makeControllableFetch();
        const wrapped = createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, 1000);

        const promise = wrapped('https://api.example.com/x');

        // Underlying fetch was invoked with a signal that has not yet aborted.
        expect(baseFetch).toHaveBeenCalledTimes(1);
        const passedInit = baseFetch.mock.calls[0]?.[1];
        expect(passedInit?.signal).toBeDefined();
        expect(passedInit?.signal?.aborted).toBe(false);

        // `expect(...).rejects` attaches its handler synchronously, so we pair it with the timer
        // advancement to avoid an unhandled-rejection warning during the fake-timer drain.
        await Promise.all([
            expect(promise).rejects.toMatchObject({ name: 'TimeoutError' }),
            vi.advanceTimersByTimeAsync(1000),
        ]);

        // The signal forwarded to baseFetch is now aborted with a TimeoutError.
        const signal = getSignal();
        expect(signal?.aborted).toBe(true);
        expect((signal?.reason as Error)?.name).toBe('TimeoutError');
    });

    describe('rejection shape (mirrors AbortSignal.timeout)', () => {
        // The wrapper rejects with `new DOMException('fetch timed out after Nms', 'TimeoutError')`,
        // matching the standard `AbortSignal.timeout()` reason shape so callers can use the
        // standard `err.name === 'TimeoutError'` idiom. These tests pin that contract.

        async function runTimeout(timeoutMs: number) {
            const ctx = makeContext();
            const { baseFetch, getSignal } = makeControllableFetch();
            const wrapped = createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, timeoutMs);
            const promise = wrapped('https://api.example.com/x').catch((e: unknown) => e);
            await vi.advanceTimersByTimeAsync(timeoutMs);
            const error = (await promise) as Error;
            return { error, signal: getSignal() };
        }

        it('rejects with name === "TimeoutError"', async () => {
            const { error } = await runTimeout(1000);
            expect(error.name).toBe('TimeoutError');
        });

        it('error message includes the configured timeoutMs', async () => {
            const { error } = await runTimeout(2500);
            expect(error.message).toBe('fetch timed out after 2500ms');
        });

        it("aborted signal's reason is the same DOMException the caller observes", async () => {
            const { error, signal } = await runTimeout(1000);
            // The reason set on the controller is what propagates: same object identity from the abort
            // listener through to the rejected promise.
            expect(signal?.reason).toBe(error);
            expect(signal?.reason).toBeInstanceOf(DOMException);
            const reason = signal?.reason as DOMException;
            expect(reason.name).toBe('TimeoutError');
        });
    });

    it('does not abort or log when the underlying fetch resolves before the timer', async () => {
        const ctx = makeContext();
        const { baseFetch, resolve, getSignal } = makeControllableFetch();
        const wrapped = createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, 1000);

        const promise = wrapped('https://api.example.com/x');
        resolve(new Response('hello'));
        const response = await promise;

        await expect(response.text()).resolves.toBe('hello');

        // Advancing past the deadline must not retroactively abort or log — the timer was cleared.
        await vi.advanceTimersByTimeAsync(2000);
        expect(getSignal()?.aborted).toBe(false);
        expect(ctx.logger.warn).not.toHaveBeenCalled();
    });

    it('does not abort or log when the underlying fetch rejects before the timer', async () => {
        const ctx = makeContext();
        const { baseFetch, reject, getSignal } = makeControllableFetch();
        const wrapped = createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, 1000);

        const promise = wrapped('https://api.example.com/x');
        reject(new Error('network'));
        await expect(promise).rejects.toThrow('network');

        await vi.advanceTimersByTimeAsync(2000);
        expect(getSignal()?.aborted).toBe(false);
        expect(ctx.logger.warn).not.toHaveBeenCalled();
    });

    it("merges the caller's init.signal with the timeout signal (standalone use)", async () => {
        const ctx = makeContext();
        const { baseFetch, getSignal } = makeControllableFetch();
        const wrapped = createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, 5000);

        const controller = new AbortController();
        const promise = wrapped('https://api.example.com/x', { signal: controller.signal });

        // Caller's abort happens long before the timeout deadline; it must reach the underlying fetch.
        const rejection = expect(promise).rejects.toThrow('caller aborted');
        controller.abort(new Error('caller aborted'));
        await rejection;

        const signal = getSignal();
        expect(signal?.aborted).toBe(true);
        // Without the timer firing, the wrapper must not log a timeout.
        expect(ctx.logger.warn).not.toHaveBeenCalled();
    });

    it('merges a Request-borne caller signal with the timeout signal (standalone use)', async () => {
        const ctx = makeContext();
        const { baseFetch, getSignal } = makeControllableFetch();
        const wrapped = createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, 5000);

        const controller = new AbortController();
        const req = new Request('https://api.example.com/x', { signal: controller.signal });
        const promise = wrapped(req);

        const rejection = expect(promise).rejects.toThrow('caller aborted via Request');
        controller.abort(new Error('caller aborted via Request'));
        await rejection;

        expect(getSignal()?.aborted).toBe(true);
        expect(ctx.logger.warn).not.toHaveBeenCalled();
    });

    it('rejects synchronously when the caller signal is already aborted', async () => {
        // Distinct AbortSignal.any code path: when one of the merged signals is *already* aborted at the time
        // of merge, the result is an already-aborted signal, baseFetch rejects synchronously with the caller's
        // reason, the timer never fires, and `finally` clears the freshly-armed timer.
        const ctx = makeContext();
        const { baseFetch } = makeControllableFetch();
        const wrapped = createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, 5000);

        const controller = new AbortController();
        controller.abort(new Error('already gone'));

        await expect(wrapped('https://api.example.com/x', { signal: controller.signal })).rejects.toThrow(
            'already gone'
        );
        // The timer was armed and cleared without ever firing — no timeout log, no spurious abort log.
        expect(ctx.logger.warn).not.toHaveBeenCalled();
    });

    it('emits exactly one warn log per timeout, with method, masked URL, and timeoutMs metadata', async () => {
        const ctx = makeContext();
        const { baseFetch } = makeControllableFetch();
        const wrapped = createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, 1000);

        const promise = wrapped('https://api.example.com/baskets/abc?siteId=site&locale=en-US&token=secret', {
            method: 'POST',
            body: 'a',
        });

        await Promise.all([
            expect(promise).rejects.toMatchObject({ name: 'TimeoutError' }),
            vi.advanceTimersByTimeAsync(1000),
        ]);

        expect(ctx.logger.warn).toHaveBeenCalledTimes(1);
        const [message, metadata] = ctx.logger.warn.mock.calls[0];
        // Pathname + sorted query keys; values for sensitive keys are masked, but `locale` and `siteId` are
        // kept verbatim for diagnostics. Mirrors the dedupe wrapper's `maskUrl()` behavior.
        expect(message).toBe('[ApiClients] fetch timeout');
        expect(metadata).toEqual({
            method: 'POST',
            url: '/baskets/abc?locale=en-US&siteId=site&token=*',
            timeoutMs: 1000,
        });
        // Sanity — sensitive values must not leak.
        expect(message).not.toContain('secret');
        expect(message).not.toContain('api.example.com');
    });

    describe('composition with createDedupedFetch', () => {
        it('one timeout rejects all concurrent callers awaiting the same dedupe key', async () => {
            const ctx = makeContext();
            const { baseFetch } = makeControllableFetch();
            const fetch = createDedupedFetch(
                ctx,
                createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, 1000)
            );

            const a = fetch('https://api.example.com/x');
            const b = fetch('https://api.example.com/x');

            // Both callers collided on the dedupe key — only one underlying fetch was issued.
            expect(baseFetch).toHaveBeenCalledTimes(1);

            await Promise.all([
                expect(a).rejects.toMatchObject({ name: 'TimeoutError' }),
                expect(b).rejects.toMatchObject({ name: 'TimeoutError' }),
                vi.advanceTimersByTimeAsync(1000),
            ]);
            // One real fetch, one timer, one warn log line.
            expect(ctx.logger.warn).toHaveBeenCalledTimes(1);
        });

        it('evicts the dedupe registry on timeout so the next call retries fresh', async () => {
            const ctx = makeContext();
            const { baseFetch, resolve } = makeControllableFetch();
            const fetch = createDedupedFetch(
                ctx,
                createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, 1000)
            );

            // First call times out — the rejected stored promise is evicted from the dedupe registry.
            const a = fetch('https://api.example.com/x');
            await Promise.all([
                expect(a).rejects.toMatchObject({ name: 'TimeoutError' }),
                vi.advanceTimersByTimeAsync(1000),
            ]);
            expect(baseFetch).toHaveBeenCalledTimes(1);

            // After timeout, the dedupe entry is evicted — a subsequent call to the same URL hits the
            // network again instead of being served from the cached (rejected) promise.
            const b = fetch('https://api.example.com/x');
            expect(baseFetch).toHaveBeenCalledTimes(2);

            // Resolve the second underlying fetch in time so the test's deadline doesn't fire.
            resolve(new Response('fresh'));
            await expect((await b).text()).resolves.toBe('fresh');
        });

        it("caller's own AbortSignal still rejects only that caller's await; underlying fetch keeps running for siblings", async () => {
            const ctx = makeContext();
            const { baseFetch, resolve } = makeControllableFetch();
            const fetch = createDedupedFetch(
                ctx,
                createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, 5000)
            );

            const controllerA = new AbortController();
            const a = fetch('https://api.example.com/x', { signal: controllerA.signal });
            const b = fetch('https://api.example.com/x'); // no signal

            // Attach the rejection assertion synchronously, then trigger the abort. This avoids any
            // unhandled-rejection window between abort and the assertion attaching.
            const aRejection = expect(a).rejects.toThrow('A only');
            // Caller A aborts long before the timeout deadline.
            await vi.advanceTimersByTimeAsync(100);
            controllerA.abort(new Error('A only'));
            await aRejection;

            // Underlying fetch was not aborted — it is still alive for B. The timeout is still armed.
            // Resolve before the deadline.
            resolve(new Response('shared'));
            await expect((await b).text()).resolves.toBe('shared');

            // The deadline never fires because the underlying fetch resolved first; clearTimeout cleans up.
            await vi.advanceTimersByTimeAsync(10000);
            expect(ctx.logger.warn).not.toHaveBeenCalled();
        });

        it('timeout-before-caller-abort rejects all callers with TimeoutError', async () => {
            const ctx = makeContext();
            const { baseFetch } = makeControllableFetch();
            const fetch = createDedupedFetch(
                ctx,
                createTimeoutFetch(ctx, baseFetch as unknown as typeof globalThis.fetch, 1000)
            );

            const controllerA = new AbortController();
            const a = fetch('https://api.example.com/x', { signal: controllerA.signal });
            const b = fetch('https://api.example.com/x'); // no signal

            await Promise.all([
                expect(a).rejects.toMatchObject({ name: 'TimeoutError' }),
                expect(b).rejects.toMatchObject({ name: 'TimeoutError' }),
                vi.advanceTimersByTimeAsync(1000),
            ]);
            // Caller A's later abort is a no-op; the timeout already won.
            controllerA.abort(new Error('too late'));
            expect(ctx.logger.warn).toHaveBeenCalledTimes(1);
        });
    });
});

// ===========================================================================
// SCAPI health observer — tests for `createHealthObserverFetch`, the innermost
// wrapper that emits one concrete log line for otherwise-lost failure
// categories: load shedding (`sfdc_load_status` header) and rate limiting
// (HTTP 429). Detection and logging only — it never retries and always passes
// the original response through. All lines share the `SCAPI health` token.
// ===========================================================================

describe('createHealthObserverFetch', () => {
    function makeResponse(headers: Record<string, string>, status = 200): Response {
        return new Response('ok', { status, headers });
    }

    describe('load shedding', () => {
        it('does not log when no sfdc_load_status header is present', async () => {
            const ctx = makeContext();
            const baseFetch = vi.fn(() => Promise.resolve(makeResponse({})));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            const response = await fetch('https://api.example.com/x');

            expect(response.status).toBe(200);
            expect(ctx.logger.warn).not.toHaveBeenCalled();
            expect(ctx.logger.error).not.toHaveBeenCalled();
        });

        it('logs at warn level on sfdc_load_status: WARN (served 2xx)', async () => {
            const ctx = makeContext();
            const baseFetch = vi.fn(() => Promise.resolve(makeResponse({ sfdc_load_status: 'WARN', sfdc_load: '82' })));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await fetch('https://api.example.com/products/abc?siteId=site&locale=en-US&token=secret');

            expect(ctx.logger.warn).toHaveBeenCalledTimes(1);
            expect(ctx.logger.warn).toHaveBeenCalledWith(
                expect.stringContaining('SCAPI health load GET /products/abc?locale=en-US&siteId=site&token=*'),
                { status: 'warn', load: '82' }
            );
            expect(ctx.logger.error).not.toHaveBeenCalled();
        });

        it('logs at warn level on sfdc_load_status: THROTTLE when the response is still served (2xx)', async () => {
            const ctx = makeContext();
            const baseFetch = vi.fn(() =>
                Promise.resolve(makeResponse({ sfdc_load_status: 'THROTTLE', sfdc_load: '93' }))
            );
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await fetch('https://api.example.com/products/abc');

            // The request succeeded despite advertised pressure — a warning, not an error.
            expect(ctx.logger.warn).toHaveBeenCalledTimes(1);
            expect(ctx.logger.warn).toHaveBeenCalledWith(expect.stringContaining('SCAPI health load GET '), {
                status: 'throttle',
                load: '93',
            });
            expect(ctx.logger.error).not.toHaveBeenCalled();
        });

        it('logs at error level when the request is shed with a 503 (sfdc_load drops, status carries THROTTLE)', async () => {
            const ctx = makeContext();
            // SCAPI's worker generates the shed 503 itself: it sets sfdc_load_status: THROTTLE but has no origin
            // sfdc_load value to copy through, so that header is absent.
            const baseFetch = vi.fn(() => Promise.resolve(makeResponse({ sfdc_load_status: 'THROTTLE' }, 503)));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await fetch('https://api.example.com/products/abc');

            expect(ctx.logger.error).toHaveBeenCalledTimes(1);
            expect(ctx.logger.error).toHaveBeenCalledWith(expect.stringContaining('SCAPI health load GET '), {
                status: 'throttle',
                load: null,
            });
            expect(ctx.logger.warn).not.toHaveBeenCalled();
        });

        it('logs with load: null when sfdc_load_status is set but sfdc_load is absent', async () => {
            const ctx = makeContext();
            const baseFetch = vi.fn(() => Promise.resolve(makeResponse({ sfdc_load_status: 'WARN' })));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await fetch('https://api.example.com/x');

            expect(ctx.logger.warn).toHaveBeenCalledWith(expect.stringContaining('SCAPI health load'), {
                status: 'warn',
                load: null,
            });
        });

        it('normalizes the status to lower case in the meta property', async () => {
            const ctx = makeContext();
            const baseFetch = vi.fn(() => Promise.resolve(makeResponse({ sfdc_load_status: 'WARN', sfdc_load: '82' })));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await fetch('https://api.example.com/x');

            expect(ctx.logger.warn).toHaveBeenCalledWith(
                expect.not.stringContaining('WARN'),
                expect.objectContaining({ status: 'warn' })
            );
        });

        it('does not log on sfdc_load alone without sfdc_load_status', async () => {
            const ctx = makeContext();
            const baseFetch = vi.fn(() => Promise.resolve(makeResponse({ sfdc_load: '50' })));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await fetch('https://api.example.com/x');

            expect(ctx.logger.warn).not.toHaveBeenCalled();
            expect(ctx.logger.error).not.toHaveBeenCalled();
        });

        it('reads the request method from a Request input', async () => {
            const ctx = makeContext();
            const baseFetch = vi.fn(() => Promise.resolve(makeResponse({ sfdc_load_status: 'WARN' })));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await fetch(new Request('https://api.example.com/baskets/abc', { method: 'POST' }));

            expect(ctx.logger.warn).toHaveBeenCalledWith(
                expect.stringContaining('SCAPI health load POST /baskets/abc'),
                { status: 'warn', load: null }
            );
        });

        it('masks the URL from a URL object input', async () => {
            const ctx = makeContext();
            const baseFetch = vi.fn(() => Promise.resolve(makeResponse({ sfdc_load_status: 'WARN' })));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await fetch(new URL('https://api.example.com/products/abc?siteId=site&token=secret'));

            expect(ctx.logger.warn).toHaveBeenCalledWith(
                expect.stringContaining('SCAPI health load GET /products/abc?siteId=site&token=*'),
                { status: 'warn', load: null }
            );
        });
    });

    describe('rate limiting (HTTP 429)', () => {
        it('logs at error level on a 429 with a Retry-After header (verbatim)', async () => {
            const ctx = makeContext();
            const baseFetch = vi.fn(() => Promise.resolve(makeResponse({ 'Retry-After': '30' }, 429)));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await fetch('https://api.example.com/products/abc?siteId=site&locale=en-US&token=secret');

            expect(ctx.logger.error).toHaveBeenCalledTimes(1);
            expect(ctx.logger.error).toHaveBeenCalledWith(
                expect.stringContaining('SCAPI health rate GET /products/abc?locale=en-US&siteId=site&token=*'),
                { retryAfter: '30' }
            );
        });

        it('logs at error level on a 429 without a Retry-After header (retryAfter: null)', async () => {
            const ctx = makeContext();
            const baseFetch = vi.fn(() => Promise.resolve(makeResponse({}, 429)));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await fetch('https://api.example.com/x');

            expect(ctx.logger.error).toHaveBeenCalledWith(expect.stringContaining('SCAPI health rate'), {
                retryAfter: null,
            });
        });

        it('reads the request method from a Request input for 429', async () => {
            const ctx = makeContext();
            const baseFetch = vi.fn(() => Promise.resolve(makeResponse({ 'Retry-After': '5' }, 429)));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await fetch(new Request('https://api.example.com/baskets/abc', { method: 'POST' }));

            expect(ctx.logger.error).toHaveBeenCalledWith(
                expect.stringContaining('SCAPI health rate POST /baskets/abc'),
                { retryAfter: '5' }
            );
        });

        it('does not log on non-429 error statuses', async () => {
            const ctx = makeContext();
            const baseFetch = vi.fn(() => Promise.resolve(makeResponse({}, 500)));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await fetch('https://api.example.com/x');

            expect(ctx.logger.warn).not.toHaveBeenCalled();
            expect(ctx.logger.error).not.toHaveBeenCalled();
        });
    });

    describe('passthrough and composition', () => {
        it('passes through the response unchanged', async () => {
            const ctx = makeContext();
            const original = makeResponse({ sfdc_load_status: 'WARN', sfdc_load: '80' });
            const baseFetch = vi.fn(() => Promise.resolve(original));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            const response = await fetch('https://api.example.com/x');

            expect(response).toBe(original);
            expect(await response.text()).toBe('ok');
        });

        it('does not log and rethrows a rejected fetch unchanged', async () => {
            const ctx = makeContext();
            const err = new TypeError('fetch failed');
            const baseFetch = vi.fn(() => Promise.reject(err));
            const fetch = createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch);

            await expect(fetch('https://api.example.com/x')).rejects.toBe(err);
            expect(ctx.logger.warn).not.toHaveBeenCalled();
            expect(ctx.logger.error).not.toHaveBeenCalled();
        });

        it('logs once per real fetch when wrapped beneath createTimeoutFetch', async () => {
            const ctx = makeContext();
            const responses = [
                makeResponse({ sfdc_load_status: 'WARN', sfdc_load: '85' }),
                makeResponse({ sfdc_load_status: 'WARN', sfdc_load: '88' }),
            ];
            let call = 0;
            const baseFetch = vi.fn(() => Promise.resolve(responses[call++]));
            const fetch = createTimeoutFetch(
                ctx,
                createHealthObserverFetch(ctx, baseFetch as unknown as typeof globalThis.fetch),
                5000
            );

            // Each real network call must produce exactly one observer log line, regardless of the timeout layer.
            await fetch('https://api.example.com/x');
            await fetch('https://api.example.com/y');

            expect(baseFetch).toHaveBeenCalledTimes(2);
            expect(ctx.logger.warn).toHaveBeenCalledTimes(2);
        });
    });
});

describe('authoritative SCAPI reads', () => {
    it('bypasses settled and in-flight request-cache entries without populating the shared cache', async () => {
        const ctx = makeContext();
        let sequence = 0;
        const network = vi.fn(() => Promise.resolve(Response.json({ sequence: ++sequence })));
        const cached = createDedupedFetch(ctx, network);
        const fresh = createDedupedFetch(ctx, network, { readCache: 'bypass' });
        const url = 'https://api.example.com/basket';
        const first = cached(url);
        expect(await (await fresh(url)).json()).toEqual({ sequence: 2 });
        expect(await (await first).json()).toEqual({ sequence: 1 });
        expect(await (await fresh(url)).json()).toEqual({ sequence: 3 });
        expect(await (await cached(url)).json()).toEqual({ sequence: 1 });
        expect(network).toHaveBeenCalledTimes(3);
        expect(network).toHaveBeenNthCalledWith(2, url, expect.objectContaining({ cache: 'no-store' }));
    });

    it.each([
        'basket',
        'context',
    ])('rejects a concurrent native %s edit through the real read wrapper', async (changed) => {
        const { readStoreCartAssessment } = await import('@/lib/cart/store-cart/assessment.server');
        const ctx = makeContext();
        let quantity = 1;
        let store = 'B';
        const network = vi.fn((input: RequestInfo | URL) => {
            const url = input instanceof Request ? input.url : String(input);
            return Promise.resolve(
                Response.json(
                    url.endsWith('/basket')
                        ? {
                              basketId: 'active',
                              productItems: [{ itemId: 'line', productId: 'sku', quantity, inventoryId: 'B-stock' }],
                          }
                        : { assignmentQualifiers: { store } }
                )
            );
        });
        const fresh = createDedupedFetch(ctx, network, { readCache: 'bypass' });
        const readSnapshot = async () => ({
            basket: await (await fresh('https://api.example.com/basket')).json(),
            nativeContext: await (await fresh('https://api.example.com/context')).json(),
            identity: 'shopper',
            selection: {
                siteId: 'site',
                storeId: 'B',
                inventoryId: 'B-stock',
                contextRevision: 'rev',
                fulfillmentMode: 'pickup' as const,
            },
        });
        const result = readStoreCartAssessment({
            readSnapshot,
            availability: {
                getAvailability: () => {
                    if (changed === 'basket') quantity = 7;
                    else store = 'C';
                    return Promise.resolve({
                        data: {
                            data: [
                                { id: 'sku', inventories: [{ id: 'B-stock', orderable: true, stockLevel: 3, ats: 3 }] },
                            ],
                        },
                    });
                },
            } as never,
        });
        await expect(result).rejects.toThrow('STORE_CART_STALE');
        expect(network).toHaveBeenCalledTimes(4);
    });

    it('observes changed inventory on a later assessment in the same request', async () => {
        const { readStoreCartAssessment } = await import('@/lib/cart/store-cart/assessment.server');
        let stock = 3;
        const network = vi.fn(() =>
            Promise.resolve(
                Response.json({
                    data: [
                        {
                            id: 'sku',
                            inventories: [{ id: 'B-stock', orderable: stock > 0, stockLevel: stock, ats: stock }],
                        },
                    ],
                })
            )
        );
        const fresh = createDedupedFetch(makeContext(), network, { readCache: 'bypass' });
        const options = {
            readSnapshot: () =>
                Promise.resolve({
                    basket: {
                        basketId: 'active',
                        productItems: [{ itemId: 'line', productId: 'sku', quantity: 1, inventoryId: 'B-stock' }],
                    },
                    nativeContext: {},
                    identity: 'shopper',
                    selection: {
                        siteId: 'site',
                        storeId: 'B',
                        inventoryId: 'B-stock',
                        contextRevision: 'rev',
                        fulfillmentMode: 'pickup' as const,
                    },
                }),
            availability: {
                getAvailability: async () => ({
                    data: await (await fresh('https://api.example.com/availability')).json(),
                }),
            } as never,
        };
        const first = await readStoreCartAssessment(options);
        stock = 0;
        const second = await readStoreCartAssessment(options);
        expect(first.inventoryReady).toBe(true);
        expect(second.inventoryReady).toBe(false);
        expect(second.assessmentId).not.toBe(first.assessmentId);
        expect(network).toHaveBeenCalledTimes(2);
    });
});
