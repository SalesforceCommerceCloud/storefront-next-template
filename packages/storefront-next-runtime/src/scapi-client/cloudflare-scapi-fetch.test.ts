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

import { describe, it, expect, vi } from 'vitest';
import {
    createCloudflareScapiFetch,
    isPlatformBasedFetch,
    resolvePlatformFetch,
    wrapPlatformFetch,
} from './cloudflare-scapi-fetch';
import { runWithCloudflareContext } from '../cloudflare/registry';
import type { CloudflarePlatformContext } from '../cloudflare/types';

function makeCloudflareStub() {
    const fetchScapi = vi.fn(async (_path: string, _opts: unknown) => new Response('ok'));
    return { scapi: { fetch: fetchScapi } };
}

/** Every non-SLAS request must carry the caller's token. */
const AUTH = { authorization: 'Bearer shopper-token' } as const;

describe('createCloudflareScapiFetch', () => {
    it('strips host + scheme and calls scapi.fetch with path + query only', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        await f('https://shortcode.commercecloud.salesforce.com/some/path?x=1&y=2', { headers: AUTH });
        const [path, opts] = Cloudflare.scapi.fetch.mock.calls[0];
        expect(path).toBe('/some/path?x=1&y=2');
        expect(opts).toMatchObject({ method: 'GET' });
    });

    it('forwards method, headers, and body when content-type is set', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        const req = new Request('https://x/y', {
            method: 'POST',
            headers: { ...AUTH, 'content-type': 'application/json', 'x-thing': 'v' },
            body: JSON.stringify({ a: 1 }),
        });
        await f(req);
        const [, opts] = Cloudflare.scapi.fetch.mock.calls[0];
        expect(opts).toMatchObject({
            method: 'POST',
            body: JSON.stringify({ a: 1 }),
        });
        expect((opts as { headers: Record<string, string> }).headers).toMatchObject({
            'x-thing': 'v',
            'content-type': 'application/json',
        });
    });

    it('omits body when content-type header is absent', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        const req = new Request('https://x/y', { method: 'DELETE', headers: AUTH });
        await f(req);
        const [, opts] = Cloudflare.scapi.fetch.mock.calls[0];
        expect((opts as { body: unknown }).body).toBeUndefined();
    });

    it('forwards only method, headers and body to scapi.fetch when there is no signal', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        // A string input: a Request always carries a signal, which is forwarded.
        await f('https://x/y', { headers: AUTH });
        const [, opts] = Cloudflare.scapi.fetch.mock.calls[0];
        expect(Object.keys(opts as object).sort()).toEqual(['body', 'headers', 'method']);
    });

    it('upper-cases a lower-case method, which Request leaves alone for patch', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        await f('https://x/y', { method: 'patch', headers: AUTH });
        const [, opts] = Cloudflare.scapi.fetch.mock.calls[0];
        expect(opts).toMatchObject({ method: 'PATCH' });
    });

    it('rejects a method SCAPI does not use without calling scapi.fetch', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        await expect(f('https://x/y', { method: 'PROPFIND', headers: AUTH })).rejects.toThrow(
            new TypeError('Unsupported SCAPI method: PROPFIND')
        );
        expect(Cloudflare.scapi.fetch).not.toHaveBeenCalled();
    });

    it('accepts a string + init pair via the legacy fetch shape', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        await f('https://x/y?z=1', { method: 'PATCH', headers: AUTH });
        const [path, opts] = Cloudflare.scapi.fetch.mock.calls[0];
        expect(path).toBe('/y?z=1');
        expect(opts).toMatchObject({ method: 'PATCH' });
    });

    it('returns the scapi.fetch response', async () => {
        const Cloudflare = makeCloudflareStub();
        Cloudflare.scapi.fetch.mockResolvedValueOnce(new Response('upstream', { status: 201 }));
        const f = createCloudflareScapiFetch(Cloudflare);
        const resp = await f('https://x/y', { headers: AUTH });
        expect(resp.status).toBe(201);
        expect(await resp.text()).toBe('upstream');
    });

    it('defaults method to GET when the input is a Request without an explicit method', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        const req = new Request('https://x/y', { headers: AUTH });
        await f(req);
        const [, opts] = Cloudflare.scapi.fetch.mock.calls[0];
        expect(opts).toMatchObject({ method: 'GET' });
    });

    describe('abort signal', () => {
        const neverSettles = () => new Promise<Response>(() => {});

        it('rejects with the signal reason without calling scapi.fetch when the signal is already aborted', async () => {
            const Cloudflare = makeCloudflareStub();
            const f = createCloudflareScapiFetch(Cloudflare);
            const reason = new DOMException('fetch timed out after 5ms', 'TimeoutError');
            await expect(f('https://x/y', { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
            expect(Cloudflare.scapi.fetch).not.toHaveBeenCalled();
        });

        it('passes the signal to scapi.fetch, so the platform can stop its own request', async () => {
            const Cloudflare = makeCloudflareStub();
            const f = createCloudflareScapiFetch(Cloudflare);
            const controller = new AbortController();
            await f('https://x/y', { signal: controller.signal, headers: AUTH });
            const [, opts] = Cloudflare.scapi.fetch.mock.calls[0];
            expect((opts as { signal: unknown }).signal).toBe(controller.signal);
        });

        it('passes the signal carried on a Request input to scapi.fetch', async () => {
            const Cloudflare = makeCloudflareStub();
            const f = createCloudflareScapiFetch(Cloudflare);
            const controller = new AbortController();
            await f(new Request('https://x/y', { signal: controller.signal, headers: AUTH }));
            const [, opts] = Cloudflare.scapi.fetch.mock.calls[0];
            // A Request keeps its own signal that follows the one it was given, so check the link, not identity.
            const forwarded = (opts as { signal: AbortSignal }).signal;
            expect(forwarded.aborted).toBe(false);
            controller.abort(new Error('stop'));
            expect(forwarded.aborted).toBe(true);
        });

        it('rejects with the signal reason when init.signal aborts during the call', async () => {
            const Cloudflare = makeCloudflareStub();
            Cloudflare.scapi.fetch.mockImplementationOnce(neverSettles);
            const f = createCloudflareScapiFetch(Cloudflare);
            const controller = new AbortController();
            const reason = new DOMException('fetch timed out after 5ms', 'TimeoutError');
            const result = f('https://x/y', { signal: controller.signal, headers: AUTH });
            await vi.waitFor(() => expect(Cloudflare.scapi.fetch).toHaveBeenCalledOnce());
            controller.abort(reason);
            await expect(result).rejects.toBe(reason);
        });

        it('rejects with the signal reason while the request body is still being buffered, without calling scapi.fetch', async () => {
            const Cloudflare = makeCloudflareStub();
            const f = createCloudflareScapiFetch(Cloudflare);
            const controller = new AbortController();
            const reason = new DOMException('fetch timed out after 5ms', 'TimeoutError');
            const stalledBody = new ReadableStream<Uint8Array>({ start() {} });
            const req = new Request('https://x/y', {
                method: 'POST',
                headers: { ...AUTH, 'content-type': 'application/json' },
                body: stalledBody,
                duplex: 'half',
            } as RequestInit);
            const result = f(req, { signal: controller.signal });
            await new Promise((r) => setTimeout(r, 0));
            controller.abort(reason);
            await expect(result).rejects.toBe(reason);
            expect(Cloudflare.scapi.fetch).not.toHaveBeenCalled();
        });

        it('honours a signal carried on a Request input', async () => {
            const Cloudflare = makeCloudflareStub();
            Cloudflare.scapi.fetch.mockImplementationOnce(neverSettles);
            const f = createCloudflareScapiFetch(Cloudflare);
            const controller = new AbortController();
            const reason = new Error('request-borne abort');
            const result = f(new Request('https://x/y', { signal: controller.signal, headers: AUTH }));
            await vi.waitFor(() => expect(Cloudflare.scapi.fetch).toHaveBeenCalledOnce());
            controller.abort(reason);
            await expect(result).rejects.toBe(reason);
        });

        it('prefers init.signal over a Request-borne signal', async () => {
            const Cloudflare = makeCloudflareStub();
            Cloudflare.scapi.fetch.mockImplementationOnce(neverSettles);
            const f = createCloudflareScapiFetch(Cloudflare);
            const requestController = new AbortController();
            const initController = new AbortController();
            const reason = new Error('init abort');
            const result = f(new Request('https://x/y', { signal: requestController.signal, headers: AUTH }), {
                signal: initController.signal,
            });
            await vi.waitFor(() => expect(Cloudflare.scapi.fetch).toHaveBeenCalledOnce());
            initController.abort(reason);
            await expect(result).rejects.toBe(reason);
        });

        it('removes its abort listener once the call completes', async () => {
            const Cloudflare = makeCloudflareStub();
            const f = createCloudflareScapiFetch(Cloudflare);
            const controller = new AbortController();
            const add = vi.spyOn(controller.signal, 'addEventListener');
            const remove = vi.spyOn(controller.signal, 'removeEventListener');
            const resp = await f('https://x/y', { signal: controller.signal, headers: AUTH });
            expect(await resp.text()).toBe('ok');
            const [, listener] = add.mock.calls.find(([type]) => type === 'abort') ?? [];
            expect(listener).toBeTypeOf('function');
            expect(remove).toHaveBeenCalledWith('abort', listener);
        });

        it('resolves normally when no signal is given', async () => {
            const Cloudflare = makeCloudflareStub();
            const f = createCloudflareScapiFetch(Cloudflare);
            const resp = await f('https://x/y', { headers: AUTH });
            expect(await resp.text()).toBe('ok');
        });
    });
});

describe('createCloudflareScapiFetch — auth boundary', () => {
    const SLAS_TOKEN_URL =
        'https://abcd1234.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/f_ecom_zzzz_s01/oauth2/token';
    const PRODUCTS_URL =
        'https://abcd1234.api.commercecloud.salesforce.com/product/shopper-products/v1/organizations/f_ecom_zzzz_s01/products/p1';
    const BASIC = `Basic ${btoa('client-id:private-secret')}`;

    it('sends SLAS requests directly via globalThis.fetch, never through scapi.fetch, unchanged', async () => {
        const Cloudflare = makeCloudflareStub();
        const globalFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"access_token":"t"}'));
        try {
            const f = createCloudflareScapiFetch(Cloudflare);
            const req = new Request(SLAS_TOKEN_URL, {
                method: 'POST',
                headers: { authorization: BASIC, 'content-type': 'application/x-www-form-urlencoded' },
                body: 'grant_type=client_credentials&hint=client_context',
            });

            const resp = await f(req);

            expect(await resp.text()).toBe('{"access_token":"t"}');
            expect(globalFetch).toHaveBeenCalledExactlyOnceWith(req, undefined);
            expect(Cloudflare.scapi.fetch).not.toHaveBeenCalled();
        } finally {
            globalFetch.mockRestore();
        }
    });

    it('rejects a non-SLAS request with no Authorization header without calling scapi.fetch', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        await expect(f(`${PRODUCTS_URL}?siteId=RefArch`)).rejects.toThrow(
            '/product/shopper-products/v1/organizations/f_ecom_zzzz_s01/products/p1 has no Authorization header'
        );
        expect(Cloudflare.scapi.fetch).not.toHaveBeenCalled();
    });

    describe('fails closed on client credentials outside the SLAS path', () => {
        const SECRET_B64 = btoa('client-id:private-secret');

        it.each([
            ['Basic client credentials', { authorization: `Basic ${SECRET_B64}` }, 'must use a Bearer token'],
            ['a non-Bearer scheme', { authorization: 'Token abc' }, 'must use a Bearer token'],
            [
                'x-slas-client-auth with a bearer token',
                { authorization: 'Bearer shopper-token', 'x-slas-client-auth': SECRET_B64 },
                'must not carry SLAS client credentials',
            ],
            [
                'x-slas-client-auth in mixed case',
                { authorization: 'Bearer shopper-token', 'X-SLAS-Client-Auth': SECRET_B64 },
                'must not carry SLAS client credentials',
            ],
        ])('rejects %s without calling scapi.fetch or echoing the value', async (_label, headers, message) => {
            const Cloudflare = makeCloudflareStub();
            const f = createCloudflareScapiFetch(Cloudflare);
            const error = await f(PRODUCTS_URL, { headers }).catch((e: Error) => e);
            expect(error).toBeInstanceOf(Error);
            expect((error as Error).message).toContain(message);
            expect((error as Error).message).not.toContain(SECRET_B64);
            expect(Cloudflare.scapi.fetch).not.toHaveBeenCalled();
        });

        it('rejects a SLAS-shaped request whose path the SLAS check misses', async () => {
            const Cloudflare = makeCloudflareStub();
            const globalFetch = vi.spyOn(globalThis, 'fetch');
            try {
                const f = createCloudflareScapiFetch(Cloudflare);
                await expect(
                    f(
                        'https://kv7kzm78.api.commercecloud.salesforce.com/rewritten/auth/v1/organizations/o/oauth2/token',
                        {
                            method: 'POST',
                            headers: { authorization: `Basic ${SECRET_B64}` },
                        }
                    )
                ).rejects.toThrow('must use a Bearer token');
                expect(Cloudflare.scapi.fetch).not.toHaveBeenCalled();
                expect(globalFetch).not.toHaveBeenCalled();
            } finally {
                globalFetch.mockRestore();
            }
        });

        it('accepts a lowercase bearer scheme', async () => {
            const Cloudflare = makeCloudflareStub();
            const f = createCloudflareScapiFetch(Cloudflare);
            await f(PRODUCTS_URL, { headers: { authorization: 'bearer shopper-token' } });
            expect(Cloudflare.scapi.fetch).toHaveBeenCalledOnce();
        });
    });

    it("forwards the caller's own bearer token to scapi.fetch unchanged", async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        await f(PRODUCTS_URL, { headers: { authorization: 'Bearer registered-shopper-token' } });
        const [, opts] = Cloudflare.scapi.fetch.mock.calls[0];
        expect((opts as { headers: Record<string, string> }).headers.authorization).toBe(
            'Bearer registered-shopper-token'
        );
    });

    describe('sfdc_shopper_context on CCT guest requests', () => {
        const scope = { clientIp: '203.0.113.7' };
        const cctHeaders = { authorization: 'Bearer cct', sfdc_usid: 'usid-1' };
        const sentHeaders = (Cloudflare: ReturnType<typeof makeCloudflareStub>) =>
            (Cloudflare.scapi.fetch.mock.calls[0][1] as { headers: Record<string, string> }).headers;

        it('adds clientIp from cf-connecting-ip (request scope)', async () => {
            const Cloudflare = makeCloudflareStub();
            await runWithCloudflareContext(
                Cloudflare as unknown as CloudflarePlatformContext,
                () => createCloudflareScapiFetch(Cloudflare)(PRODUCTS_URL, { headers: cctHeaders }),
                scope
            );
            const headers = sentHeaders(Cloudflare);
            expect(JSON.parse(headers.sfdc_shopper_context)).toEqual({ clientIp: '203.0.113.7' });
            expect(headers.sfdc_usid).toBe('usid-1');
            expect(headers.authorization).toBe('Bearer cct');
        });

        it('merges clientIp into a caller-supplied JSON shopper context', async () => {
            const Cloudflare = makeCloudflareStub();
            await runWithCloudflareContext(
                Cloudflare as unknown as CloudflarePlatformContext,
                () =>
                    createCloudflareScapiFetch(Cloudflare)(PRODUCTS_URL, {
                        headers: { ...cctHeaders, sfdc_shopper_context: '{"sourceCode":"spring"}' },
                    }),
                scope
            );
            expect(JSON.parse(sentHeaders(Cloudflare).sfdc_shopper_context)).toEqual({
                sourceCode: 'spring',
                clientIp: '203.0.113.7',
            });
        });

        it('keeps a caller-supplied clientIp', async () => {
            const Cloudflare = makeCloudflareStub();
            await runWithCloudflareContext(
                Cloudflare as unknown as CloudflarePlatformContext,
                () =>
                    createCloudflareScapiFetch(Cloudflare)(PRODUCTS_URL, {
                        headers: { ...cctHeaders, sfdc_shopper_context: '{"clientIp":"198.51.100.1"}' },
                    }),
                scope
            );
            expect(JSON.parse(sentHeaders(Cloudflare).sfdc_shopper_context)).toEqual({ clientIp: '198.51.100.1' });
        });

        it('does not add shopper context to shopper-token requests (no sfdc_usid)', async () => {
            const Cloudflare = makeCloudflareStub();
            await runWithCloudflareContext(
                Cloudflare as unknown as CloudflarePlatformContext,
                () => createCloudflareScapiFetch(Cloudflare)(PRODUCTS_URL, { headers: AUTH }),
                scope
            );
            expect(sentHeaders(Cloudflare).sfdc_shopper_context).toBeUndefined();
        });

        it('does not add shopper context when no client IP is known', async () => {
            const Cloudflare = makeCloudflareStub();
            await runWithCloudflareContext(Cloudflare as unknown as CloudflarePlatformContext, () =>
                createCloudflareScapiFetch(Cloudflare)(PRODUCTS_URL, { headers: cctHeaders })
            );
            expect(sentHeaders(Cloudflare).sfdc_shopper_context).toBeUndefined();
        });
    });
});

