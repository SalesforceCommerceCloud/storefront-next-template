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
import type { ShopperSearch } from '@/scapi';
import { getReturnedHitCount } from '@/lib/api/search-returned-count.server';

type ProductSearchResult = ShopperSearch.schemas['ProductSearchResult'];

/** The critical result with no hits, standing in for a non-critical window that has nothing to fetch. */
function emptyWindow(result: ProductSearchResult, offset: number): ProductSearchResult {
    return { ...result, hits: [], offset };
}

export interface SearchWindow {
    offset: number;
    limit: number;
}

export interface StartNonCriticalSearchOptions {
    /** The in-flight critical search, which requests `criticalCount` hits from `offset`. */
    critical: Promise<ProductSearchResult>;
    /** Runs the product search for one window of the result list. Every other search parameter must match the critical search. */
    fetchWindow: (window: SearchWindow) => Promise<ProductSearchResult>;
    /** Offset of the first-page window (the critical search's offset). */
    offset: number;
    /** Size of the first-page window: the critical plus the non-critical hits. */
    limit: number;
    /** Hits requested by the critical search. */
    criticalCount: number;
}

/**
 * Starts the non-critical product search (the rest of the first page after the critical hits) at the same time as the
 * critical search instead of after it, so the loader waits for the slower of the two calls, not their sum.
 *
 * The non-critical window is computed from the requested critical count. When the critical search returns fewer hits
 * than requested before the end of the results (counted before hidden products are filtered out), that window would
 * leave a gap, so the early result is dropped and the window is fetched again from the real count (the serial
 * behavior). When the critical page reaches the end of the results, the early window is past the end and is ignored.
 * When the critical count fills the page, no early request is sent; a second request is sent only if that critical
 * page comes back short before the end.
 *
 * The returned promise rejects when the critical search rejects. Callers must observe it, as for any loader promise.
 */
export function startNonCriticalSearch({
    critical,
    fetchWindow,
    offset,
    limit,
    criticalCount,
}: StartNonCriticalSearchOptions): Promise<ProductSearchResult> {
    const nonCriticalLimit = limit - criticalCount;
    const early =
        nonCriticalLimit > 0 ? fetchWindow({ offset: offset + criticalCount, limit: nonCriticalLimit }) : undefined;
    // Observed here so the early request cannot become an unhandled rejection if it is dropped or the critical search
    // fails first. When it is used, its rejection still reaches the caller through the returned promise.
    early?.catch(() => undefined);

    return critical.then((result) => {
        // Positions the search consumed, not `hits.length`: hidden products are filtered out after the call, and counting
        // the filtered hits would drop a correct early window and refetch a position the critical page already returned.
        const received = getReturnedHitCount(result);
        // At the end of the results the early window starts past the last result and holds nothing, so it is not used:
        // an error for that out-of-range request must not replace an empty grid. Without a total, assume more results.
        if (result.total !== undefined && offset + received >= result.total) {
            return emptyWindow(result, offset + received);
        }
        const remaining = limit - received;
        if (received >= criticalCount || remaining <= 0) {
            return early ?? emptyWindow(result, offset + received);
        }
        return fetchWindow({ offset: offset + received, limit: remaining });
    });
}
