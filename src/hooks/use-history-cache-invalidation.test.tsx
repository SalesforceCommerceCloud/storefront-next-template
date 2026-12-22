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
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resourceRoutes, routes } from '@/route-paths';
import { listingCache, readListingLoadMore, writeListingLoadMore } from '@/lib/product/listing-loader-cache';
import { HISTORY_CACHE_CHANNEL, useHistoryCacheInvalidation } from './use-history-cache-invalidation';

let navigation: { state: string; formAction?: string } = { state: 'idle' };
let fetchers: { state: string; formAction?: string }[] = [];
vi.mock('react-router', () => ({
    useNavigation: () => navigation,
    useFetchers: () => fetchers,
}));

const seed = () => {
    listingCache.write('k1', '/c', { v: 1 });
    writeListingLoadMore('k1', 'v', { items: [{ productId: 'a' } as never], nextOffset: 2 });
};
const survives = () => readListingLoadMore('k1', 'v') !== null && listingCache.read('k1', '/c') !== null;

describe('useHistoryCacheInvalidation', () => {
    beforeEach(() => {
        listingCache.clear();
        navigation = { state: 'idle' };
        fetchers = [];
    });

    it('keeps the cache while idle', () => {
        seed();
        renderHook(() => useHistoryCacheInvalidation());
        expect(survives()).toBe(true);
    });

    it.each([
        ['logout navigation', () => (navigation = { state: 'submitting', formAction: routes.logout })],
        ['login navigation', () => (navigation = { state: 'submitting', formAction: routes.login })],
        ['currency fetcher', () => (fetchers = [{ state: 'submitting', formAction: resourceRoutes.setSiteContext }])],
        [
            'shopper-context fetcher',
            () => (fetchers = [{ state: 'submitting', formAction: resourceRoutes.updateShopperContext }]),
        ],
    ])('clears the cache when a %s is submitted', (_name, arrange) => {
        seed();
        arrange();
        renderHook(() => useHistoryCacheInvalidation());
        expect(readListingLoadMore('k1', 'v')).toBeNull();
        expect(listingCache.read('k1', '/c')).toBeNull();
    });

    it('ignores unrelated submissions', () => {
        seed();
        navigation = { state: 'submitting', formAction: '/action/add-to-cart' };
        fetchers = [{ state: 'submitting', formAction: '/action/wishlist' }, { state: 'idle' }];
        renderHook(() => useHistoryCacheInvalidation());
        expect(survives()).toBe(true);
    });

    it('clears again once the submission has finished, so nothing fetched while it was pending survives', () => {
        navigation = { state: 'submitting', formAction: routes.login };
        const { rerender } = renderHook(() => useHistoryCacheInvalidation());
        // A listing loaded while the login was still in flight (stamped with the old session)...
        seed();
        navigation = { state: 'idle' };
        rerender();
        expect(survives()).toBe(false);
    });

    it('clears when the action is done (the revalidation starts), but not again when the revalidated page lands', () => {
        navigation = { state: 'submitting', formAction: resourceRoutes.setSiteContext };
        const { rerender } = renderHook(() => useHistoryCacheInvalidation());

        // Action finished, cookies are set: whatever was cached until now belongs to the old context.
        seed();
        navigation = { state: 'loading', formAction: resourceRoutes.setSiteContext };
        rerender();
        expect(survives()).toBe(false);

        // The revalidated listing is cached under the new context; the submission ending must not wipe it.
        seed();
        navigation = { state: 'idle' };
        rerender();
        expect(survives()).toBe(true);
    });

    it('does not clear on the first idle render', () => {
        seed();
        const { rerender } = renderHook(() => useHistoryCacheInvalidation());
        rerender();
        expect(survives()).toBe(true);
    });

    describe('other tabs', () => {
        it('tells the other tabs when an ambient mutation is submitted', async () => {
            const otherTab = new BroadcastChannel(HISTORY_CACHE_CHANNEL);
            const received = vi.fn();
            otherTab.onmessage = received;
            navigation = { state: 'submitting', formAction: routes.login };
            renderHook(() => useHistoryCacheInvalidation());
            await waitFor(() => expect(received).toHaveBeenCalledTimes(1));
            otherTab.close();
        });

        it('says nothing for unrelated submissions', async () => {
            const otherTab = new BroadcastChannel(HISTORY_CACHE_CHANNEL);
            const received = vi.fn();
            otherTab.onmessage = received;
            navigation = { state: 'submitting', formAction: '/action/add-to-cart' };
            renderHook(() => useHistoryCacheInvalidation());
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(received).not.toHaveBeenCalled();
            otherTab.close();
        });

        it('clears the cache when another tab announces an ambient mutation', async () => {
            seed();
            renderHook(() => useHistoryCacheInvalidation());
            const otherTab = new BroadcastChannel(HISTORY_CACHE_CHANNEL);
            otherTab.postMessage('clear');
            await waitFor(() => expect(survives()).toBe(false));
            expect(listingCache.read('k1', '/c')).toBeNull();
            otherTab.close();
        });

        it('stops listening once unmounted', async () => {
            seed();
            const { unmount } = renderHook(() => useHistoryCacheInvalidation());
            unmount();
            const otherTab = new BroadcastChannel(HISTORY_CACHE_CHANNEL);
            otherTab.postMessage('clear');
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(survives()).toBe(true);
            otherTab.close();
        });

        it('works where BroadcastChannel does not exist', () => {
            vi.stubGlobal('BroadcastChannel', undefined);
            seed();
            navigation = { state: 'submitting', formAction: routes.logout };
            renderHook(() => useHistoryCacheInvalidation());
            expect(listingCache.read('k1', '/c')).toBeNull();
            vi.unstubAllGlobals();
        });
    });
});
