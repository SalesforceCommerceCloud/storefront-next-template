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
import { useCallback, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import type { WriteTicket } from '@/lib/history-cache';
import type { ShopperSearch } from '@/scapi';
import {
    type ListingLoadMore,
    listingCache,
    readListingLoadMore,
    writeListingLoadMore,
} from '@/lib/product/listing-loader-cache';

type ProductSearchHit = ShopperSearch.schemas['ProductSearchHit'];

export interface UseHistoryLoadMoreResult {
    /** The load-more products saved for this history entry, read once on mount (`null` when there are none). */
    restored: ListingLoadMore | null;
    /** Reads the products saved for this history entry under the current `validity` (after a query change). */
    read: () => ListingLoadMore | null;
    /** Starts a new accumulated list: a cache invalidation from now on makes its earlier batches unstorable. */
    startList: () => void;
    /** Saves the accumulated list for this history entry; dropped when the list was invalidated meanwhile. */
    save: (items: ProductSearchHit[], nextOffset: number) => void;
}

/**
 * Persists the "Load more" products of a listing per history entry, so Back/Forward brings the listing back as
 * the shopper left it (see `listing-loader-cache.ts`).
 *
 * @param validity - What the saved products must match to be reused: the query, the first page they follow and
 *   the result total.
 */
export function useHistoryLoadMore(validity: string): UseHistoryLoadMoreResult {
    const historyKey = useLocation().key;
    const [restored] = useState(() => readListingLoadMore(historyKey, validity));

    // Write ticket of the accumulated list, opened when it started (mount, reset, or its first batch being
    // requested): a cache invalidation after that point makes the list's batches unstorable, because the products
    // already shown were loaded under the old shopper context.
    const ticketRef = useRef<WriteTicket | undefined>(undefined);
    ticketRef.current ??= listingCache.openWrite();

    const read = useCallback(() => readListingLoadMore(historyKey, validity), [historyKey, validity]);
    const startList = useCallback(() => {
        ticketRef.current = listingCache.openWrite();
    }, []);
    const save = useCallback(
        (items: ProductSearchHit[], nextOffset: number) =>
            writeListingLoadMore(historyKey, validity, { items, nextOffset }, ticketRef.current),
        [historyKey, validity]
    );

    return { restored, read, startList, save };
}
