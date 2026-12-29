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
        scapi: baseScapi,
        ...overrides,
    };
}

/** The `ScapiConfig` a context hands to `fetchScapiRaw` — how `fromFetch`'s env resolution is observed. */
async function scapiConfigOf(ctx: LocalCloudflarePlatformContext): Promise<ScapiConfig> {
    await ctx.scapi.fetch('/probe');
    return mockedFetchScapiRaw.mock.calls.at(-1)![0];
}

beforeEach(() => {
    vi.clearAllMocks();
    mockedFetchScapiRaw.mockResolvedValue(new Response('mock-scapi', { status: 200 }));
});

describe('LocalCloudflarePlatformContext.fromFetch', () => {
    it('resolves the SCAPI config from env', async () => {
        const request = new Request('https://example.com/en-US/products');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({
            request,
            env: buildEnv(),
            ctx: dummyExecutionCtx,
        });

        expect(await scapiConfigOf(ctx)).toEqual(baseScapi);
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
        const scapi = await scapiConfigOf(ctx);
        expect(scapi.baseUrl).toBe('https://abcd1234.api.commercecloud.salesforce.com');
        expect(scapi.shortCode).toBe('abcd1234');
    });

    it('accepts a valid SCAPI_PROXY_HOST and uses it verbatim as the base URL', async () => {
        const env = buildEnv({ SCAPI_PROXY_HOST: 'https://scapi.example.com' });
        const request = new Request('https://example.com/');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx });
        const scapi = await scapiConfigOf(ctx);
        expect(scapi.baseUrl).toBe('https://scapi.example.com');
        // COMMERCE_API_SHORT_CODE is still set in `buildEnv()`'s defaults here — carried
        // through for display even though it plays no part in building `baseUrl`.
        expect(scapi.shortCode).toBe('abcd1234');
    });

    it('does not require COMMERCE_API_SHORT_CODE when SCAPI_PROXY_HOST is set', async () => {
        const env = buildEnv({ SCAPI_PROXY_HOST: 'https://scapi.example.com' });
        delete env.COMMERCE_API_SHORT_CODE;
        const request = new Request('https://example.com/');
        const ctx = await LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx });
        const scapi = await scapiConfigOf(ctx);
        expect(scapi.shortCode).toBeUndefined();
        expect(scapi.baseUrl).toBe('https://scapi.example.com');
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
        expect((await scapiConfigOf(ctx)).baseUrl).toBe('https://api.example.com:8443');
    });

    it('throws a rename-guard error when the old SCAPI_DOMAIN var is still set', async () => {
        const env = buildEnv({ SCAPI_DOMAIN: 'api.commercecloud.salesforce.com' });
        const request = new Request('https://example.com/');
        await expect(
            LocalCloudflarePlatformContext.fromFetch({ request, env, ctx: dummyExecutionCtx })
        ).rejects.toThrow(/SCAPI_DOMAIN.*SCAPI_PROXY_HOST/s);
    });
});

describe('LocalCloudflarePlatformContext.scapi.fetch', () => {
    it('delegates to fetchScapiRaw with the configured ScapiConfig, forwarding the caller Authorization header', async () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        const response = await ctx.scapi.fetch('/foo', {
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
        await ctx.scapi.fetch('/foo');
        const [, , optsArg] = mockedFetchScapiRaw.mock.calls[0];
        expect(optsArg?.method).toBe('GET');
    });

    it('forwards the signal so the request can be aborted', async () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        const controller = new AbortController();
        await ctx.scapi.fetch('/foo', { signal: controller.signal });
        const [, , optsArg] = mockedFetchScapiRaw.mock.calls[0];
        expect(optsArg?.signal).toBe(controller.signal);
    });

    it('accepts headers as a Headers object or entries, not only a record', async () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        await ctx.scapi.fetch('/foo', { headers: new Headers({ Authorization: 'Bearer t' }) });
        await ctx.scapi.fetch('/foo', { headers: [['x-test', '1']] });
        expect(mockedFetchScapiRaw.mock.calls[0][2]?.headers).toEqual({ authorization: 'Bearer t' });
        expect(mockedFetchScapiRaw.mock.calls[1][2]?.headers).toEqual({ 'x-test': '1' });
    });

    it('passes a binary body through for a POST and drops a body on a GET, as the platform does', async () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        const bytes = new Uint8Array([1, 2, 3]);
        await ctx.scapi.fetch('/foo', { method: 'POST', body: bytes });
        await ctx.scapi.fetch('/foo', { method: 'GET', body: 'ignored' });
        expect(mockedFetchScapiRaw.mock.calls[0][2]?.body).toBe(bytes);
        expect(mockedFetchScapiRaw.mock.calls[1][2]?.body).toBeUndefined();
    });

    it('accepts a full URL on the configured SCAPI origin and sends only its path and query', async () => {
        const ctx = new LocalCloudflarePlatformContext(buildInit());
        await ctx.scapi.fetch(`${baseScapi.baseUrl}/product/shopper-products/v1/x?siteId=RefArch`);
        expect(mockedFetchScapiRaw.mock.calls[0][1]).toBe('/product/shopper-products/v1/x?siteId=RefArch');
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
