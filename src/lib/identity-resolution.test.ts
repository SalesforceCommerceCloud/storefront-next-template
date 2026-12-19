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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveIdentityWithTimeout } from '@/lib/identity-resolution';

describe('identity resolution timeout', () => {
    afterEach(() => vi.useRealTimers());

    it('returns the identity and clears the timeout', async () => {
        vi.useFakeTimers();
        await expect(resolveIdentityWithTimeout(() => Promise.resolve('identity'))).resolves.toBe('identity');
        expect(vi.getTimerCount()).toBe(0);
    });

    it('releases the queue when the request does not settle', async () => {
        vi.useFakeTimers();
        const result = resolveIdentityWithTimeout(() => new Promise<string>(() => undefined));
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(result).resolves.toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('propagates rejection and clears the timeout', async () => {
        vi.useFakeTimers();
        await expect(resolveIdentityWithTimeout(() => Promise.reject(new Error('failed')))).rejects.toThrow('failed');
        expect(vi.getTimerCount()).toBe(0);
    });
});
