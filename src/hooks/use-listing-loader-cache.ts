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
import { useEffect, useRef } from 'react';
import { NavigationType, useLocation, useNavigationType } from 'react-router';
import { listingActiveEntry, listingCache } from '@/lib/product/listing-loader-cache';
import { isSettledLoaderData, settleLoaderData } from '@/lib/history-cache';

/**
 * Feeds the listing history cache (see `listing-loader-cache.ts`) from the rendered listing page.
 *
 * - Registers the history entry whose listing is on screen, so a revalidation of it is never answered from cache.
 * - Once every promise in the loader data has resolved, stores the settled data under the entry's history key and
 *   URL - also when the shopper has left the page meanwhile (the data is still right for that history entry),
 *   but not when the data or the entry shown was replaced. Data that itself came out of the cache is skipped, so
 *   repeated back navigations don't extend its age.
 * - When the same loader data is re-keyed (a client-only param change), the cached entry follows it.
 */
export function useListingLoaderCache(loaderData: object): void {
    const { key, pathname, search } = useLocation();
    const navigationType = useNavigationType();
    const url = `${pathname}${search}`;
    const previousKey = useRef(key);
    // What the page shows now. A pending write only goes through while it is still about this data and entry; leaving
    // the page changes neither, so the write of a listing the shopper has already clicked away from still lands.
    const shown = useRef({ loaderData, key, url });

    useEffect(() => {
        listingActiveEntry.set(key);
        return () => listingActiveEntry.set(null);
    }, [key]);

    useEffect(() => {
        const from = previousKey.current;
        previousKey.current = key;
        shown.current = { loaderData, key, url };
        // A replaced history entry is moved rather than copied: nothing can return to it, and it would crowd
        // other listings out of the cache.
        if (listingCache.carry(from, key, url, loaderData, navigationType !== NavigationType.Replace)) return;
        // Settled data came out of the cache (or is ready for it): it keeps its age and is never stored again.
        if (isSettledLoaderData(loaderData)) return;
        const ticket = listingCache.ticketFor(loaderData);
        void settleLoaderData(loaderData).then((settled) => {
            const current = shown.current;
            const supersededMeanwhile = current.loaderData !== loaderData || current.key !== key || current.url !== url;
            if (settled && !supersededMeanwhile) listingCache.write(key, url, settled, ticket, loaderData);
        });
    }, [loaderData, key, url, navigationType]);
}
