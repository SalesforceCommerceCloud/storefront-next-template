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
import { StrictMode, type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFetcher, useLocation } from 'react-router';
import { resourceRoutes } from '@/route-paths';
import { minWidthQuery } from '@/lib/theme/breakpoints';
import { listingCache, readListingLoadMore, writeListingLoadMore } from '@/lib/product/listing-loader-cache';
import { useLoadMoreProducts, type UseLoadMoreProductsOptions } from './use-load-more-products';

vi.mock('react-router', () => ({
    useFetcher: vi.fn(),
    useFormAction: () => '.',
    useLocation: vi.fn(),
}));

type FetcherShape = { state: 'idle' | 'loading'; data: unknown; load: ReturnType<typeof vi.fn> };

let fetcher: FetcherShape;
let locationKey: string;

const setFetcher = (patch: Partial<FetcherShape>) => {
    fetcher = { ...fetcher, ...patch };
    vi.mocked(useFetcher).mockReturnValue(fetcher as never);
};

const baseOptions: UseLoadMoreProductsOptions = {
    refine: ['cgid=womens'],
    sort: 'best-matches',
    currency: 'GBP',
    initialCount: 24,
    total: 218,
    batchSize: 24,
    mobileBatchSize: 12,
    maxProducts: 200,
    identity: 'womens-GBP-en-GB',
};

/** What saved load-more products must match: query identity (with no inventory store), first page and total. */
const validityFor = (identity: string, total: number) => `${JSON.stringify([identity, undefined])}|24|0|${total}`;

/** The first page of the listing on history entry `key`: load-more products are only kept alongside it. */
const seedFirstPage = (key = 'k1') => listingCache.write(key, '/c/womens', { firstPage: true });

beforeEach(() => {
    listingCache.clear();
    locationKey = 'k1';
    seedFirstPage();
    fetcher = { state: 'idle', data: undefined, load: vi.fn() };
    vi.mocked(useFetcher).mockReturnValue(fetcher as never);
    vi.mocked(useLocation).mockImplementation(() => ({ key: locationKey }) as never);
});

afterEach(() => vi.clearAllMocks());

