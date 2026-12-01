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

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the SDK auth client factory so we don't need to construct a real
// SLAS pipeline. Each auth method on `LocalCloudflarePlatformContext` should delegate to
// the corresponding mocked function on this object.
const mockAuth = {
    loginAsGuest: vi.fn(),
    loginWithCredentials: vi.fn(),
    refreshToken: vi.fn(),
    logout: vi.fn(),
    social: {
        getAuthorizationUrl: vi.fn(),
        exchangeCode: vi.fn(),
    },
    passwordless: {
        authorize: vi.fn(),
        exchangeToken: vi.fn(),
    },
    password: {
        requestReset: vi.fn(),
        reset: vi.fn(),
    },
};

vi.mock('../scapi-client/createClients', () => ({
    createCommerceApiClients: vi.fn(() => ({ auth: mockAuth })),
}));

vi.mock('./scapi-fetch', async () => {
    const actual = await vi.importActual<typeof import('./scapi-fetch')>('./scapi-fetch');
    return {
        ...actual,
        fetchScapiRaw: vi.fn(() => Promise.resolve(new Response('mock-scapi', { status: 200 }))),
    };
});

// Imported AFTER mocks so the SUT picks up the mocked module graph.
import {
    LocalCloudflarePlatformContext,
    type LocalCloudflarePlatformEnv,
    type LocalCloudflarePlatformContextInit,
} from './local';
import { createCommerceApiClients } from '../scapi-client/createClients';
import { isCloudflareRemote, registerCloudflareContextGetter } from '../scapi-client/cloudflare-wire';
import { fetchScapiRaw, type ScapiConfig } from './scapi-fetch';

const mockedCreateClients = vi.mocked(createCommerceApiClients);
const mockedFetchScapiRaw = vi.mocked(fetchScapiRaw);

function buildEnv(overrides: Partial<LocalCloudflarePlatformEnv> = {}): LocalCloudflarePlatformEnv {
    return {
        LOCAL_SCAPI_CACHE: {} as LocalCloudflarePlatformEnv['LOCAL_SCAPI_CACHE'],
        COMMERCE_API_ORG_ID: 'f_ecom_zzzz_s01',
        COMMERCE_API_SHORT_CODE: 'abcd1234',
        COMMERCE_API_CLIENT_ID: 'client-abc',
        ...overrides,
    } as LocalCloudflarePlatformEnv;
}

const dummyExecutionCtx = {} as ExecutionContext;

const baseScapi: ScapiConfig = {
    orgId: 'f_ecom_zzzz_s01',
    shortCode: 'abcd1234',
    baseUrl: 'https://abcd1234.api.commercecloud.salesforce.com',
    slasClientId: 'client-abc',
};

function buildInit(overrides: Partial<LocalCloudflarePlatformContextInit> = {}): LocalCloudflarePlatformContextInit {
    return {
        env: buildEnv(),
        ctx: dummyExecutionCtx,
        scapi: baseScapi,
        siteId: 'RefArch',
        locale: 'en-US',
        currency: 'USD',
        correlationId: 'cid-fixed',
        appConfig: null,
        accessToken: null,
        ...overrides,
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    mockedCreateClients.mockImplementation(
        () => ({ auth: mockAuth }) as unknown as ReturnType<typeof createCommerceApiClients>
    );
    mockedFetchScapiRaw.mockResolvedValue(new Response('mock-scapi', { status: 200 }));
});

