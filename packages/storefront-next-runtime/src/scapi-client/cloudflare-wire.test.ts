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
import { afterEach, describe, expect, it } from 'vitest';
import type { CloudflarePlatformContext } from '../cloudflare/types';
import { isCloudflareRemote, markLocalCloudflareContext, registerCloudflareContextGetter } from './cloudflare-wire';

describe('isCloudflareRemote', () => {
    afterEach(() => {
        registerCloudflareContextGetter(() => undefined);
    });

    it('returns false when no Cloudflare context is active', () => {
        registerCloudflareContextGetter(() => undefined);
        expect(isCloudflareRemote()).toBe(false);
    });

    it('returns true for an unmarked Cloudflare context', () => {
        const ctx = {} as CloudflarePlatformContext;
        registerCloudflareContextGetter(() => ctx);
        expect(isCloudflareRemote()).toBe(true);
    });

    it('returns true for a remote-call stub whose every property read is truthy', () => {
        const stub = new Proxy({}, { get: () => () => true }) as unknown as CloudflarePlatformContext;
        registerCloudflareContextGetter(() => stub);
        expect(isCloudflareRemote()).toBe(true);
    });

    it('returns false for a context marked local', () => {
        const ctx = {} as CloudflarePlatformContext;
        markLocalCloudflareContext(ctx);
        registerCloudflareContextGetter(() => ctx);
        expect(isCloudflareRemote()).toBe(false);
    });
});
