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
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShopperSearch } from '@/scapi';
import {
    createListingClientLoader,
    LISTING_CACHE_TTL_MS,
    listingActiveEntry,
    listingCache,
    readListingLoadMore,
    writeListingLoadMore,
} from '@/lib/product/listing-loader-cache';
import { settleLoaderData } from '@/lib/history-cache';
import { useListingLoaderCache } from './use-listing-loader-cache';

let locationKey = 'k1';
let locationSearch = '?x=1';
let navigationType = 'PUSH';
vi.mock('react-router', () => ({
    useLocation: () => ({ key: locationKey, pathname: '/c/a', search: locationSearch }),
    useNavigationType: () => navigationType,
    NavigationType: { Pop: 'POP', Push: 'PUSH', Replace: 'REPLACE' },
}));

type SearchResult = ShopperSearch.schemas['ProductSearchResult'];
const hit = (productId: string) => ({ productId }) as ShopperSearch.schemas['ProductSearchHit'];
const result = (...ids: string[]) => ({ hits: ids.map(hit), total: 2 }) as SearchResult;
const makeData = () => ({
    searchResultCritical: result('a'),
    searchResultNonCritical: Promise.resolve(result('b')),
});
/** Hit ids of the streamed first-page remainder of cached (settled) loader data. */
const nonCriticalIds = (cached: unknown) =>
    (cached as { searchResultNonCritical: { value: SearchResult } }).searchResultNonCritical.value.hits?.map(
        (h) => h.productId
    );

const flush = () => act(async () => void (await Promise.resolve()));