describe('LocalCloudflarePlatformContext.fromFetch', () => {
    it('populates init from request URL and env', async () => {
        const request = new Request('https://example.com/en-US/products', {
            headers: { 'correlation-id': 'cid-from-header' },
        });
        const ctx = await LocalCloudflarePlatformContext.fromFetch({
            request,
            env: buildEnv(),
            ctx: dummyExecutionCtx,
        });

        expect(ctx.getSiteId()).toBe('RefArch');
        expect(ctx.getLocale()).toBe('en-US');
        expect(ctx.getCurrency()).toBe('USD');
        expect(ctx.getCorrelationId()).toBe('cid-from-header');
        expect(ctx.getOrgId()).toBe('f_ecom_zzzz_s01');
        expect(ctx.getScapiShortCode()).toBe('abcd1234');
        expect(ctx.getScapiDomain()).toBe('abcd1234.api.commercecloud.salesforce.com');
        expect(ctx.getAppConfig()).toBeNull();
    });

    it('uses caller-provided siteId/locale/currency overrides', async () => {
        const request = new Request('https://example.com/');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({
            request,
            env: buildEnv(),
            ctx: dummyExecutionCtx,
            siteId: 'CustomSite',
            locale: 'fr-FR',
            currency: 'EUR',
            appConfig: { commerce: {} },
        });

        expect(ctx.getSiteId()).toBe('CustomSite');
        expect(ctx.getLocale()).toBe('fr-FR');
        expect(ctx.getCurrency()).toBe('EUR');
        expect(ctx.getAppConfig()).toEqual({ commerce: {} });
    });

    it('falls back to PUBLIC_SITE_ID env when siteId is not provided', async () => {
        const request = new Request('https://example.com/');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({
            request,
            env: buildEnv({ PUBLIC_SITE_ID: 'EnvSite' }),
            ctx: dummyExecutionCtx,
        });
        expect(ctx.getSiteId()).toBe('EnvSite');
    });

    it('defaults siteId to "RefArch" when neither siteId arg nor PUBLIC_SITE_ID is set', async () => {
        const request = new Request('https://example.com/');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({
            request,
            env: buildEnv(),
            ctx: dummyExecutionCtx,
        });
        expect(ctx.getSiteId()).toBe('RefArch');
    });

    it('detects locale from URL path (xx-XX form)', async () => {
        const request = new Request('https://example.com/de-DE/cart');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({
            request,
            env: buildEnv(),
            ctx: dummyExecutionCtx,
        });
        expect(ctx.getLocale()).toBe('de-DE');
    });

    it('detects locale from URL path (xx_XX form normalized to xx-XX)', async () => {
        const request = new Request('https://example.com/fr_CA/home');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({
            request,
            env: buildEnv(),
            ctx: dummyExecutionCtx,
        });
        expect(ctx.getLocale()).toBe('fr-CA');
    });

    it('falls back to en-US when no locale segment is detected', async () => {
        const request = new Request('https://example.com/products');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({
            request,
            env: buildEnv(),
            ctx: dummyExecutionCtx,
        });
        expect(ctx.getLocale()).toBe('en-US');
    });

    it('generates a correlationId via crypto.randomUUID when no header is present', async () => {
        const request = new Request('https://example.com/');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({
            request,
            env: buildEnv(),
            ctx: dummyExecutionCtx,
        });
        expect(typeof ctx.getCorrelationId()).toBe('string');
        expect(ctx.getCorrelationId().length).toBeGreaterThan(0);
    });

    it('throws when COMMERCE_API_ORG_ID is missing (helpful message)', async () => {
        const env = buildEnv();
        delete env.COMMERCE_API_ORG_ID;
        const request = new Request('https://example.com/');
        await expect(
            LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx })
        ).rejects.toThrow(/COMMERCE_API_ORG_ID/);
    });

    it('throws when COMMERCE_API_SHORT_CODE is missing', async () => {
        const env = buildEnv();
        delete env.COMMERCE_API_SHORT_CODE;
        const request = new Request('https://example.com/');
        await expect(
            LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx })
        ).rejects.toThrow(/COMMERCE_API_SHORT_CODE/);
    });

    it('derives the default base URL from COMMERCE_API_SHORT_CODE when SCAPI_PROXY_HOST is unset', async () => {
        const env = buildEnv();
        delete env.SCAPI_PROXY_HOST;
        const request = new Request('https://example.com/');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx });
        expect(ctx.getScapiDomain()).toBe('abcd1234.api.commercecloud.salesforce.com');
        expect(ctx.getScapiShortCode()).toBe('abcd1234');
    });

    it('accepts a valid SCAPI_PROXY_HOST and uses it verbatim as the base URL', async () => {
        const env = buildEnv({ SCAPI_PROXY_HOST: 'https://scapi.example.com' });
        const request = new Request('https://example.com/');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx });
        expect(ctx.getScapiDomain()).toBe('scapi.example.com');
        // COMMERCE_API_SHORT_CODE is still set in `buildEnv()`'s defaults here — carried
        // through for display even though it plays no part in building `baseUrl`.
        expect(ctx.getScapiShortCode()).toBe('abcd1234');
    });

    it('does not require COMMERCE_API_SHORT_CODE when SCAPI_PROXY_HOST is set', async () => {
        const env = buildEnv({ SCAPI_PROXY_HOST: 'https://scapi.example.com' });
        delete env.COMMERCE_API_SHORT_CODE;
        const request = new Request('https://example.com/');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx });
        expect(ctx.getScapiShortCode()).toBeUndefined();
        expect(ctx.getScapiDomain()).toBe('scapi.example.com');
    });

    it('rejects a malformed SCAPI_PROXY_HOST (not a URL)', async () => {
        const env = buildEnv({ SCAPI_PROXY_HOST: 'not a url' });
        const request = new Request('https://example.com/');
        await expect(
            LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx })
        ).rejects.toThrow(/SCAPI_PROXY_HOST/);
    });

    it('rejects SCAPI_PROXY_HOST with a path', async () => {
        const env = buildEnv({ SCAPI_PROXY_HOST: 'https://api.example.com/path' });
        const request = new Request('https://example.com/');
        await expect(
            LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx })
        ).rejects.toThrow(/SCAPI_PROXY_HOST/);
    });

    it('rejects SCAPI_PROXY_HOST with a trailing slash', async () => {
        const env = buildEnv({ SCAPI_PROXY_HOST: 'https://api.example.com/' });
        const request = new Request('https://example.com/');
        await expect(
            LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx })
        ).rejects.toThrow(/SCAPI_PROXY_HOST/);
    });

    it('rejects SCAPI_PROXY_HOST with a query string', async () => {
        const env = buildEnv({ SCAPI_PROXY_HOST: 'https://api.example.com?x=1' });
        const request = new Request('https://example.com/');
        await expect(
            LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx })
        ).rejects.toThrow(/SCAPI_PROXY_HOST/);
    });

    it('rejects a non-https SCAPI_PROXY_HOST', async () => {
        const env = buildEnv({ SCAPI_PROXY_HOST: 'http://api.example.com' });
        const request = new Request('https://example.com/');
        await expect(
            LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx })
        ).rejects.toThrow(/SCAPI_PROXY_HOST/);
    });

    it('accepts a SCAPI_PROXY_HOST with a port', async () => {
        const env = buildEnv({ SCAPI_PROXY_HOST: 'https://api.example.com:8443' });
        const request = new Request('https://example.com/');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx });
        expect(ctx.getScapiDomain()).toBe('api.example.com:8443');
    });

    it('throws a rename-guard error when the old SCAPI_DOMAIN var is still set', async () => {
        const env = buildEnv({ SCAPI_DOMAIN: 'api.commercecloud.salesforce.com' });
        const request = new Request('https://example.com/');
        await expect(
            LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx })
        ).rejects.toThrow(/SCAPI_DOMAIN.*SCAPI_PROXY_HOST/s);
    });
});

