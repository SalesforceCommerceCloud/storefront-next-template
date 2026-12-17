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
import { createActiveEntry } from '../active-entry';
import { createHistoryCache } from '../history-cache';
import { createHistoryClientLoader } from './client-loader';

describe('createHistoryClientLoader', () => {
    const cache = createHistoryCache({ ttlMs: 1000, maxEntries: 3, context: () => '' });
    const activeEntry = createActiveEntry();
    const serverLoader = vi.fn();
    const run = (path: string) =>
        createHistoryClientLoader<{ v: number }>(
            cache,
            activeEntry
        )({
            request: new Request(`https://shop.test${path}`),
            serverLoader,
        } as never);

    beforeEach(() => {
        cache.clear();
        activeEntry.set(null);
        serverLoader.mockReset().mockResolvedValue({ v: 0 });
        window.history.replaceState({ key: 'k1', idx: 1 }, '', '/c/a?x=1');
    });

    it('serves a cached entry for a Back/Forward arrival at the same entry and URL', async () => {
        cache.write('k1', '/c/a?x=1', { v: 9 });
        await expect(run('/c/a?x=1')).resolves.toEqual({ v: 9 });
        expect(serverLoader).not.toHaveBeenCalled();
    });

    it('falls back to the server on a miss', async () => {
        await expect(run('/c/a?x=1')).resolves.toEqual({ v: 0 });
        expect(serverLoader).toHaveBeenCalledTimes(1);
    });

    it('falls back to the server for a different URL (a fresh navigation)', async () => {
        cache.write('k1', '/c/a?x=1', { v: 9 });
        await run('/c/b');
        expect(serverLoader).toHaveBeenCalledTimes(1);
    });

    it('falls back to the server when the page of this very history entry is on screen (revalidation)', async () => {
        cache.write('k1', '/c/a?x=1', { v: 9 });
        activeEntry.set('k1');
        await expect(run('/c/a?x=1')).resolves.toEqual({ v: 0 });
        expect(serverLoader).toHaveBeenCalledTimes(1);
    });

    it('serves a cached entry when another page (a different history entry) is on screen', async () => {
        cache.write('k1', '/c/a?x=1', { v: 9 });
        activeEntry.set('k2');
        await expect(run('/c/a?x=1')).resolves.toEqual({ v: 9 });
        expect(serverLoader).not.toHaveBeenCalled();
    });

    it('treats a missing history key as the initial entry', async () => {
        window.history.replaceState(null, '', '/c/a?x=1');
        cache.write('default', '/c/a?x=1', { v: 7 });
        await expect(run('/c/a?x=1')).resolves.toEqual({ v: 7 });
    });

    it('always uses the server on the server runtime', async () => {
        vi.stubGlobal('window', undefined);
        await run('/c/a?x=1');
        expect(serverLoader).toHaveBeenCalledTimes(1);
        vi.unstubAllGlobals();
    });
});
