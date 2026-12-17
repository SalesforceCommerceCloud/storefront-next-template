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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShopperSearch } from '@/scapi';
import {
    createListingClientLoader,
    LISTING_CACHE_MAX_ENTRIES,
    LISTING_CACHE_TTL_MS,
    listingActiveEntry,
    listingCache,
    readListingLoadMore,
    writeListingLoadMore,
} from './listing-loader-cache';

type Hit = ShopperSearch.schemas['ProductSearchHit'];
const hit = (productId: string) => ({ productId }) as Hit;

const dropCookie = (name: string) => {
    document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
};

describe('listing cache', () => {
    beforeEach(() => {
        listingCache.clear();
        listingActiveEntry.set(null);
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        document.cookie = '__sfdc_usertype_site=guest; path=/';
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        dropCookie('__sfdc_usertype_site');
    });

    it('expires after 5 minutes and keeps the five most recent listings', () => {
        expect(LISTING_CACHE_TTL_MS).toBe(5 * 60_000);
        listingCache.write('k0', '/c', { i: 0 });
        vi.advanceTimersByTime(LISTING_CACHE_TTL_MS);
        expect(listingCache.read('k0', '/c')).toEqual({ i: 0 });
        vi.advanceTimersByTime(1);
        expect(listingCache.read('k0', '/c')).toBeNull();

        for (let i = 0; i <= LISTING_CACHE_MAX_ENTRIES; i++) listingCache.write(`k${i}`, '/c', { i });
        expect(listingCache.read('k0', '/c')).toBeNull();
        expect(listingCache.read(`k${LISTING_CACHE_MAX_ENTRIES}`, '/c')).not.toBeNull();
    });

    it('rejects entries written under a different user-type hint (login/logout in between)', () => {
        listingCache.write('k1', '/c/a', { v: 1 });
        document.cookie = '__sfdc_usertype_site=registered; path=/';
        expect(listingCache.read('k1', '/c/a')).toBeNull();
    });

    it.each([
        ['currency', 'currency_site=GBP'],
        ['shopper context revision', '__sfdc_context_rev_site=abc'],
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        ['selected store', 'selectedStoreInfo_site=%7B%22id%22%3A%22s1%22%7D'],
    ])('rejects entries written under a different %s cookie (changed in another tab)', (_label, cookie) => {
        const name = cookie.replace(/=.*/, '');
        document.cookie = `${name}=old; path=/`;
        listingCache.write('k1', '/c/a', { v: 1 });
        document.cookie = `${cookie}; path=/`;
        expect(listingCache.read('k1', '/c/a')).toBeNull();
        dropCookie(name);
    });

    it('ignores cookies that change during normal browsing (e.g. the basket hint)', () => {
        listingCache.write('k1', '/c/a', { v: 1 });
        document.cookie = '__sfdc_basket_site=3; path=/';
        expect(listingCache.read('k1', '/c/a')).toEqual({ v: 1 });
        dropCookie('__sfdc_basket_site');
    });

    describe('load-more products', () => {
        const items = (...ids: string[]) => ids.map(hit);
        const productIds = (value: ReturnType<typeof readListingLoadMore>) => value?.items.map((h) => h.productId);

        it('are stored with the first-page entry and read back with their offset', () => {
            listingCache.write('k1', '/c/a', { v: 1 });
            writeListingLoadMore('k1', 'v1', { items: items('p1', 'p2'), nextOffset: 26 });
            const restored = readListingLoadMore('k1', 'v1');
            expect(productIds(restored)).toEqual(['p1', 'p2']);
            expect(restored?.nextOffset).toBe(26);
            expect(listingCache.read('k1', '/c/a')).toEqual({ v: 1 });
        });

        it('are not readable without a first page, and join it once it is cached (loaded while it streamed in)', () => {
            writeListingLoadMore('k1', 'v1', { items: items('p1'), nextOffset: 25 });
            expect(readListingLoadMore('k1', 'v1')).toBeNull();
            listingCache.write('k1', '/c/a', { v: 1 });
            expect(productIds(readListingLoadMore('k1', 'v1'))).toEqual(['p1']);
        });

        it('are removed when the list is empty', () => {
            listingCache.write('k1', '/c/a', { v: 1 });
            writeListingLoadMore('k1', 'v1', { items: items('p1'), nextOffset: 25 });
            writeListingLoadMore('k1', 'v1', { items: [], nextOffset: 24 });
            expect(readListingLoadMore('k1', 'v1')).toBeNull();
        });

        it('are rejected for a different validity token, and after the TTL or a cookie change', () => {
            listingCache.write('k1', '/c/a', { v: 1 });
            writeListingLoadMore('k1', 'v1', { items: items('p1'), nextOffset: 25 });
            expect(readListingLoadMore('k1', 'other')).toBeNull();

            writeListingLoadMore('k1', 'v1', { items: items('p1'), nextOffset: 25 });
            document.cookie = '__sfdc_usertype_site=registered; path=/';
            expect(readListingLoadMore('k1', 'v1')).toBeNull();
        });

        it('leave with the first page of the listing that gets evicted', () => {
            listingCache.write('k0', '/c/a', { v: 0 });
            writeListingLoadMore('k0', 'v0', { items: items('a1'), nextOffset: 25 });
            for (let i = 1; i <= LISTING_CACHE_MAX_ENTRIES; i++) listingCache.write(`k${i}`, '/c/x', { i });
            expect(readListingLoadMore('k0', 'v0')).toBeNull();
        });
    });
});

describe('createListingClientLoader', () => {
    it('answers Back/Forward arrivals from the listing cache and calls the server loader otherwise', async () => {
        const serverLoader = vi.fn().mockResolvedValue({ v: 0 });
        const run = () =>
            createListingClientLoader<{ v: number }>()({
                request: new Request('https://shop.test/c/a?x=1'),
                serverLoader,
            } as never);
        listingCache.clear();
        listingActiveEntry.set(null);
        window.history.replaceState({ key: 'k1', idx: 1 }, '', '/c/a?x=1');

        await expect(run()).resolves.toEqual({ v: 0 });
        expect(serverLoader).toHaveBeenCalledTimes(1);

        listingCache.write('k1', '/c/a?x=1', { v: 9 });
        await expect(run()).resolves.toEqual({ v: 9 });
        expect(serverLoader).toHaveBeenCalledTimes(1);
    });
});