describe('LocalCloudflarePlatformContext sync getters', () => {
    it('returns the values supplied at construction', () => {
        const ctx = new LocalCloudflarePlatformContext(
            buildInit({
                siteId: 'SiteX',
                locale: 'es-ES',
                currency: 'EUR',
                correlationId: 'cid-1',
                appConfig: { foo: 'bar' },
                accessToken: 'tok-seed',
            })
        );
        expect(ctx.getSiteId()).toBe('SiteX');
        expect(ctx.getLocale()).toBe('es-ES');
        expect(ctx.getCurrency()).toBe('EUR');
        expect(ctx.getCorrelationId()).toBe('cid-1');
        expect(ctx.getAppConfig()).toEqual({ foo: 'bar' });
        expect(ctx.getOrgId()).toBe('f_ecom_zzzz_s01');
        expect(ctx.getScapiDomain()).toBe('abcd1234.api.commercecloud.salesforce.com');
        expect(ctx.getScapiShortCode()).toBe('abcd1234');
    });

    it('getClients throws (intentionally unsupported in local dev)', () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        expect(() => ctx.getClients()).toThrow(/getClients/);
    });
});

describe('LocalCloudflarePlatformContext.fetchScapi', () => {
    it('delegates to fetchScapiRaw with the configured ScapiConfig and seeded access token', async () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit({ accessToken: 'tok-xyz' }));
        const response = await ctx.fetchScapi('/foo', {
            method: 'POST',
            body: '{"a":1}',
            headers: { 'x-test': '1' },
        });
        expect(response).toBeInstanceOf(Response);

        expect(mockedFetchScapiRaw).toHaveBeenCalledTimes(1);
        const [scapiArg, pathArg, optsArg] = mockedFetchScapiRaw.mock.calls[0];
        expect(scapiArg).toEqual(baseScapi);
        expect(pathArg).toBe('/foo');
        expect(optsArg).toEqual({
            method: 'POST',
            body: '{"a":1}',
            headers: { 'x-test': '1' },
            accessToken: 'tok-xyz',
        });
    });

    it('defaults method to GET when not provided', async () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        await ctx.fetchScapi('/foo');
        const [, , optsArg] = mockedFetchScapiRaw.mock.calls[0];
        expect(optsArg?.method).toBe('GET');
    });

    it('ignores the tier hint (parity with EdgeRpcTarget)', async () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        await ctx.fetchScapi('/foo', { tier: 'session' });
        // The call still goes through; tier is intentionally dropped.
        expect(mockedFetchScapiRaw).toHaveBeenCalledTimes(1);
    });
});