describe('useLoadMoreProducts', () => {
    describe('mobile batch size', () => {
        const originalMatchMedia = globalThis.matchMedia;
        afterEach(() => {
            globalThis.matchMedia = originalMatchMedia;
        });

        function mockMatchMedia(matches: boolean) {
            const matchMedia = vi.fn((query: string) => ({
                matches,
                media: query,
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            }));
            globalThis.matchMedia = matchMedia as unknown as typeof globalThis.matchMedia;
            return matchMedia;
        }

        it('treats viewports below the theme `md` breakpoint as mobile', () => {
            const matchMedia = mockMatchMedia(true);
            const { result } = renderHook(() => useLoadMoreProducts(baseOptions));

            expect(matchMedia).toHaveBeenCalledWith(`not all and ${minWidthQuery('md')}`);
            act(() => result.current.loadMore());
            const params = new URLSearchParams((fetcher.load.mock.calls[0][0] as string).split('?')[1]);
            expect(params.get('limit')).toBe('12');
        });

        it('uses the regular batch size at or above the theme `md` breakpoint', () => {
            mockMatchMedia(false);
            const { result } = renderHook(() => useLoadMoreProducts(baseOptions));

            act(() => result.current.loadMore());
            const params = new URLSearchParams((fetcher.load.mock.calls[0][0] as string).split('?')[1]);
            expect(params.get('limit')).toBe('24');
        });
    });

    it('reports loaded/total/hasMore from the initial page', () => {
        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));
        expect(result.current.loadedCount).toBe(24);
        expect(result.current.total).toBe(218);
        expect(result.current.hasMore).toBe(true);
        expect(result.current.appended).toHaveLength(0);
    });

    it('requests the next offset window with sort/currency/refine', () => {
        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));
        act(() => result.current.loadMore());

        expect(fetcher.load).toHaveBeenCalledTimes(1);
        const url = fetcher.load.mock.calls[0][0] as string;
        expect(url.startsWith(`${resourceRoutes.categoryProducts}?`)).toBe(true);
        const params = new URLSearchParams(url.split('?')[1]);
        expect(params.get('offset')).toBe('24');
        expect(params.get('limit')).toBe('24');
        expect(params.get('sort')).toBe('best-matches');
        expect(params.get('currency')).toBe('GBP');
        expect(params.getAll('refine')).toEqual(['cgid=womens']);
    });

    it('does not fetch while a request is already in flight', () => {
        setFetcher({ state: 'loading' });
        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));
        expect(result.current.isLoading).toBe(true);
        act(() => result.current.loadMore());
        expect(fetcher.load).not.toHaveBeenCalled();
    });

    it('appends a settled batch and advances the offset', () => {
        setFetcher({
            state: 'idle',
            data: { hits: [{ productId: 'p25' }, { productId: 'p26' }], total: 218, offset: 24, limit: 24 },
        });
        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));

        expect(result.current.appended).toHaveLength(2);
        expect(result.current.loadedCount).toBe(26);

        act(() => result.current.loadMore());
        const params = new URLSearchParams((fetcher.load.mock.calls[0][0] as string).split('?')[1]);
        expect(params.get('offset')).toBe('26');
    });

    it('advances past products hidden from search results in the batch', () => {
        setFetcher({
            state: 'idle',
            data: {
                hits: [{ productId: 'p25' }, { productId: 'p27' }],
                total: 218,
                offset: 24,
                limit: 3,
                returnedCount: 3,
            },
        });
        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));

        expect(result.current.appended).toHaveLength(2);

        act(() => result.current.loadMore());
        const params = new URLSearchParams((fetcher.load.mock.calls[0][0] as string).split('?')[1]);
        expect(params.get('offset')).toBe('27');
    });

    it('advances past a batch whose products were all hidden from search results', () => {
        setFetcher({
            state: 'idle',
            data: { hits: [], total: 218, offset: 24, limit: 24, returnedCount: 24 },
        });
        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));

        expect(result.current.appended).toHaveLength(0);

        act(() => result.current.loadMore());
        const params = new URLSearchParams((fetcher.load.mock.calls[0][0] as string).split('?')[1]);
        expect(params.get('offset')).toBe('48');
    });

    it('stops offering more once the windows reach the total, even when hidden products kept the count below it', () => {
        setFetcher({
            state: 'idle',
            data: { hits: [{ productId: 'p25' }], total: 30, offset: 24, limit: 24, returnedCount: 6 },
        });
        const { result } = renderHook(() => useLoadMoreProducts({ ...baseOptions, total: 30 }));

        expect(result.current.loadedCount).toBe(25);
        expect(result.current.hasMore).toBe(false);
        act(() => result.current.loadMore());
        expect(fetcher.load).not.toHaveBeenCalled();
    });

    it('reports a successful shopper-initiated batch', () => {
        const onLoad = vi.fn();
        const { result, rerender } = renderHook(() => useLoadMoreProducts({ ...baseOptions, onLoad }));

        act(() => result.current.loadMore());
        act(() => setFetcher({ state: 'loading' }));
        rerender();
        expect(onLoad).not.toHaveBeenCalled();

        act(() =>
            setFetcher({
                state: 'idle',
                data: { hits: [{ productId: 'p25' }], total: 218, offset: 24, limit: 24 },
            })
        );
        rerender();

        expect(onLoad).toHaveBeenCalledWith({
            hits: [{ productId: 'p25' }],
            total: 218,
            offset: 24,
            limit: 24,
        });
    });

    it('does not report a later non-shopper result after a failed load', () => {
        const onLoad = vi.fn();
        const { result, rerender } = renderHook(() => useLoadMoreProducts({ ...baseOptions, onLoad }));

        act(() => result.current.loadMore());
        act(() => setFetcher({ state: 'idle', data: 'Internal Error' }));
        rerender();
        act(() =>
            setFetcher({
                state: 'idle',
                data: { hits: [{ productId: 'p25' }], total: 218, offset: 24, limit: 24 },
            })
        );
        rerender();

        expect(onLoad).not.toHaveBeenCalled();
    });

    it('reports only products appended after de-duplication', () => {
        const onLoad = vi.fn();
        const { result, rerender } = renderHook(() => useLoadMoreProducts({ ...baseOptions, onLoad }));

        act(() => result.current.loadMore());
        act(() =>
            setFetcher({
                data: { hits: [{ productId: 'p25' }], total: 218, offset: 24, limit: 24 },
            })
        );
        rerender();

        act(() => result.current.loadMore());
        act(() =>
            setFetcher({
                data: {
                    hits: [{ productId: 'p25' }, { productId: 'p26' }],
                    total: 218,
                    offset: 25,
                    limit: 24,
                },
            })
        );
        rerender();

        expect(onLoad).toHaveBeenLastCalledWith({
            hits: [{ productId: 'p26' }],
            total: 218,
            offset: 25,
            limit: 24,
        });
    });

    it('de-duplicates by product id across batches', () => {
        const { result, rerender } = renderHook(() => useLoadMoreProducts(baseOptions));

        act(() => setFetcher({ data: { hits: [{ productId: 'p25' }], total: 218, offset: 24, limit: 24 } }));
        rerender();
        expect(result.current.appended).toHaveLength(1);

        // A subsequent batch that overlaps p25 should not double-render it.
        act(() =>
            setFetcher({
                data: { hits: [{ productId: 'p25' }, { productId: 'p26' }], total: 218, offset: 24, limit: 24 },
            })
        );
        rerender();
        expect(result.current.appended.map((h) => h.productId)).toEqual(['p25', 'p26']);
    });

    it('resets accumulation when the query identity changes', () => {
        setFetcher({ data: { hits: [{ productId: 'p25' }], total: 218, offset: 24, limit: 24 } });
        const { result, rerender } = renderHook((props: UseLoadMoreProductsOptions) => useLoadMoreProducts(props), {
            initialProps: baseOptions,
        });
        expect(result.current.appended).toHaveLength(1);

        rerender({ ...baseOptions, identity: 'mens-GBP-en-GB', total: 40 });
        expect(result.current.appended).toHaveLength(0);
        expect(result.current.total).toBe(40);
    });

    it('never surfaces NaN when initialCount or total is non-finite', () => {
        const { result } = renderHook(() =>
            useLoadMoreProducts({ ...baseOptions, initialCount: Number.NaN, total: Number.NaN })
        );
        expect(Number.isFinite(result.current.loadedCount)).toBe(true);
        expect(Number.isFinite(result.current.total)).toBe(true);
        expect(result.current.hasMore).toBe(false);
    });

    describe('stale response guard', () => {
        const mens = { ...baseOptions, identity: 'mens-GBP-en-GB', refine: ['cgid=mens'], total: 40 };
        const render = () =>
            renderHook((props: UseLoadMoreProductsOptions) => useLoadMoreProducts(props), {
                initialProps: baseOptions,
            });

        it('drops a delayed batch requested for a query the shopper has already left', () => {
            const { result, rerender } = render();
            act(() => result.current.loadMore());
            expect(fetcher.load).toHaveBeenCalledTimes(1);

            // Filter/sort/category changes while the request is in flight.
            rerender(mens);

            // The out-of-order response for the OLD query now settles.
            act(() => setFetcher({ data: { hits: [{ productId: 'stale' }], total: 218, offset: 24, limit: 24 } }));
            rerender(mens);

            expect(result.current.appended).toHaveLength(0);
            expect(result.current.loadedCount).toBe(24);
            expect(result.current.total).toBe(40);
        });

        it('drops a stale batch across rapid A -> B -> A changes', () => {
            const { result, rerender } = render();
            act(() => result.current.loadMore());

            rerender(mens);
            rerender(baseOptions);

            act(() => setFetcher({ data: { hits: [{ productId: 'stale' }], total: 218, offset: 24, limit: 24 } }));
            rerender(baseOptions);

            expect(result.current.appended).toHaveLength(0);
            expect(result.current.loadedCount).toBe(24);
        });

        it('still merges a batch requested for the current query after a change', () => {
            const { result, rerender } = render();
            rerender(mens);
            act(() => result.current.loadMore());
            const params = new URLSearchParams((fetcher.load.mock.calls[0][0] as string).split('?')[1]);
            expect(params.getAll('refine')).toEqual(['cgid=mens']);

            act(() => setFetcher({ data: { hits: [{ productId: 'm25' }], total: 40, offset: 24, limit: 24 } }));
            rerender(mens);

            expect(result.current.appended.map((hit) => hit.productId)).toEqual(['m25']);
            expect(result.current.loadedCount).toBe(25);
        });

        it('does not surface a failure from the previous query as an error on the new one', () => {
            const { result, rerender } = render();
            act(() => result.current.loadMore());
            act(() => setFetcher({ data: 'Internal Error' }));
            rerender(baseOptions);
            expect(result.current.hasError).toBe(true);

            rerender(mens);
            expect(result.current.hasError).toBe(false);
        });
    });

    it('flags an error when the fetcher settles with a non-result payload', () => {
        setFetcher({ state: 'idle', data: 'Internal Error' });
        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));
        expect(result.current.hasError).toBe(true);
        expect(result.current.appended).toHaveLength(0);
    });

    it('stops offering more once the loaded count reaches total', () => {
        const { result } = renderHook(() => useLoadMoreProducts({ ...baseOptions, initialCount: 20, total: 20 }));
        expect(result.current.hasMore).toBe(false);
        expect(result.current.capReached).toBe(false);
        act(() => result.current.loadMore());
        expect(fetcher.load).not.toHaveBeenCalled();
    });

    it('reports capReached and stops loading once the DOM cap is hit with products remaining', () => {
        const { result } = renderHook(() =>
            useLoadMoreProducts({ ...baseOptions, initialCount: 200, total: 553, maxProducts: 200 })
        );
        expect(result.current.capReached).toBe(true);
        expect(result.current.hasMore).toBe(false);
        act(() => result.current.loadMore());
        expect(fetcher.load).not.toHaveBeenCalled();
    });

    it('shrinks the final batch so it lands exactly on the DOM cap', () => {
        // 190 loaded, cap 200, batch 24 → should only request the remaining 10.
        const { result } = renderHook(() =>
            useLoadMoreProducts({ ...baseOptions, initialCount: 190, total: 553, batchSize: 24, maxProducts: 200 })
        );
        act(() => result.current.loadMore());
        const params = new URLSearchParams((fetcher.load.mock.calls[0][0] as string).split('?')[1]);
        expect(params.get('offset')).toBe('190');
        expect(params.get('limit')).toBe('10');
    });

    it('scrolls to top when the query identity changes (filter/sort reset)', () => {
        const scrollTo = vi.fn();
        vi.stubGlobal('scrollTo', scrollTo);
        const { rerender } = renderHook((props: UseLoadMoreProductsOptions) => useLoadMoreProducts(props), {
            initialProps: baseOptions,
        });
        // No scroll on initial mount.
        expect(scrollTo).not.toHaveBeenCalled();
        rerender({ ...baseOptions, identity: 'mens-GBP-en-GB' });
        expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
        vi.unstubAllGlobals();
    });
});

