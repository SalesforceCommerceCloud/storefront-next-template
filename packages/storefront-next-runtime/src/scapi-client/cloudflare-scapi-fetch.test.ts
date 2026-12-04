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
    return { fetchScapi };
}

describe('createCloudflareScapiFetch', () => {
    it('strips host + scheme and calls fetchScapi with path + query only', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        await f('https://shortcode.commercecloud.salesforce.com/some/path?x=1&y=2');
        const [path, opts] = Cloudflare.fetchScapi.mock.calls[0];
        expect(path).toBe('/some/path?x=1&y=2');
        expect(opts).toMatchObject({ method: 'GET' });
    });

    it('forwards method, headers, and body when content-type is set', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        const req = new Request('https://x/y', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-thing': 'v' },
            body: JSON.stringify({ a: 1 }),
        });
        await f(req);
        const [, opts] = Cloudflare.fetchScapi.mock.calls[0];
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
        const req = new Request('https://x/y', { method: 'DELETE' });
        await f(req);
        const [, opts] = Cloudflare.fetchScapi.mock.calls[0];
        expect((opts as { body: unknown }).body).toBeUndefined();
    });

    it('forwards only method, headers and body to fetchScapi', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        await f(new Request('https://x/y'));
        const [, opts] = Cloudflare.fetchScapi.mock.calls[0];
        expect(Object.keys(opts as object).sort()).toEqual(['body', 'headers', 'method']);
    });

    it('accepts a string + init pair via the legacy fetch shape', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        await f('https://x/y?z=1', { method: 'PATCH' });
        const [path, opts] = Cloudflare.fetchScapi.mock.calls[0];
        expect(path).toBe('/y?z=1');
        expect(opts).toMatchObject({ method: 'PATCH' });
    });

    it('returns the fetchScapi response', async () => {
        const Cloudflare = makeCloudflareStub();
        Cloudflare.fetchScapi.mockResolvedValueOnce(new Response('upstream', { status: 201 }));
        const f = createCloudflareScapiFetch(Cloudflare);
        const resp = await f('https://x/y');
        expect(resp.status).toBe(201);
        expect(await resp.text()).toBe('upstream');
    });

    it('defaults method to GET when the input is a Request without an explicit method', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        const req = new Request('https://x/y');
        await f(req);
        const [, opts] = Cloudflare.fetchScapi.mock.calls[0];
        expect(opts).toMatchObject({ method: 'GET' });
    });

    describe('abort signal', () => {
        const neverSettles = () => new Promise<Response>(() => {});

        it('rejects with the signal reason without calling fetchScapi when the signal is already aborted', async () => {
            const Cloudflare = makeCloudflareStub();
            const f = createCloudflareScapiFetch(Cloudflare);
            const reason = new DOMException('fetch timed out after 5ms', 'TimeoutError');
            await expect(f('https://x/y', { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
            expect(Cloudflare.fetchScapi).not.toHaveBeenCalled();
        });

        it('rejects with the signal reason when init.signal aborts during the call', async () => {
            const Cloudflare = makeCloudflareStub();
            Cloudflare.fetchScapi.mockImplementationOnce(neverSettles);
            const f = createCloudflareScapiFetch(Cloudflare);
            const controller = new AbortController();
            const reason = new DOMException('fetch timed out after 5ms', 'TimeoutError');
            const result = f('https://x/y', { signal: controller.signal });
            await vi.waitFor(() => expect(Cloudflare.fetchScapi).toHaveBeenCalledOnce());
            controller.abort(reason);
            await expect(result).rejects.toBe(reason);
        });

        it('rejects with the signal reason while the request body is still being buffered, without calling fetchScapi', async () => {
            const Cloudflare = makeCloudflareStub();
            const f = createCloudflareScapiFetch(Cloudflare);
            const controller = new AbortController();
            const reason = new DOMException('fetch timed out after 5ms', 'TimeoutError');
            const stalledBody = new ReadableStream<Uint8Array>({ start() {} });
            const req = new Request('https://x/y', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: stalledBody,
                duplex: 'half',
            } as RequestInit);
            const result = f(req, { signal: controller.signal });
            await new Promise((r) => setTimeout(r, 0));
            controller.abort(reason);
            await expect(result).rejects.toBe(reason);
            expect(Cloudflare.fetchScapi).not.toHaveBeenCalled();
        });

        it('honours a signal carried on a Request input', async () => {
            const Cloudflare = makeCloudflareStub();
            Cloudflare.fetchScapi.mockImplementationOnce(neverSettles);
            const f = createCloudflareScapiFetch(Cloudflare);
            const controller = new AbortController();
            const reason = new Error('request-borne abort');
            const result = f(new Request('https://x/y', { signal: controller.signal }));
            await vi.waitFor(() => expect(Cloudflare.fetchScapi).toHaveBeenCalledOnce());
            controller.abort(reason);
            await expect(result).rejects.toBe(reason);
        });

        it('prefers init.signal over a Request-borne signal', async () => {
            const Cloudflare = makeCloudflareStub();
            Cloudflare.fetchScapi.mockImplementationOnce(neverSettles);
            const f = createCloudflareScapiFetch(Cloudflare);
            const requestController = new AbortController();
            const initController = new AbortController();
            const reason = new Error('init abort');
            const result = f(new Request('https://x/y', { signal: requestController.signal }), {
                signal: initController.signal,
            });
            await vi.waitFor(() => expect(Cloudflare.fetchScapi).toHaveBeenCalledOnce());
            initController.abort(reason);
            await expect(result).rejects.toBe(reason);
        });

        it('removes its abort listener once the call completes', async () => {
            const Cloudflare = makeCloudflareStub();
            const f = createCloudflareScapiFetch(Cloudflare);
            const controller = new AbortController();
            const add = vi.spyOn(controller.signal, 'addEventListener');
            const remove = vi.spyOn(controller.signal, 'removeEventListener');
            const resp = await f('https://x/y', { signal: controller.signal });
            expect(await resp.text()).toBe('ok');
            const [, listener] = add.mock.calls.find(([type]) => type === 'abort') ?? [];
            expect(listener).toBeTypeOf('function');
            expect(remove).toHaveBeenCalledWith('abort', listener);
        });

        it('resolves normally when no signal is given', async () => {
            const Cloudflare = makeCloudflareStub();
            const f = createCloudflareScapiFetch(Cloudflare);
            const resp = await f('https://x/y');
            expect(await resp.text()).toBe('ok');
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
            await f('https://x/y');
        });

        expect(Cloudflare.fetchScapi).toHaveBeenCalledOnce();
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

    it('hands the layer fetchScapi as its transport when a context is registered', async () => {
        const Cloudflare = makeCloudflareStub();

        await runWithCloudflareContext(Cloudflare as unknown as CloudflarePlatformContext, async () => {
            const wrapped = wrapPlatformFetch((transport) => (input, init) => transport(input, init));
            await wrapped('https://x/y?z=1');
        });

        expect(Cloudflare.fetchScapi).toHaveBeenCalledWith('/y?z=1', expect.objectContaining({ method: 'GET' }));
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
