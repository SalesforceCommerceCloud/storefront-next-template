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
import { isCloudflareRemote, registerCloudflareContextGetter } from '../scapi-client/cloudflare-wire';
import { fetchScapiRaw, type ScapiConfig } from './scapi-fetch';

const mockedFetchScapiRaw = vi.mocked(fetchScapiRaw);

function buildEnv(overrides: Partial<LocalCloudflarePlatformEnv> = {}): LocalCloudflarePlatformEnv {
    return {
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
        ...overrides,
    };
}

beforeEach(() => {
    vi.clearAllMocks();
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
    it('delegates to fetchScapiRaw with the configured ScapiConfig, forwarding the caller Authorization header', async () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        const response = await ctx.fetchScapi('/foo', {
            method: 'POST',
            body: '{"a":1}',
            headers: { 'x-test': '1', authorization: 'Bearer shopper-token' },
        });
        expect(response).toBeInstanceOf(Response);

        expect(mockedFetchScapiRaw).toHaveBeenCalledTimes(1);
        const [scapiArg, pathArg, optsArg] = mockedFetchScapiRaw.mock.calls[0];
        expect(scapiArg).toEqual(baseScapi);
        expect(pathArg).toBe('/foo');
        expect(optsArg).toEqual({
            method: 'POST',
            body: '{"a":1}',
            headers: { 'x-test': '1', authorization: 'Bearer shopper-token' },
        });
    });

    it('defaults method to GET when not provided', async () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        await ctx.fetchScapi('/foo');
        const [, , optsArg] = mockedFetchScapiRaw.mock.calls[0];
        expect(optsArg?.method).toBe('GET');
    });
});

describe('LocalCloudflarePlatformContext auth surface', () => {
    it('exposes no SLAS methods: auth runs in the SDK, not behind the platform context', () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit()) as unknown as Record<string, unknown>;
        for (const method of [
            'loginGuestUser',
            'refreshToken',
            'loginRegisteredUser',
            'getSocialAuthorizationUrl',
            'exchangeSocialCode',
            'authorizePasswordless',
            'exchangePasswordlessToken',
            'requestPasswordReset',
            'resetPassword',
            'logout',
        ]) {
            expect(ctx[method]).toBeUndefined();
        }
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