describe('load-more store identity', () => {
    it.each(['store-a', ''])('sends source store %j with every load-more window', (inventoryStore) => {
        const { result } = renderHook(() => useLoadMoreProducts({ ...baseOptions, inventoryStore }));
        act(() => result.current.loadMore());
        expect(fetcher.load).toHaveBeenCalledTimes(1);
        for (const [url] of fetcher.load.mock.calls) {
            expect(new URL(url, 'https://shop.example.com').searchParams.get('inventoryStore')).toBe(inventoryStore);
        }
    });

    it('discards a late old-store window after selection changes and accepts the new store window', () => {
        const { result, rerender } = renderHook((props: UseLoadMoreProductsOptions) => useLoadMoreProducts(props), {
            initialProps: { ...baseOptions, inventoryStore: 'store-a' },
        });
        act(() => result.current.loadMore());
        setFetcher({
            data: { inventoryStore: 'store-a', hits: [{ productId: 'old-sku' }], offset: 24, limit: 24, total: 218 },
        });
        rerender({ ...baseOptions, inventoryStore: 'store-b' });
        expect(result.current.appended).toEqual([]);
        expect(result.current.hasError).toBe(false);
        act(() => result.current.loadMore());
        setFetcher({
            data: { inventoryStore: 'store-b', hits: [{ productId: 'new-sku' }], offset: 24, limit: 24, total: 218 },
        });
        rerender({ ...baseOptions, inventoryStore: 'store-b' });
        expect(result.current.appended.map((hit) => hit.productId)).toEqual(['new-sku']);
    });

    it.each(['store-b', ''])('ignores a rejected old-store window after selection changes to %j', (inventoryStore) => {
        const { result, rerender } = renderHook((props: UseLoadMoreProductsOptions) => useLoadMoreProducts(props), {
            initialProps: { ...baseOptions, inventoryStore: 'store-a' },
        });
        act(() => result.current.loadMore());
        setFetcher({ data: { code: 'STORE_INVENTORY_CHANGED', inventoryStore: 'store-a' } });
        rerender({ ...baseOptions, inventoryStore });
        expect(result.current.appended).toEqual([]);
        expect(result.current.hasError).toBe(false);
        act(() => result.current.loadMore());
        expect(
            new URL(fetcher.load.mock.calls.at(-1)?.[0] ?? '', 'https://shop.example.com').searchParams.get(
                'inventoryStore'
            )
        ).toBe(inventoryStore);
        setFetcher({ data: { code: 'STORE_INVENTORY_CHANGED', inventoryStore } });
        rerender({ ...baseOptions, inventoryStore });
        expect(result.current.hasError).toBe(true);
    });

    it('clears accumulated stock on store clear and ignores the previous store response', () => {
        setFetcher({
            data: { inventoryStore: 'store-a', hits: [{ productId: 'old-sku' }], offset: 24, limit: 24, total: 218 },
        });
        const { result, rerender } = renderHook((props: UseLoadMoreProductsOptions) => useLoadMoreProducts(props), {
            initialProps: { ...baseOptions, inventoryStore: 'store-a' },
        });
        expect(result.current.appended).toHaveLength(1);
        rerender({ ...baseOptions, inventoryStore: '' });
        expect(result.current.appended).toEqual([]);
    });
});