describe('resolvePlatformFetch', () => {
    it('returns the fallback unchanged when no Cloudflare context is registered', () => {
        const fallback = vi.fn() as unknown as typeof fetch;
        expect(resolvePlatformFetch(fallback)).toBe(fallback);
    });

    it('returns undefined when no Cloudflare context is registered and no fallback is given', () => {
        expect(resolvePlatformFetch()).toBeUndefined();
    });

    it('returns a Cloudflare-routed fetch when a context is registered, ignoring the fallback', async () => {
        const Cloudflare = makeCloudflareStub();
        const fallback = vi.fn() as unknown as typeof fetch;

        await runWithCloudflareContext(Cloudflare as unknown as CloudflarePlatformContext, async () => {
            const f = resolvePlatformFetch(fallback);
            await f('https://x/y', { headers: AUTH });
        });

        expect(Cloudflare.scapi.fetch).toHaveBeenCalledOnce();
        expect(fallback).not.toHaveBeenCalled();
    });
});

describe('wrapPlatformFetch', () => {
    it('hands the layer globalThis.fetch as its transport where no Cloudflare context is registered', async () => {
        const globalFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
        try {
            const wrapped = wrapPlatformFetch((transport) => (input, init) => transport(input, init));
            await wrapped('https://x/y');

            expect(globalFetch).toHaveBeenCalledOnce();
        } finally {
            globalFetch.mockRestore();
        }
    });

    it('reads globalThis.fetch when the call is made, so a stub installed after the wrap is honored', async () => {
        const wrapped = wrapPlatformFetch((transport) => (input, init) => transport(input, init));
        const lateFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
        try {
            await wrapped('https://x/y');

            expect(lateFetch).toHaveBeenCalledOnce();
        } finally {
            lateFetch.mockRestore();
        }
    });

    it('hands the layer scapi.fetch as its transport when a context is registered', async () => {
        const Cloudflare = makeCloudflareStub();

        await runWithCloudflareContext(Cloudflare as unknown as CloudflarePlatformContext, async () => {
            const wrapped = wrapPlatformFetch((transport) => (input, init) => transport(input, init));
            await wrapped('https://x/y?z=1', { headers: AUTH });
        });

        expect(Cloudflare.scapi.fetch).toHaveBeenCalledWith('/y?z=1', expect.objectContaining({ method: 'GET' }));
    });

    it('returns what the layer returns, marked as built on the platform transport where a context is registered', async () => {
        const built = vi.fn() as unknown as typeof fetch;

        const wrapped = await runWithCloudflareContext(
            makeCloudflareStub() as unknown as CloudflarePlatformContext,
            async () => wrapPlatformFetch(() => built)
        );

        expect(wrapped).toBe(built);
        expect(isPlatformBasedFetch(built)).toBe(true);
    });

    it('does not mark what the layer returns where no context is registered, as its transport is not the platform', () => {
        const built = vi.fn() as unknown as typeof fetch;

        const wrapped = wrapPlatformFetch(() => built);

        expect(wrapped).toBe(built);
        expect(isPlatformBasedFetch(built)).toBe(false);
    });
});

describe('isPlatformBasedFetch', () => {
    it('is false for a fetch not built by wrapPlatformFetch', () => {
        expect(isPlatformBasedFetch(vi.fn() as unknown as typeof fetch)).toBe(false);
    });
});
