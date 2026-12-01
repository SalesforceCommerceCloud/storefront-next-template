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
import { createCloudflareScapiFetch, resolvePlatformFetch } from './cloudflare-scapi-fetch';
import { createTierChannelMiddleware } from './tier-channel';
import { runWithCloudflareContext } from '../cloudflare/registry';
import type { CloudflarePlatformContext } from '../cloudflare/types';

/**
 * Stamp a tier-channel override directly onto a `Request`, the way
 * `createClient.ts`'s request-level `onRequest` middleware does —
 * without going through `openapi-fetch` itself.
 */
function withTierOverride(request: Request, override: Parameters<typeof createTierChannelMiddleware>[0]): Request {
    createTierChannelMiddleware(override).onRequest({ request });
    return request;
}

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

    it('reads a tier-channel override and forwards it as the tier option — never as a header', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        const req = withTierOverride(new Request('https://x/y'), { tier: 'segment' });
        await f(req);
        const [, opts] = Cloudflare.fetchScapi.mock.calls[0];
        expect(opts).toMatchObject({ tier: 'segment' });
        const headers = (opts as { headers: Record<string, string> }).headers;
        expect(headers['X-Sfnext-Tier']).toBeUndefined();
        expect(headers['x-sfnext-tier']).toBeUndefined();
    });

    it('forwards freshMs/staleMs from the tier-channel override alongside the tier', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        const req = withTierOverride(new Request('https://x/y'), {
            tier: 'shared',
            freshMs: 60_000,
            staleMs: 600_000,
        });
        await f(req);
        const [, opts] = Cloudflare.fetchScapi.mock.calls[0];
        expect(opts).toMatchObject({ tier: 'shared', freshMs: 60_000, staleMs: 600_000 });
    });

    it('does not forward a tier option when the request carries no tier-channel override', async () => {
        const Cloudflare = makeCloudflareStub();
        const f = createCloudflareScapiFetch(Cloudflare);
        await f(new Request('https://x/y'));
        const [, opts] = Cloudflare.fetchScapi.mock.calls[0];
        expect((opts as { tier?: unknown }).tier).toBeUndefined();
        expect((opts as { freshMs?: unknown }).freshMs).toBeUndefined();
        expect((opts as { staleMs?: unknown }).staleMs).toBeUndefined();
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

    it('the resolved Cloudflare-routed fetch still forwards a tier-channel override', async () => {
        const Cloudflare = makeCloudflareStub();

        await runWithCloudflareContext(Cloudflare as unknown as CloudflarePlatformContext, async () => {
            const f = resolvePlatformFetch();
            const req = withTierOverride(new Request('https://x/y'), {
                tier: 'segment',
                freshMs: 1000,
                staleMs: 2000,
            });
            await f?.(req);
        });

        const [, opts] = Cloudflare.fetchScapi.mock.calls[0];
        expect(opts).toMatchObject({ tier: 'segment', freshMs: 1000, staleMs: 2000 });
    });
});
