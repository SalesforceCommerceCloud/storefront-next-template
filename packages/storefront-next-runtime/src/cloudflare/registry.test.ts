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

import { describe, it, expect } from 'vitest';
import { runWithCloudflareContext, getCloudflareContext, getCloudflareRequestScope } from './registry';
import type { CloudflarePlatformContext } from './types';

const fakeCloudflare = { scapi: { fetch: () => new Response() } } as unknown as CloudflarePlatformContext;

describe('Cloudflare registry', () => {
    it('getCloudflareContext returns undefined outside a runWithCloudflareContext block', () => {
        expect(getCloudflareContext()).toBeUndefined();
    });

    it('runWithCloudflareContext exposes the registered context to descendants', async () => {
        const result = await runWithCloudflareContext(fakeCloudflare, async () => {
            expect(getCloudflareContext()).toBe(fakeCloudflare);
            return 'ok';
        });
        expect(result).toBe('ok');
    });

    it('clears the store once the inner promise settles', async () => {
        await runWithCloudflareContext(fakeCloudflare, async () => 'ignored');
        expect(getCloudflareContext()).toBeUndefined();
    });

    it('isolates concurrent runs (each its own store)', async () => {
        const a = { tag: 'a' } as unknown as CloudflarePlatformContext;
        const b = { tag: 'b' } as unknown as CloudflarePlatformContext;
        const seen: string[] = [];
        await Promise.all([
            runWithCloudflareContext(a, async () => {
                await Promise.resolve();
                seen.push((getCloudflareContext() as unknown as { tag: string }).tag);
            }),
            runWithCloudflareContext(b, async () => {
                await Promise.resolve();
                seen.push((getCloudflareContext() as unknown as { tag: string }).tag);
            }),
        ]);
        expect(seen.sort()).toEqual(['a', 'b']);
    });

    it('propagates the inner rejection without swallowing it', async () => {
        await expect(
            runWithCloudflareContext(fakeCloudflare, async () => {
                throw new Error('boom');
            })
        ).rejects.toThrow('boom');
        // store still cleared after rejection
        expect(getCloudflareContext()).toBeUndefined();
    });

    it('exposes the request scope to descendants and clears it afterwards', async () => {
        await runWithCloudflareContext(
            fakeCloudflare,
            async () => {
                await Promise.resolve();
                expect(getCloudflareRequestScope()).toEqual({ clientIp: '203.0.113.7' });
            },
            { clientIp: '203.0.113.7' }
        );
        expect(getCloudflareRequestScope()).toBeUndefined();
    });

    it('defaults to an empty scope and isolates scopes between concurrent requests', async () => {
        const seen: Array<string | undefined> = [];
        await Promise.all([
            runWithCloudflareContext(fakeCloudflare, async () => {
                await Promise.resolve();
                seen.push(getCloudflareRequestScope()?.clientIp);
            }),
            runWithCloudflareContext(
                fakeCloudflare,
                async () => {
                    await Promise.resolve();
                    seen.push(getCloudflareRequestScope()?.clientIp);
                },
                { clientIp: '198.51.100.1' }
            ),
        ]);
        expect(seen).toEqual([undefined, '198.51.100.1']);
    });
});
