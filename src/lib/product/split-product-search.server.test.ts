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
import { describe, expect, test, vi } from 'vitest';
import type { ShopperSearch } from '@/scapi';
import { recordReturnedHitCount } from '@/lib/api/search-returned-count.server';
import { startNonCriticalSearch, type SearchWindow } from './split-product-search.server';

type ProductSearchResult = ShopperSearch.schemas['ProductSearchResult'];

function result(hitCount: number, { offset = 0, total = 100 } = {}): ProductSearchResult {
    return {
        hits: Array.from({ length: hitCount }, (_, i) => ({ productId: `p${offset + i}` })),
        offset,
        total,
        limit: hitCount,
        query: '',
    } as unknown as ProductSearchResult;
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('startNonCriticalSearch', () => {
    test('starts the non-critical window before the critical search resolves', async () => {
        const critical = deferred<ProductSearchResult>();
        const nonCritical = result(20, { offset: 4 });
        const fetchWindow = vi.fn((_window: SearchWindow) => Promise.resolve(nonCritical));

        const promise = startNonCriticalSearch({
            critical: critical.promise,
            fetchWindow,
            offset: 0,
            limit: 24,
            criticalCount: 4,
        });

        expect(fetchWindow).toHaveBeenCalledExactlyOnceWith({ offset: 4, limit: 20 });

        critical.resolve(result(4));
        await expect(promise).resolves.toBe(nonCritical);
        expect(fetchWindow).toHaveBeenCalledOnce();
    });

    test('offsets the window from the page offset', () => {
        const fetchWindow = vi.fn((_window: SearchWindow) => Promise.resolve(result(20)));

        void startNonCriticalSearch({
            critical: Promise.resolve(result(4, { offset: 48 })),
            fetchWindow,
            offset: 48,
            limit: 24,
            criticalCount: 4,
        });

        expect(fetchWindow).toHaveBeenCalledExactlyOnceWith({ offset: 52, limit: 20 });
    });

    test('resolves to an empty window when the critical page is short because it reached the end', async () => {
        const fetchWindow = vi.fn((_window: SearchWindow) => Promise.resolve(result(0, { offset: 4, total: 3 })));

        const promise = startNonCriticalSearch({
            critical: Promise.resolve(result(3, { total: 3 })),
            fetchWindow,
            offset: 0,
            limit: 24,
            criticalCount: 4,
        });

        await expect(promise).resolves.toMatchObject({ hits: [], offset: 3, total: 3 });
        expect(fetchWindow).toHaveBeenCalledOnce();
    });

    test('ignores a failure of the early request past the end of the results', async () => {
        const promise = startNonCriticalSearch({
            critical: Promise.resolve(result(3, { total: 3 })),
            fetchWindow: () => Promise.reject(new Error('offset out of range')),
            offset: 0,
            limit: 24,
            criticalCount: 4,
        });

        await expect(promise).resolves.toMatchObject({ hits: [], offset: 3, total: 3 });
    });

    test('resolves to an empty window when a full critical page ends the results', async () => {
        const promise = startNonCriticalSearch({
            critical: Promise.resolve(result(4, { total: 4 })),
            fetchWindow: () => Promise.reject(new Error('offset out of range')),
            offset: 0,
            limit: 24,
            criticalCount: 4,
        });

        await expect(promise).resolves.toMatchObject({ hits: [], offset: 4, total: 4 });
    });

    test('resolves to an empty window when the offset is past the end of the results', async () => {
        const fetchWindow = vi.fn((_window: SearchWindow) => Promise.reject(new Error('out of range')));

        const promise = startNonCriticalSearch({
            critical: Promise.resolve(result(0, { offset: 48, total: 0 })),
            fetchWindow,
            offset: 48,
            limit: 24,
            criticalCount: 4,
        });

        await expect(promise).resolves.toMatchObject({ hits: [], offset: 48, total: 0 });
        expect(fetchWindow).toHaveBeenCalledExactlyOnceWith({ offset: 52, limit: 20 });
    });

    test('refetches a short critical page when the total is missing', async () => {
        const serial = result(21, { offset: 3 });
        const fetchWindow = vi
            .fn((_window: SearchWindow) => Promise.resolve(serial))
            .mockReturnValueOnce(Promise.resolve(result(20, { offset: 4 })));
        const critical = { ...result(3), total: undefined };

        const promise = startNonCriticalSearch({
            critical: Promise.resolve(critical as unknown as ProductSearchResult),
            fetchWindow,
            offset: 0,
            limit: 24,
            criticalCount: 4,
        });

        await expect(promise).resolves.toBe(serial);
        expect(fetchWindow).toHaveBeenNthCalledWith(2, { offset: 3, limit: 21 });
    });

    test('refetches from the real hit count when the critical page is short before the end', async () => {
        const serial = result(21, { offset: 3 });
        const fetchWindow = vi
            .fn((_window: SearchWindow) => Promise.resolve(serial))
            .mockReturnValueOnce(Promise.resolve(result(20, { offset: 4 })));

        const promise = startNonCriticalSearch({
            critical: Promise.resolve(result(3, { total: 100 })),
            fetchWindow,
            offset: 0,
            limit: 24,
            criticalCount: 4,
        });

        await expect(promise).resolves.toBe(serial);
        expect(fetchWindow).toHaveBeenNthCalledWith(1, { offset: 4, limit: 20 });
        expect(fetchWindow).toHaveBeenNthCalledWith(2, { offset: 3, limit: 21 });
    });

    test('uses the early result when hits were filtered from a full critical page', async () => {
        const early = result(20, { offset: 4 });
        const fetchWindow = vi.fn((_window: SearchWindow) => Promise.resolve(early));
        // The search returned 4 positions but one hidden product was filtered out of the hits.
        const critical = recordReturnedHitCount(result(3), 4);

        const promise = startNonCriticalSearch({
            critical: Promise.resolve(critical),
            fetchWindow,
            offset: 0,
            limit: 24,
            criticalCount: 4,
        });

        await expect(promise).resolves.toBe(early);
        expect(fetchWindow).toHaveBeenCalledExactlyOnceWith({ offset: 4, limit: 20 });
    });

    test('refetches from the returned count, not the filtered hits, when the page is short before the end', async () => {
        const serial = result(21, { offset: 3 });
        const fetchWindow = vi
            .fn((_window: SearchWindow) => Promise.resolve(serial))
            .mockReturnValueOnce(Promise.resolve(result(20, { offset: 4 })));
        // The search returned 3 positions and one of them was filtered out, leaving 2 hits.
        const critical = recordReturnedHitCount(result(2), 3);

        const promise = startNonCriticalSearch({
            critical: Promise.resolve(critical),
            fetchWindow,
            offset: 0,
            limit: 24,
            criticalCount: 4,
        });

        await expect(promise).resolves.toBe(serial);
        expect(fetchWindow).toHaveBeenNthCalledWith(2, { offset: 3, limit: 21 });
    });

    test('does not surface a failure of the dropped early request', async () => {
        const serial = result(21, { offset: 3 });
        const fetchWindow = vi
            .fn((_window: SearchWindow) => Promise.resolve(serial))
            .mockReturnValueOnce(Promise.reject(new Error('early failed')));

        const promise = startNonCriticalSearch({
            critical: Promise.resolve(result(3, { total: 100 })),
            fetchWindow,
            offset: 0,
            limit: 24,
            criticalCount: 4,
        });

        await expect(promise).resolves.toBe(serial);
    });

    test.each([24, 30])('sends no request when the critical count (%i) fills the page', async (criticalCount) => {
        const fetchWindow = vi.fn((_window: SearchWindow) => Promise.resolve(result(0)));

        const promise = startNonCriticalSearch({
            critical: Promise.resolve(result(24, { total: 100 })),
            fetchWindow,
            offset: 0,
            limit: 24,
            criticalCount,
        });

        await expect(promise).resolves.toMatchObject({ hits: [], offset: 24, total: 100 });
        expect(fetchWindow).not.toHaveBeenCalled();
    });

    test('fetches the rest of the page when a critical page that fills the limit comes back short', async () => {
        const serial = result(22, { offset: 2 });
        const fetchWindow = vi.fn((_window: SearchWindow) => Promise.resolve(serial));

        const promise = startNonCriticalSearch({
            critical: Promise.resolve(result(2, { total: 100 })),
            fetchWindow,
            offset: 0,
            limit: 24,
            criticalCount: 24,
        });

        expect(fetchWindow).not.toHaveBeenCalled();
        await expect(promise).resolves.toBe(serial);
        expect(fetchWindow).toHaveBeenCalledExactlyOnceWith({ offset: 2, limit: 22 });
    });

    test('rejects with the critical error and observes the early request', async () => {
        const criticalError = new Error('critical failed');
        const fetchWindow = vi.fn((_window: SearchWindow) => Promise.reject(new Error('early failed')));

        const promise = startNonCriticalSearch({
            critical: Promise.reject(criticalError),
            fetchWindow,
            offset: 0,
            limit: 24,
            criticalCount: 4,
        });

        await expect(promise).rejects.toBe(criticalError);
    });

    test('rejects with the early error when the early result is used', async () => {
        const earlyError = new Error('early failed');

        const promise = startNonCriticalSearch({
            critical: Promise.resolve(result(4)),
            fetchWindow: () => Promise.reject(earlyError),
            offset: 0,
            limit: 24,
            criticalCount: 4,
        });

        await expect(promise).rejects.toBe(earlyError);
    });
});
