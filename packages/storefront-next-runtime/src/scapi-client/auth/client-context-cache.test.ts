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

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    defaultClientContextTokenCacheProvider,
    getOrCreateClientContextTokenAcquisition,
    resetClientContextTokenCacheForTests,
} from './client-context-cache';

describe('client context token cache', () => {
    beforeEach(() => {
        resetClientContextTokenCacheForTests();
    });

    it('stores and retrieves an entry through the canonical provider', async () => {
        const entry = {
            clientContextToken: 'cct-a',
            expiresAt: 20_000,
            refreshAt: 15_000,
            cacheVersion: 'version-a',
        };

        await defaultClientContextTokenCacheProvider.set('key-a', entry);

        await expect(defaultClientContextTokenCacheProvider.get('key-a')).resolves.toEqual(entry);
    });

    it('deletes an entry only when its version still matches', async () => {
        await defaultClientContextTokenCacheProvider.set('key-a', {
            clientContextToken: 'new-cct',
            expiresAt: 30_000,
            refreshAt: 22_500,
            cacheVersion: 'new-version',
        });

        await expect(defaultClientContextTokenCacheProvider.delete('key-a', 'old-version')).resolves.toBe(false);
        await expect(defaultClientContextTokenCacheProvider.get('key-a')).resolves.toBeDefined();
        await expect(defaultClientContextTokenCacheProvider.delete('key-a', 'new-version')).resolves.toBe(true);
        await expect(defaultClientContextTokenCacheProvider.get('key-a')).resolves.toBeUndefined();
    });

    it('updates refresh state only when its CCT version still matches', async () => {
        await defaultClientContextTokenCacheProvider.set('key-a', {
            clientContextToken: 'cct-a',
            expiresAt: 30_000,
            refreshAt: 22_500,
            cacheVersion: 'version-a',
        });

        await expect(
            defaultClientContextTokenCacheProvider.update('key-a', 'other-version', {
                clientContextToken: 'cct-a',
                expiresAt: 30_000,
                refreshAt: 22_500,
                refreshFailureCount: 1,
                nextRefreshAttemptAt: 23_000,
                cacheVersion: 'version-a',
            })
        ).resolves.toBe(false);

        await expect(
            defaultClientContextTokenCacheProvider.update('key-a', 'version-a', {
                clientContextToken: 'cct-a',
                expiresAt: 30_000,
                refreshAt: 22_500,
                refreshFailureCount: 1,
                nextRefreshAttemptAt: 23_000,
                cacheVersion: 'version-a',
            })
        ).resolves.toBe(true);
        await expect(defaultClientContextTokenCacheProvider.get('key-a')).resolves.toMatchObject({
            refreshFailureCount: 1,
            nextRefreshAttemptAt: 23_000,
        });
    });

    it('coalesces concurrent acquisition for the same key', async () => {
        let resolveAcquisition!: (value: { clientContextToken: string; cacheVersion: string }) => void;
        const acquisition = vi.fn(
            () =>
                new Promise<{ clientContextToken: string; cacheVersion: string }>((resolve) => {
                    resolveAcquisition = resolve;
                })
        );

        const first = getOrCreateClientContextTokenAcquisition('key-a', acquisition);
        const second = getOrCreateClientContextTokenAcquisition('key-a', acquisition);

        expect(first.started).toBe(true);
        expect(second.started).toBe(false);
        expect(second.promise).toBe(first.promise);
        expect(acquisition).toHaveBeenCalledTimes(1);

        resolveAcquisition({ clientContextToken: 'cct-a', cacheVersion: 'version-a' });
        await expect(Promise.all([first.promise, second.promise])).resolves.toEqual([
            { clientContextToken: 'cct-a', cacheVersion: 'version-a' },
            { clientContextToken: 'cct-a', cacheVersion: 'version-a' },
        ]);
    });

    it('does not coalesce acquisition for different keys', async () => {
        const acquisition = vi.fn(() => Promise.resolve({ clientContextToken: 'cct', cacheVersion: 'version-a' }));

        const first = getOrCreateClientContextTokenAcquisition('key-a', acquisition);
        const second = getOrCreateClientContextTokenAcquisition('key-b', acquisition);

        expect(first.started).toBe(true);
        expect(second.started).toBe(true);
        await Promise.all([first.promise, second.promise]);
        expect(acquisition).toHaveBeenCalledTimes(2);
    });
});