describe('LocalCloudflarePlatformContext.fetchScapi — cache engagement', () => {
    /**
     * Build a mock LOCAL_SCAPI_CACHE stateful store namespace whose stub
     * implements `getScapiResponse` / `cacheScapiResponse`. The
     * actual SQLite-backed `ScapiCache` lives in `cache.ts`; we don't
     * need its real behavior — just a recorder that satisfies the
     * surface `LocalCloudflarePlatformContext` calls.
     */
    function buildCacheStub(initialEntry?: { body: string; stale: boolean; ageMs: number } | null): {
        getScapiResponse: ReturnType<typeof vi.fn>;
        cacheScapiResponse: ReturnType<typeof vi.fn>;
        idFromName: ReturnType<typeof vi.fn>;
        get: ReturnType<typeof vi.fn>;
    } {
        const stub = {
            getScapiResponse: vi.fn(async () => initialEntry ?? null),
            cacheScapiResponse: vi.fn(async () => undefined),
        };
        const ns = {
            getScapiResponse: stub.getScapiResponse,
            cacheScapiResponse: stub.cacheScapiResponse,
            idFromName: vi.fn(() => 'id-stub'),
            get: vi.fn(() => stub),
        };
        return ns as unknown as {
            getScapiResponse: ReturnType<typeof vi.fn>;
            cacheScapiResponse: ReturnType<typeof vi.fn>;
            idFromName: ReturnType<typeof vi.fn>;
            get: ReturnType<typeof vi.fn>;
        };
    }

    function withCachedCtx(opts?: {
        env?: Partial<LocalCloudflarePlatformEnv>;
        cachedEntry?: { body: string; stale: boolean; ageMs: number } | null;
    }): {
        ctx: LocalCloudflarePlatformContext;
        waitUntil: ReturnType<typeof vi.fn>;
        cacheNs: ReturnType<typeof buildCacheStub>;
    } {
        const cacheNs = buildCacheStub(opts?.cachedEntry);
        const env = buildEnv({
            SFNEXT_CLOUDFLARE_LOCAL_CACHE: 'true',
            LOCAL_SCAPI_CACHE: cacheNs as unknown as LocalCloudflarePlatformEnv['LOCAL_SCAPI_CACHE'],
            ...opts?.env,
        });
        const waitUntil = vi.fn();
        const ctx = new LocalCloudflarePlatformContext(
            buildInit({
                env,
                ctx: { waitUntil } as unknown as ExecutionContext,
            })
        );
        return { ctx, waitUntil, cacheNs };
    }

    it('serves a HIT from cache without calling SCAPI', async () => {
        const { ctx, cacheNs } = withCachedCtx({
            cachedEntry: { body: '{"hit":true}', stale: false, ageMs: 1234 },
        });
        const resp = await ctx.fetchScapi('/foo');
        expect(await resp.text()).toBe('{"hit":true}');
        expect(resp.headers.get('x-sfnext-local-cache-status')).toBe('hit');
        expect(mockedFetchScapiRaw).not.toHaveBeenCalled();
        expect(cacheNs.getScapiResponse).toHaveBeenCalled();
    });

    it('serves a STALE entry and triggers background revalidation via waitUntil', async () => {
        const { ctx, waitUntil } = withCachedCtx({
            cachedEntry: { body: '{"stale":true}', stale: true, ageMs: 99_000 },
        });
        const resp = await ctx.fetchScapi('/foo');
        expect(resp.headers.get('x-sfnext-local-cache-status')).toBe('stale');
        // Background revalidation queued.
        expect(waitUntil).toHaveBeenCalled();
    });

    it('on MISS, fetches from origin and queues a write-through', async () => {
        const { ctx, waitUntil, cacheNs } = withCachedCtx({ cachedEntry: null });
        const resp = await ctx.fetchScapi('/foo');
        expect(resp.headers.get('x-sfnext-local-cache-status')).toBe('miss');
        expect(mockedFetchScapiRaw).toHaveBeenCalledTimes(1);
        expect(waitUntil).toHaveBeenCalled();
        // The waitUntil callback eventually calls cacheScapiResponse.
        const queued = waitUntil.mock.calls[0]?.[0] as Promise<void> | undefined;
        await queued;
        expect(cacheNs.cacheScapiResponse).toHaveBeenCalled();
    });

    it('tier=realtime bypasses the cache', async () => {
        const { ctx, waitUntil, cacheNs } = withCachedCtx({
            cachedEntry: { body: '{"hit":true}', stale: false, ageMs: 0 },
        });
        const resp = await ctx.fetchScapi('/foo', { tier: 'realtime' });
        expect(resp.headers.get('x-sfnext-local-cache-status')).toBe('bypass');
        expect(mockedFetchScapiRaw).toHaveBeenCalledTimes(1);
        expect(cacheNs.getScapiResponse).not.toHaveBeenCalled();
        expect(waitUntil).not.toHaveBeenCalled();
    });

    it('tier=session bypasses the cache (per-shopper, never shared)', async () => {
        const { ctx, cacheNs } = withCachedCtx({});
        await ctx.fetchScapi('/foo', { tier: 'session' });
        expect(cacheNs.getScapiResponse).not.toHaveBeenCalled();
    });

    it('per-call freshMs / staleMs override the policy default on write', async () => {
        const { ctx, waitUntil, cacheNs } = withCachedCtx({ cachedEntry: null });
        await ctx.fetchScapi('/foo', { freshMs: 60_000, staleMs: 600_000 });
        // Wait for the queued write-through to run.
        const queued = waitUntil.mock.calls[0]?.[0] as Promise<void>;
        await queued;
        const args = cacheNs.cacheScapiResponse.mock.calls[0];
        expect(args?.[2]).toBe(60_000);
        expect(args?.[3]).toBe(600_000);
    });

    it('reports `disabled` when SFNEXT_CLOUDFLARE_LOCAL_CACHE is unset', async () => {
        const { ctx } = withCachedCtx({
            env: { SFNEXT_CLOUDFLARE_LOCAL_CACHE: undefined },
        });
        const resp = await ctx.fetchScapi('/foo');
        expect(resp.headers.get('x-sfnext-local-cache-status')).toBe('disabled');
    });
});