describe('useLoadMoreProducts back-navigation restore', () => {
    const batch = { hits: [{ productId: 'p25' }, { productId: 'p26' }], total: 218, offset: 24, limit: 24 };
    const validity = validityFor(baseOptions.identity, 218);

    /** Loads a batch, then unmounts - what leaving the listing for a product page does. */
    const loadBatchAndLeave = (options: UseLoadMoreProductsOptions = baseOptions) => {
        setFetcher({ data: batch });
        const first = renderHook(() => useLoadMoreProducts(options));
        expect(first.result.current.appended).toHaveLength(2);
        first.unmount();
        // The remounted listing gets a brand-new fetcher without data.
        fetcher = { state: 'idle', data: undefined, load: vi.fn() };
        vi.mocked(useFetcher).mockReturnValue(fetcher as never);
    };

    it('ignores a batch that only repeats products already shown', () => {
        const { result, rerender } = renderHook(() => useLoadMoreProducts(baseOptions));
        act(() => setFetcher({ data: { hits: [{ productId: 'p25' }], total: 218, offset: 24, limit: 24 } }));
        rerender();
        act(() => setFetcher({ data: { hits: [{ productId: 'p25' }], total: 218, offset: 24, limit: 24 } }));
        rerender();

        expect(result.current.appended).toHaveLength(1);
        expect(result.current.firstNewIndex).toBe(0);
    });

    it('restores the loaded products on remount without any request', () => {
        loadBatchAndLeave();

        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));

        expect(result.current.appended.map((h) => h.productId)).toEqual(['p25', 'p26']);
        expect(result.current.loadedCount).toBe(26);
        expect(result.current.firstNewIndex).toBeNull();
        expect(fetcher.load).not.toHaveBeenCalled();
    });

    it('does not report restored products to onLoad', () => {
        loadBatchAndLeave();
        const onLoad = vi.fn();

        renderHook(() => useLoadMoreProducts({ ...baseOptions, onLoad }));

        expect(onLoad).not.toHaveBeenCalled();
    });

    it('keeps the restored products under StrictMode double effects', () => {
        loadBatchAndLeave();

        const wrapper = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;
        const { result } = renderHook(() => useLoadMoreProducts(baseOptions), { wrapper });

        expect(result.current.appended).toHaveLength(2);
        expect(fetcher.load).not.toHaveBeenCalled();
    });

    it('continues loading from the restored offset', () => {
        loadBatchAndLeave();
        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));

        act(() => result.current.loadMore());

        const params = new URLSearchParams((fetcher.load.mock.calls[0][0] as string).split('?')[1]);
        expect(params.get('offset')).toBe('26');
    });

    it('saves the offset after a batch whose products were all hidden, so a restore skips that window', () => {
        setFetcher({ data: batch });
        const first = renderHook(() => useLoadMoreProducts(baseOptions));
        act(() => setFetcher({ data: { hits: [], total: 218, offset: 26, limit: 24, returnedCount: 24 } }));
        first.rerender();
        first.unmount();

        expect(readListingLoadMore('k1', validity)?.nextOffset).toBe(50);

        fetcher = { state: 'idle', data: undefined, load: vi.fn() };
        vi.mocked(useFetcher).mockReturnValue(fetcher as never);
        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));
        act(() => result.current.loadMore());

        const params = new URLSearchParams((fetcher.load.mock.calls[0][0] as string).split('?')[1]);
        expect(params.get('offset')).toBe('50');
    });

    it('does not de-duplicate restored products against a new batch twice', () => {
        loadBatchAndLeave();
        const { result, rerender } = renderHook(() => useLoadMoreProducts(baseOptions));

        act(() => result.current.loadMore());
        act(() =>
            setFetcher({
                data: { hits: [{ productId: 'p26' }, { productId: 'p27' }], total: 218, offset: 26, limit: 24 },
            })
        );
        rerender();

        expect(result.current.appended.map((h) => h.productId)).toEqual(['p25', 'p26', 'p27']);
    });

    it('does not restore into a different history entry (e.g. a page refresh or a new visit)', () => {
        loadBatchAndLeave();
        locationKey = 'k2';

        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));

        expect(result.current.appended).toHaveLength(0);
    });

    it('does not restore when the first page changed since the products were loaded', () => {
        loadBatchAndLeave();

        const { result } = renderHook(() => useLoadMoreProducts({ ...baseOptions, total: 230 }));

        expect(result.current.appended).toHaveLength(0);
    });

    it('does not restore when the query identity differs', () => {
        loadBatchAndLeave();

        const { result } = renderHook(() => useLoadMoreProducts({ ...baseOptions, identity: 'mens-GBP-en-GB' }));

        expect(result.current.appended).toHaveLength(0);
    });

    it('restores the products held for a history entry when it is revisited in place, without scrolling to top', () => {
        const scrollTo = vi.fn();
        vi.stubGlobal('scrollTo', scrollTo);
        seedFirstPage('k2');
        setFetcher({ data: batch });
        const { result, rerender } = renderHook((props: UseLoadMoreProductsOptions) => useLoadMoreProducts(props), {
            initialProps: baseOptions,
        });
        expect(result.current.appended).toHaveLength(2);

        // Change filter (new history entry): fresh first page, scrolls to top.
        locationKey = 'k2';
        rerender({ ...baseOptions, identity: 'mens-GBP-en-GB', total: 40 });
        expect(result.current.appended).toHaveLength(0);
        expect(scrollTo).toHaveBeenCalledTimes(1);

        // Browser back to the first entry: products return from memory, scroll position is left to the router.
        locationKey = 'k1';
        rerender(baseOptions);
        expect(result.current.appended).toHaveLength(2);
        expect(scrollTo).toHaveBeenCalledTimes(1);
        expect(fetcher.load).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
    });

    it('never reads or writes sessionStorage, and ignores a legacy saved depth', () => {
        sessionStorage.setItem('sfnext:loadMore', JSON.stringify({ k1: 100 }));
        const getItem = vi.spyOn(Storage.prototype, 'getItem');
        const setItem = vi.spyOn(Storage.prototype, 'setItem');

        loadBatchAndLeave();
        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));

        expect(result.current.appended).toHaveLength(2);
        expect(fetcher.load).not.toHaveBeenCalled();
        expect(getItem).not.toHaveBeenCalled();
        expect(setItem).not.toHaveBeenCalled();
        getItem.mockRestore();
        setItem.mockRestore();
        sessionStorage.clear();
    });

    it('discards a batch that was requested for a previous query', () => {
        const { result, rerender } = renderHook((props: UseLoadMoreProductsOptions) => useLoadMoreProducts(props), {
            initialProps: baseOptions,
        });
        act(() => result.current.loadMore());

        // Filter changes while the request is in flight, then the old batch arrives.
        locationKey = 'k2';
        rerender({ ...baseOptions, identity: 'mens-GBP-en-GB', total: 40 });
        act(() => setFetcher({ data: batch }));
        rerender({ ...baseOptions, identity: 'mens-GBP-en-GB', total: 40 });

        expect(result.current.appended).toHaveLength(0);
        act(() => result.current.loadMore());
        const params = new URLSearchParams((fetcher.load.mock.calls[1][0] as string).split('?')[1]);
        expect(params.get('offset')).toBe('24');
    });

    it('does not store a batch that was requested before an ambient change (login/logout) cleared the cache', () => {
        const { result, rerender } = renderHook(() => useLoadMoreProducts(baseOptions));
        act(() => result.current.loadMore());

        // The shopper logs in while the guest batch is still in flight; the listing is loaded again meanwhile.
        listingCache.clear();
        seedFirstPage();
        act(() => setFetcher({ data: batch }));
        rerender();

        expect(result.current.appended).toHaveLength(2);
        expect(readListingLoadMore('k1', validity)).toBeNull();
    });

    it('keeps no products without a cached first page to belong to', () => {
        listingCache.clear();
        setFetcher({ data: batch });
        const { result } = renderHook(() => useLoadMoreProducts(baseOptions));

        expect(result.current.appended).toHaveLength(2);
        expect(readListingLoadMore('k1', validity)).toBeNull();
    });

    it('does not store products that were loaded before an ambient change, even when a later batch is fetched after it', () => {
        const { result, rerender } = renderHook(() => useLoadMoreProducts(baseOptions));
        act(() => setFetcher({ data: batch }));
        rerender();
        expect(result.current.appended).toHaveLength(2);

        // Shopper context changes: the cache is cleared and the same listing is loaded again, but the products
        // already on screen (priced for the old context) stay mounted.
        listingCache.clear();
        seedFirstPage();
        act(() => result.current.loadMore());
        act(() => setFetcher({ data: { hits: [{ productId: 'p27' }], total: 218, offset: 26, limit: 24 } }));
        rerender();

        expect(result.current.appended).toHaveLength(3);
        expect(readListingLoadMore('k1', validity)).toBeNull();
    });

    it('keeps the loaded products when the same results get a new history entry (filter panel toggle)', () => {
        const scrollTo = vi.fn();
        vi.stubGlobal('scrollTo', scrollTo);
        setFetcher({ data: batch });
        const { result, rerender } = renderHook(() => useLoadMoreProducts(baseOptions));
        expect(result.current.appended).toHaveLength(2);

        locationKey = 'k2';
        rerender();

        expect(result.current.appended).toHaveLength(2);
        expect(scrollTo).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
    });

    it('stores products loaded after an ambient change when the list was empty before it', () => {
        const { result, rerender } = renderHook(() => useLoadMoreProducts(baseOptions));

        listingCache.clear();
        seedFirstPage();
        act(() => result.current.loadMore());
        act(() => setFetcher({ data: batch }));
        rerender();

        expect(readListingLoadMore('k1', validity)?.items).toHaveLength(2);
    });

    it('keeps storing load-more batches after a restored list follows an ambient change', () => {
        const { result, rerender } = renderHook((props: UseLoadMoreProductsOptions) => useLoadMoreProducts(props), {
            initialProps: baseOptions,
        });

        // Logged in elsewhere: the cache is cleared, then the (re-fetched) listing and its products are cached again.
        listingCache.clear();
        seedFirstPage('k2');
        const newOptions = { ...baseOptions, identity: 'mens-GBP-en-GB', total: 40 };
        const newValidity = validityFor('mens-GBP-en-GB', 40);
        writeListingLoadMore('k2', newValidity, { items: [{ productId: 'm1' }] as never, nextOffset: 25 });
        locationKey = 'k2';
        rerender(newOptions);
        expect(result.current.appended.map((h) => h.productId)).toEqual(['m1']);

        act(() => result.current.loadMore());
        act(() => setFetcher({ data: { hits: [{ productId: 'm2' }], total: 40, offset: 25, limit: 24 } }));
        rerender(newOptions);

        expect(readListingLoadMore('k2', newValidity)?.items).toHaveLength(2);
    });
});
