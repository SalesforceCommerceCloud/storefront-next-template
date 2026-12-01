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

import { describe, it, expect, vi, afterEach } from 'vitest';
import { createOpenApiFetchClient } from './createOpenApiFetchClient';
import { resolvePlatformFetch } from './cloudflare-scapi-fetch';
import { createTierChannelMiddleware } from './tier-channel';
import { runWithCloudflareContext } from '../cloudflare/registry';
import type { CloudflarePlatformContext } from '../cloudflare/types';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

type AnyPaths = Record<string, never>;

// openapi-fetch's `Client.GET` expects a typed path; tests don't care
// about the schema, so we widen via `unknown` cast.
type AnyClientCall = (path: string, init?: unknown) => Promise<unknown>;

describe('createOpenApiFetchClient', () => {
    it('returns a working openapi-fetch client (no Cloudflare context, no override)', async () => {
        const stubFetch = vi.fn(
            async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
        );
        const client = createOpenApiFetchClient<AnyPaths>({ baseUrl: 'https://api.test', fetch: stubFetch });
        await (client.GET as unknown as AnyClientCall)('/x');
        expect(stubFetch).toHaveBeenCalledOnce();
    });

    it('passes through when no Cloudflare context is registered and no fetch is provided', () => {
        const client = createOpenApiFetchClient<AnyPaths>({ baseUrl: 'https://api.test' });
        // Goal of this test is just that the factory doesn't throw in
        // the non-Cloudflare / no-override path. Construction is enough.
        expect(client).toBeTypeOf('object');
        expect(typeof (client as { GET: unknown }).GET).toBe('function');
    });

    it('auto-injects Cloudflare fetch when a context is registered', async () => {
        const fetchScapi = vi.fn(
            async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
        );
        const fakeCloudflare = { fetchScapi } as unknown as CloudflarePlatformContext;

        await runWithCloudflareContext(fakeCloudflare, async () => {
            const client = createOpenApiFetchClient<AnyPaths>({ baseUrl: 'https://api.test' });
            await (client.GET as unknown as AnyClientCall)('/x');
        });

        expect(fetchScapi).toHaveBeenCalledOnce();
        const path = (fetchScapi.mock.calls[0] as unknown as [string])?.[0];
        expect(path).toBe('/x');
    });

    it('explicit fetch wins over the registered Cloudflare context', async () => {
        const fetchScapi = vi.fn(async () => new Response('{}', { status: 200 }));
        const fakeCloudflare = { fetchScapi } as unknown as CloudflarePlatformContext;
        const customFetch = vi.fn(
            async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
        );

        await runWithCloudflareContext(fakeCloudflare, async () => {
            const client = createOpenApiFetchClient<AnyPaths>({
                baseUrl: 'https://api.test',
                fetch: customFetch,
            });
            await (client.GET as unknown as AnyClientCall)('/x');
        });

        expect(customFetch).toHaveBeenCalledOnce();
        expect(fetchScapi).not.toHaveBeenCalled();
    });

    describe('a caller-built fetch wrapper based on resolvePlatformFetch', () => {
        // Shapes the explicit `fetch` the way a layered wrapper (request-scoped dedupe, timeout,
        // health observation, …) would: closing over `resolvePlatformFetch`'s result as its base
        // instead of `globalThis.fetch` directly. Before `resolvePlatformFetch` existed, a custom
        // client's explicit `fetch` had no way to reach this resolution and always bypassed Cloudflare
        // routing — see `resolvePlatformFetch`'s JSDoc for why.
        function wrapBase(base: typeof fetch): typeof fetch {
            return async (input, init) => base(input, init);
        }

        it('reaches fetchScapi, forwarding the tier-channel override, when a Cloudflare context is registered', async () => {
            const fetchScapi = vi.fn(async () => new Response('{}', { status: 200 }));
            const fakeCloudflare = { fetchScapi } as unknown as CloudflarePlatformContext;

            await runWithCloudflareContext(fakeCloudflare, async () => {
                const wrapped = wrapBase(resolvePlatformFetch(globalThis.fetch));
                const client = createOpenApiFetchClient<AnyPaths>({ baseUrl: 'https://api.test', fetch: wrapped });
                await (client.GET as unknown as AnyClientCall)('/x', {
                    middleware: [createTierChannelMiddleware({ tier: 'segment', freshMs: 1000, staleMs: 2000 })],
                });
            });

            expect(fetchScapi).toHaveBeenCalledOnce();
            const [path, opts] = fetchScapi.mock.calls[0] as unknown as [string, Record<string, unknown>];
            expect(path).toBe('/x');
            expect(opts).toMatchObject({ tier: 'segment', freshMs: 1000, staleMs: 2000 });
        });

        it('falls through to globalThis.fetch unchanged when no Cloudflare context is registered', async () => {
            const stubFetch = vi.fn(
                async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
            );
            vi.stubGlobal('fetch', stubFetch);

            const wrapped = wrapBase(resolvePlatformFetch(globalThis.fetch));
            const client = createOpenApiFetchClient<AnyPaths>({ baseUrl: 'https://api.test', fetch: wrapped });
            await (client.GET as unknown as AnyClientCall)('/x');

            expect(stubFetch).toHaveBeenCalledOnce();
        });

        it('contrast: a wrapper that closes over globalThis.fetch directly (the pre-fix pattern) never reaches fetchScapi', async () => {
            const fetchScapi = vi.fn(async () => new Response('{}', { status: 200 }));
            const fakeCloudflare = { fetchScapi } as unknown as CloudflarePlatformContext;
            const stubFetch = vi.fn(
                async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
            );

            await runWithCloudflareContext(fakeCloudflare, async () => {
                const wrapped = wrapBase(stubFetch);
                const client = createOpenApiFetchClient<AnyPaths>({ baseUrl: 'https://api.test', fetch: wrapped });
                await (client.GET as unknown as AnyClientCall)('/x');
            });

            expect(stubFetch).toHaveBeenCalledOnce();
            expect(fetchScapi).not.toHaveBeenCalled();
        });
    });
});