describe('useListingLoaderCache', () => {
    beforeEach(() => {
        listingCache.clear();
        listingActiveEntry.set(null);
        locationKey = 'k1';
        locationSearch = '?x=1';
        navigationType = 'PUSH';
        window.history.replaceState({ key: 'k1' }, '', '/c/a?x=1');
    });

    it('stores the settled loader data for the current history entry and URL once the promises resolve', async () => {
        renderHook(() => useListingLoaderCache(makeData()));
        await flush();
        const cached = listingCache.read('k1', '/c/a?x=1') as ReturnType<typeof makeData>;
        expect(nonCriticalIds(cached)).toEqual(['b']);
    });

    it('does not store loader data that itself came out of the cache', async () => {
        const settled = await settleLoaderData(makeData());
        if (!settled) throw new Error('expected loader data to settle');
        renderHook(() => useListingLoaderCache(settled));
        await flush();
        expect(listingCache.read('k1', '/c/a?x=1')).toBeNull();
    });

    it('stores under the rendered location, not whatever window.location already moved on to', async () => {
        locationSearch = '?x=2';
        renderHook(() => useListingLoaderCache(makeData()));
        await flush();
        expect(listingCache.read('k1', '/c/a?x=2')).not.toBeNull();
        expect(listingCache.read('k1', '/c/a?x=1')).toBeNull();
    });

    it('carries cached data to the new history entry when the shown listing is re-keyed without a reload', async () => {
        const settled = await settleLoaderData(makeData());
        if (!settled) throw new Error('expected loader data to settle');
        listingCache.write('k1', '/c/a?x=1', settled);
        const { rerender } = renderHook(() => useListingLoaderCache(settled));
        locationKey = 'k2';
        locationSearch = '?x=1&panel=open';
        rerender();
        expect(listingCache.read('k2', '/c/a?x=1&panel=open')).toBe(settled);
    });

    it('carries the load-more products along with a re-keyed listing', async () => {
        const settled = await settleLoaderData(makeData());
        if (!settled) throw new Error('expected loader data to settle');
        listingCache.write('k1', '/c/a?x=1', settled);
        writeListingLoadMore('k1', 'v', { items: [hit('z')], nextOffset: 3 });
        const { rerender } = renderHook(() => useListingLoaderCache(settled));
        locationKey = 'k2';
        locationSearch = '?x=1&panel=open';
        rerender();
        expect(readListingLoadMore('k2', 'v')?.items.map((h) => h.productId)).toEqual(['z']);
    });

    it('never moves the entry of another listing onto the history entry that now shows different data (Back)', async () => {
        // A -> B by link, then Back to A: the same route stays mounted and receives A's cached data.
        const listingA = await settleLoaderData(makeData());
        const listingB = await settleLoaderData({
            ...makeData(),
            searchResultCritical: { hits: [hit('other')], total: 1 } as ShopperSearch.schemas['ProductSearchResult'],
        });
        if (!listingA || !listingB) throw new Error('expected loader data to settle');
        listingCache.write('k2', '/c/a?x=2', listingB);
        locationKey = 'k2';
        locationSearch = '?x=2';
        const { rerender } = renderHook((props: { data: typeof listingA }) => useListingLoaderCache(props.data), {
            initialProps: { data: listingB },
        });
        locationKey = 'k1';
        locationSearch = '?x=1';
        rerender({ data: listingA });
        expect(listingCache.read('k1', '/c/a?x=1')).toBeNull();
        expect(listingCache.read('k2', '/c/a?x=2')).toBe(listingB);
    });

    it('keeps earlier listings cached while walking forward, so Back through them keeps hitting', async () => {
        const listingA = await settleLoaderData(makeData());
        const listingB = await settleLoaderData({
            ...makeData(),
            searchResultCritical: { hits: [hit('other')], total: 1 } as ShopperSearch.schemas['ProductSearchResult'],
        });
        if (!listingA || !listingB) throw new Error('expected loader data to settle');
        listingCache.write('k1', '/c/a?x=1', listingA);
        listingCache.write('k2', '/c/a?x=2', listingB);
        locationKey = 'k2';
        locationSearch = '?x=2';
        const { rerender } = renderHook((props: { data: typeof listingA }) => useListingLoaderCache(props.data), {
            initialProps: { data: listingB },
        });
        locationKey = 'k1';
        locationSearch = '?x=1';
        rerender({ data: listingA });
        expect(listingCache.read('k1', '/c/a?x=1')).toBe(listingA);
        expect(listingCache.read('k2', '/c/a?x=2')).toBe(listingB);
    });

    it('marks the history entry as on screen so a revalidation goes to the server, and releases it on unmount', async () => {
        const serverLoader = vi.fn().mockResolvedValue('server');
        const run = () =>
            createListingClientLoader<unknown>()({
                request: new Request('https://s.test/c/a?x=1'),
                serverLoader,
            } as never);
        const { unmount } = renderHook(() => useListingLoaderCache(makeData()));
        await flush();
        await expect(run()).resolves.toBe('server');
        unmount();
        await expect(run()).resolves.not.toBe('server');
    });

    it('drops a write whose promises settle after the cache was cleared', async () => {
        let resolveDeferred: (value: SearchResult) => void = () => undefined;
        const data = {
            ...makeData(),
            searchResultNonCritical: new Promise<SearchResult>((r) => (resolveDeferred = r)),
        };
        renderHook(() => useListingLoaderCache(data as never));
        listingCache.clear();
        resolveDeferred(result());
        await flush();
        expect(listingCache.read('k1', '/c/a?x=1')).toBeNull();
    });

    describe('when the listing is left before its deferred products have arrived', () => {
        const pendingData = () => {
            let resolveDeferred: (value: SearchResult) => void = () => undefined;
            const data = {
                ...makeData(),
                searchResultNonCritical: new Promise<SearchResult>((resolve) => (resolveDeferred = resolve)),
            };
            return { data, resolveDeferred: (value: SearchResult) => resolveDeferred(value) };
        };

        it('still stores the listing once they arrive, so Back to it is served from memory', async () => {
            const { data, resolveDeferred } = pendingData();
            const { unmount } = renderHook(() => useListingLoaderCache(data));
            unmount();
            resolveDeferred(result('b'));
            await flush();
            const cached = listingCache.read('k1', '/c/a?x=1') as typeof data;
            expect(nonCriticalIds(cached)).toEqual(['b']);
        });

        it('does not store it when the cache was cleared after the user left', async () => {
            const { data, resolveDeferred } = pendingData();
            const { unmount } = renderHook(() => useListingLoaderCache(data));
            unmount();
            listingCache.clear();
            resolveDeferred(result('b'));
            await flush();
            expect(listingCache.read('k1', '/c/a?x=1')).toBeNull();
        });

        it('does not let slower, replaced loader data overwrite the newer data of the same history entry', async () => {
            const older = pendingData();
            const newer = {
                searchResultCritical: result('n'),
                searchResultNonCritical: Promise.resolve(result('m')),
            };
            const { rerender } = renderHook(({ data }) => useListingLoaderCache(data), {
                initialProps: { data: older.data },
            });
            rerender({ data: newer as never });
            await flush();
            older.resolveDeferred(result('old'));
            await flush();
            const cached = listingCache.read('k1', '/c/a?x=1') as typeof older.data;
            expect(nonCriticalIds(cached)).toEqual(['m']);
        });

        it('does not store it under the old history key when it was re-keyed first', async () => {
            const { data, resolveDeferred } = pendingData();
            const { rerender } = renderHook(() => useListingLoaderCache(data));
            locationKey = 'k2';
            rerender();
            resolveDeferred(result('b'));
            await flush();
            expect(listingCache.read('k1', '/c/a?x=1')).toBeNull();
            expect(listingCache.read('k2', '/c/a?x=1')).not.toBeNull();
        });
    });

    it('does not cache loader data whose promises reject', async () => {
        const rejected = Promise.reject(new Error('x'));
        rejected.catch(() => undefined);
        renderHook(() => useListingLoaderCache({ ...makeData(), searchResultNonCritical: rejected as never }));
        await flush();
        expect(listingCache.read('k1', '/c/a?x=1')).toBeNull();
    });

    it('keeps the source entry when the shown listing is re-keyed by a push', async () => {
        const settled = await settleLoaderData(makeData());
        if (!settled) throw new Error('expected loader data to settle');
        listingCache.write('k1', '/c/a?x=1', settled);
        const { rerender } = renderHook(() => useListingLoaderCache(settled));
        locationKey = 'k2';
        locationSearch = '?x=1&panel=open';
        rerender();
        expect(listingCache.read('k1', '/c/a?x=1')).toBe(settled);
    });

    it('moves the entry (instead of copying it) when the history entry was replaced, so it cannot crowd out other listings', async () => {
        const settled = await settleLoaderData(makeData());
        if (!settled) throw new Error('expected loader data to settle');
        listingCache.write('k1', '/c/a?x=1', settled);
        const { rerender } = renderHook(() => useListingLoaderCache(settled));
        navigationType = 'REPLACE';
        locationKey = 'k2';
        locationSearch = '?x=1&panel=open';
        rerender();
        expect(listingCache.read('k2', '/c/a?x=1&panel=open')).toBe(settled);
        expect(listingCache.read('k1', '/c/a?x=1')).toBeNull();
    });

    it('still caches the listing under the new key when it was re-keyed before its own write could happen', async () => {
        const data = makeData();
        const { rerender } = renderHook(() => useListingLoaderCache(data));

        // Filter panel toggled while the deferred products are still streaming: nothing was cached for k1 yet,
        // so there is nothing to carry - the data must be settled and written for k2 instead.
        locationKey = 'k2';
        locationSearch = '?x=1&panel=open';
        rerender();
        await flush();

        expect(listingCache.read('k2', '/c/a?x=1&panel=open')).not.toBeNull();
    });

    it('settles and writes again under the new key when the entry to carry was evicted meanwhile', async () => {
        const data = makeData();
        const { rerender } = renderHook(() => useListingLoaderCache(data));
        await flush();
        // Other listings push the entry of k1 out of the cache.
        for (let i = 0; i < 5; i++) listingCache.write(`other${i}`, '/c/other', { i });
        expect(listingCache.read('k1', '/c/a?x=1')).toBeNull();

        locationKey = 'k2';
        locationSearch = '?x=1&panel=open';
        rerender();
        await flush();

        expect(listingCache.read('k2', '/c/a?x=1&panel=open')).not.toBeNull();
    });

    it('ages a fallback write from when the data arrived, not from the write', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const data = makeData();
            const { rerender } = renderHook(() => useListingLoaderCache(data));
            await flush();
            for (let i = 0; i < 5; i++) listingCache.write(`other${i}`, '/c/other', { i });

            // Re-keyed 14 minutes after the data arrived, with its entry gone: written again, but not as new.
            vi.setSystemTime(Date.now() + LISTING_CACHE_TTL_MS - 60_000);
            locationKey = 'k2';
            locationSearch = '?x=1&panel=open';
            rerender();
            await flush();
            expect(listingCache.read('k2', '/c/a?x=1&panel=open')).not.toBeNull();

            vi.setSystemTime(Date.now() + 120_000);
            expect(listingCache.read('k2', '/c/a?x=1&panel=open')).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not write old loader data again under the new key after the cookies changed without a cache clear', async () => {
        const data = makeData();
        const { rerender } = renderHook(() => useListingLoaderCache(data));
        await flush();
        expect(listingCache.read('k1', '/c/a?x=1')).not.toBeNull();

        // The session flipped to guest on some request (no ambient mutation, so nothing cleared the cache).
        document.cookie = '__sfdc_usertype_site=guest';
        try {
            locationKey = 'k2';
            locationSearch = '?x=1&panel=open';
            rerender();
            await flush();
            expect(listingCache.read('k2', '/c/a?x=1&panel=open')).toBeNull();
        } finally {
            document.cookie = '__sfdc_usertype_site=; max-age=0';
        }
    });

    it('does not renew the age of the data when the same loader data is re-keyed', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const data = makeData();
            const { rerender } = renderHook(() => useListingLoaderCache(data));
            await flush();
            expect(listingCache.read('k1', '/c/a?x=1')).not.toBeNull();

            // Filter panel toggled 14 minutes later: new history entry, same loader data.
            vi.setSystemTime(Date.now() + LISTING_CACHE_TTL_MS - 60_000);
            locationKey = 'k2';
            locationSearch = '?x=1&panel=open';
            rerender();
            await flush();
            expect(listingCache.read('k2', '/c/a?x=1&panel=open')).not.toBeNull();

            vi.setSystemTime(Date.now() + 120_000);
            expect(listingCache.read('k2', '/c/a?x=1&panel=open')).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('never re-stamps old loader data as fresh after the cache was cleared, when the listing is re-keyed', async () => {
        const data = makeData();
        const { rerender } = renderHook(() => useListingLoaderCache(data));
        await flush();

        // Another tab logged in: this tab's cache was cleared, but the data on screen is still the old one.
        listingCache.clear();
        navigationType = 'REPLACE';
        locationKey = 'k2';
        locationSearch = '?x=1&panel=open';
        rerender();
        await flush();

        expect(listingCache.read('k2', '/c/a?x=1&panel=open')).toBeNull();
    });

    it('never re-stamps loader data older than the TTL as fresh when the listing is re-keyed', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const data = makeData();
            const { rerender } = renderHook(() => useListingLoaderCache(data));
            await flush();

            vi.setSystemTime(Date.now() + LISTING_CACHE_TTL_MS + 1000);
            locationKey = 'k2';
            locationSearch = '?x=1&panel=open';
            rerender();
            await flush();

            expect(listingCache.read('k2', '/c/a?x=1&panel=open')).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not carry an entry that was not written for the loader data on screen (revalidated meanwhile)', async () => {
        listingCache.write('k1', '/c/a?x=1', { superseded: true });
        let resolveDeferred: (value: SearchResult) => void = () => undefined;
        const data = {
            ...makeData(),
            searchResultNonCritical: new Promise<SearchResult>((resolve) => (resolveDeferred = resolve)),
        };
        const { rerender } = renderHook(() => useListingLoaderCache(data));
        locationKey = 'k2';
        locationSearch = '?x=1&panel=open';
        rerender();
        expect(listingCache.read('k2', '/c/a?x=1&panel=open')).toBeNull();

        resolveDeferred(result('b'));
        await flush();
        const cached = listingCache.read('k2', '/c/a?x=1&panel=open') as ReturnType<typeof makeData>;
        expect(nonCriticalIds(cached)).toEqual(['b']);
    });
});
