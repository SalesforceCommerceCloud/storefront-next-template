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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocation } from 'react-router';
import { listingCache, readListingLoadMore, writeListingLoadMore } from '@/lib/product/listing-loader-cache';
import { useHistoryLoadMore } from './use-history-load-more';

vi.mock('react-router', () => ({
    useLocation: vi.fn(),
}));

let locationKey: string;

const hits = (...ids: string[]) => ids.map((productId) => ({ productId })) as never;

beforeEach(() => {
    listingCache.clear();
    locationKey = 'k1';
    // Load-more products are only kept alongside the first page of their history entry.
    listingCache.write('k1', '/c/womens', { firstPage: true });
    vi.mocked(useLocation).mockImplementation(() => ({ key: locationKey }) as never);
});

afterEach(() => vi.clearAllMocks());

describe('useHistoryLoadMore', () => {
    it('has nothing restored when no products were saved for the history entry', () => {
        const { result } = renderHook(() => useHistoryLoadMore('v1'));

        expect(result.current.restored).toBeNull();
        expect(result.current.read()).toBeNull();
    });

    it('restores the products saved for the history entry once, on mount', () => {
        writeListingLoadMore('k1', 'v1', { items: hits('p1', 'p2'), nextOffset: 26 });

        const { result, rerender } = renderHook(() => useHistoryLoadMore('v1'));
        expect(result.current.restored?.items).toHaveLength(2);
        expect(result.current.restored?.nextOffset).toBe(26);

        writeListingLoadMore('k1', 'v1', { items: hits('p1'), nextOffset: 25 });
        rerender();
        expect(result.current.restored?.items).toHaveLength(2);
    });

    it('does not restore products saved under a different validity or history entry', () => {
        writeListingLoadMore('k1', 'v1', { items: hits('p1'), nextOffset: 25 });

        expect(renderHook(() => useHistoryLoadMore('v2')).result.current.restored).toBeNull();

        locationKey = 'k2';
        expect(renderHook(() => useHistoryLoadMore('v1')).result.current.restored).toBeNull();
    });

    it('saves the accumulated list for the history entry', () => {
        const { result } = renderHook(() => useHistoryLoadMore('v1'));

        act(() => result.current.save(hits('p1', 'p2'), 26));

        expect(readListingLoadMore('k1', 'v1')).toEqual({ items: hits('p1', 'p2'), nextOffset: 26 });
        expect(result.current.read()?.items).toHaveLength(2);
    });

    it('reads and saves under the current history entry and validity', () => {
        listingCache.write('k2', '/c/mens', { firstPage: true });
        const { result, rerender } = renderHook(({ validity }) => useHistoryLoadMore(validity), {
            initialProps: { validity: 'v1' },
        });

        locationKey = 'k2';
        rerender({ validity: 'v2' });
        act(() => result.current.save(hits('m1'), 25));

        expect(readListingLoadMore('k2', 'v2')?.items).toHaveLength(1);
        expect(readListingLoadMore('k1', 'v1')).toBeNull();
        expect(result.current.read()?.items).toHaveLength(1);
    });

    it('does not save a list that was started before the cache was cleared', () => {
        const { result } = renderHook(() => useHistoryLoadMore('v1'));

        // An ambient change (login, currency, ...) clears the cache; the list on screen was loaded before it.
        listingCache.clear();
        listingCache.write('k1', '/c/womens', { firstPage: true });
        act(() => result.current.save(hits('p1'), 25));

        expect(readListingLoadMore('k1', 'v1')).toBeNull();
    });

    it('saves again once a new list was started after the cache was cleared', () => {
        const { result } = renderHook(() => useHistoryLoadMore('v1'));

        listingCache.clear();
        listingCache.write('k1', '/c/womens', { firstPage: true });
        act(() => result.current.startList());
        act(() => result.current.save(hits('p1'), 25));

        expect(readListingLoadMore('k1', 'v1')?.items).toHaveLength(1);
    });
});