describe('LocalCloudflarePlatformContext SLAS auth methods', () => {
    it('loginGuestUser delegates to clients.auth.loginAsGuest with usid override, and forwards the per-call siteId to the SDK client', async () => {
        const expected = { access_token: 'guest-tok' };
        mockAuth.loginAsGuest.mockResolvedValueOnce(expected);

        const ctx = new LocalCloudflarePlatformContext(buildInit({ siteId: 'RefArch' }));
        const result = await ctx.loginGuestUser({ siteId: 'SiteA', usid: 'usid-1' });

        expect(mockAuth.loginAsGuest).toHaveBeenCalledWith({ usid: 'usid-1' });
        expect(mockedCreateClients).toHaveBeenCalledWith(expect.objectContaining({ siteId: 'SiteA' }));
        expect(result).toBe(expected);
    });

    it('loginGuestUser delegates without usid when not supplied', async () => {
        mockAuth.loginAsGuest.mockResolvedValueOnce({ access_token: 't' });
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        await ctx.loginGuestUser({ siteId: 'RefArch' });
        expect(mockAuth.loginAsGuest).toHaveBeenCalledWith({});
    });

    it('loginGuestUser returns null and logs an error when SDK build fails (missing clientId)', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const env = buildEnv();
        delete env.COMMERCE_API_CLIENT_ID;
        // Init has no slasClientId & appConfig has no clientId -> buildSdkAuthClient returns null.
        const ctx = new LocalCloudflarePlatformContext(
            buildInit({
                env,
                scapi: { ...baseScapi, slasClientId: undefined },
                appConfig: null,
            })
        );

        const result = await ctx.loginGuestUser({ siteId: 'RefArch' });
        expect(result).toBeNull();
        expect(errorSpy).toHaveBeenCalled();
        errorSpy.mockRestore();
    });

    it('loginGuestUser returns null and logs when the SDK call throws', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        mockAuth.loginAsGuest.mockRejectedValueOnce(new Error('SLAS down'));
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        const result = await ctx.loginGuestUser({ siteId: 'RefArch' });
        expect(result).toBeNull();
        expect(errorSpy).toHaveBeenCalled();
        errorSpy.mockRestore();
    });

    it('refreshToken delegates to clients.auth.refreshToken, and forwards the per-call siteId to the SDK client', async () => {
        const expected = { access_token: 'refreshed' };
        mockAuth.refreshToken.mockResolvedValueOnce(expected);
        const ctx = new LocalCloudflarePlatformContext(buildInit({ siteId: 'RefArch' }));
        const result = await ctx.refreshToken('rtok', { siteId: 'SiteB', dnt: true });
        expect(mockAuth.refreshToken).toHaveBeenCalledWith({ refreshToken: 'rtok', dnt: true });
        expect(mockedCreateClients).toHaveBeenCalledWith(expect.objectContaining({ siteId: 'SiteB' }));
        expect(result).toBe(expected);
    });

    it('refreshToken throws when the SDK auth client cannot be built', async () => {
        const env = buildEnv();
        delete env.COMMERCE_API_CLIENT_ID;
        const ctx = new LocalCloudflarePlatformContext(
            buildInit({ env, scapi: { ...baseScapi, slasClientId: undefined }, appConfig: null })
        );
        await expect(ctx.refreshToken('rtok', { siteId: 'RefArch' })).rejects.toThrow(/missing clientId/);
    });

    it('loginRegisteredUser delegates to clients.auth.loginWithCredentials, and forwards the per-call siteId to the SDK client', async () => {
        const expected = { access_token: 'reg-tok' };
        mockAuth.loginWithCredentials.mockResolvedValueOnce(expected);
        const ctx = new LocalCloudflarePlatformContext(buildInit({ siteId: 'RefArch' }));
        const result = await ctx.loginRegisteredUser({
            username: 'u',
            password: 'p',
            redirectUri: '/cb',
            siteId: 'SiteC',
            usid: 'usid-2',
            dnt: false,
        });
        expect(mockAuth.loginWithCredentials).toHaveBeenCalledWith({
            username: 'u',
            password: 'p',
            usid: 'usid-2',
            dnt: false,
        });
        expect(mockedCreateClients).toHaveBeenCalledWith(expect.objectContaining({ siteId: 'SiteC' }));
        expect(result).toBe(expected);
    });

    it('getSocialAuthorizationUrl delegates to clients.auth.social.getAuthorizationUrl, and forwards the per-call siteId to the SDK client', async () => {
        const expected = { url: 'https://idp', codeVerifier: 'v' };
        mockAuth.social.getAuthorizationUrl.mockResolvedValueOnce(expected);
        const ctx = new LocalCloudflarePlatformContext(buildInit({ siteId: 'RefArch' }));
        const result = await ctx.getSocialAuthorizationUrl({
            hint: 'google',
            redirectUri: '/cb',
            siteId: 'SiteD',
            usid: 'usid-3',
        });
        expect(mockAuth.social.getAuthorizationUrl).toHaveBeenCalledWith({
            hint: 'google',
            redirectUri: '/cb',
            usid: 'usid-3',
        });
        expect(mockedCreateClients).toHaveBeenCalledWith(expect.objectContaining({ siteId: 'SiteD' }));
        expect(result).toBe(expected);
    });

    it('exchangeSocialCode delegates to clients.auth.social.exchangeCode, and forwards the per-call siteId to the SDK client', async () => {
        const expected = { access_token: 'soc-tok' };
        mockAuth.social.exchangeCode.mockResolvedValueOnce(expected);
        const ctx = new LocalCloudflarePlatformContext(buildInit({ siteId: 'RefArch' }));
        const result = await ctx.exchangeSocialCode({
            code: 'c',
            codeVerifier: 'v',
            redirectUri: '/cb',
            siteId: 'SiteE',
        });
        expect(mockAuth.social.exchangeCode).toHaveBeenCalledWith({
            code: 'c',
            codeVerifier: 'v',
            redirectUri: '/cb',
        });
        expect(mockedCreateClients).toHaveBeenCalledWith(expect.objectContaining({ siteId: 'SiteE' }));
        expect(result).toBe(expected);
    });

    it('authorizePasswordless delegates to clients.auth.passwordless.authorize, and forwards the per-call siteId to the SDK client', async () => {
        mockAuth.passwordless.authorize.mockResolvedValueOnce({ ok: true });
        const ctx = new LocalCloudflarePlatformContext(buildInit({ siteId: 'RefArch' }));
        const params = { userId: 'u', mode: 'email' as const, siteId: 'SiteF' };
        await ctx.authorizePasswordless(params);
        expect(mockAuth.passwordless.authorize).toHaveBeenCalledWith(params);
        expect(mockedCreateClients).toHaveBeenCalledWith(expect.objectContaining({ siteId: 'SiteF' }));
    });

    it('exchangePasswordlessToken delegates to clients.auth.passwordless.exchangeToken (no siteId — SLAS call has no channel_id)', async () => {
        mockAuth.passwordless.exchangeToken.mockResolvedValueOnce({ access_token: 'pw-tok' });
        const ctx = new LocalCloudflarePlatformContext(buildInit({ siteId: 'RefArch' }));
        const params = { pwdlessLoginToken: 'tok', loginId: 'u@x' };
        await ctx.exchangePasswordlessToken(params);
        expect(mockAuth.passwordless.exchangeToken).toHaveBeenCalledWith(params);
        expect(mockedCreateClients).toHaveBeenCalledWith(expect.objectContaining({ siteId: 'RefArch' }));
    });

    it('requestPasswordReset delegates to clients.auth.password.requestReset, and forwards the per-call siteId to the SDK client', async () => {
        mockAuth.password.requestReset.mockResolvedValueOnce({ ok: true });
        const ctx = new LocalCloudflarePlatformContext(buildInit({ siteId: 'RefArch' }));
        const params = { userId: 'u', mode: 'email' as const, siteId: 'SiteG' };
        await ctx.requestPasswordReset(params);
        expect(mockAuth.password.requestReset).toHaveBeenCalledWith(params);
        expect(mockedCreateClients).toHaveBeenCalledWith(expect.objectContaining({ siteId: 'SiteG' }));
    });

    it('resetPassword delegates to clients.auth.password.reset, and forwards the per-call siteId to the SDK client', async () => {
        mockAuth.password.reset.mockResolvedValueOnce({ ok: true });
        const ctx = new LocalCloudflarePlatformContext(buildInit({ siteId: 'RefArch' }));
        const params = { userId: 'u', token: 't', newPassword: 'np', siteId: 'SiteH' };
        await ctx.resetPassword(params);
        expect(mockAuth.password.reset).toHaveBeenCalledWith(params);
        expect(mockedCreateClients).toHaveBeenCalledWith(expect.objectContaining({ siteId: 'SiteH' }));
    });

    it('logout delegates to clients.auth.logout, and forwards the per-call siteId to the SDK client', async () => {
        mockAuth.logout.mockResolvedValueOnce({ ok: true });
        const ctx = new LocalCloudflarePlatformContext(buildInit({ siteId: 'RefArch' }));
        const params = { accessToken: 'a', refreshToken: 'r', siteId: 'SiteI' };
        await ctx.logout(params);
        expect(mockAuth.logout).toHaveBeenCalledWith(params);
        expect(mockedCreateClients).toHaveBeenCalledWith(expect.objectContaining({ siteId: 'SiteI' }));
    });

    it('reads SLAS secret from process.env when privateKeyEnabled is true', async () => {
        const previousSecret = process.env.COMMERCE_API_SLAS_SECRET;
        process.env.COMMERCE_API_SLAS_SECRET = 'super-secret';
        mockAuth.loginAsGuest.mockResolvedValueOnce({ access_token: 't' });

        const ctx = new LocalCloudflarePlatformContext(
            buildInit({
                appConfig: {
                    commerce: {
                        api: {
                            clientId: 'priv-client',
                            privateKeyEnabled: true,
                            callback: '/auth/callback',
                        },
                    },
                },
            })
        );
        await ctx.loginGuestUser({ siteId: 'RefArch' });

        expect(mockedCreateClients).toHaveBeenCalledWith(
            expect.objectContaining({
                clientId: 'priv-client',
                clientSecret: 'super-secret',
                redirectUri: '/auth/callback',
            })
        );

        if (previousSecret === undefined) delete process.env.COMMERCE_API_SLAS_SECRET;
        else process.env.COMMERCE_API_SLAS_SECRET = previousSecret;
    });

    it('omits clientSecret when privateKeyEnabled is not true', async () => {
        mockAuth.loginAsGuest.mockResolvedValueOnce({ access_token: 't' });
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        await ctx.loginGuestUser({ siteId: 'RefArch' });
        expect(mockedCreateClients).toHaveBeenCalledWith(expect.objectContaining({ clientSecret: undefined }));
    });
});

describe('LocalCloudflarePlatformContext local marker', () => {
    it('marks a constructed instance as local so it is not Cloudflare-remote', () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        registerCloudflareContextGetter(() => ctx);
        try {
            expect(isCloudflareRemote()).toBe(false);
        } finally {
            registerCloudflareContextGetter(() => undefined);
        }
    });
});
