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
import { USERTYPE_COOKIE_NAME } from '@/lib/auth/user-type-hint';
import { SHOPPER_CONTEXT_REVISION_COOKIE_NAME } from '@/lib/shopper-context/constants';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { SELECTED_STORE_COOKIE_NAME } from '@/extensions/store-locator/lib/selected-store-cookie';
import {
    createActiveEntry,
    createCookieContext,
    createHistoryCache,
    createHistoryClientLoader,
    type WriteTicket,
} from '@/lib/history-cache';

/**
 * The history cache (see `@/lib/history-cache`) of product listings (category and search pages): a listing as the
 * shopper left it - its complete first-page loader result plus the products loaded past it with "Load more".
 *
 * Both parts live in ONE entry per history entry on purpose: they are only meaningful together. Restoring
 * load-more products next to a first page that was loaded fresh from the server would insert the streamed
 * first-page remainder between the two, so a listing is restored completely or not at all. The load-more
 * products are the entry's attachment.
 *
 * Everything stored is settled (see `settleLoaderData`): every promise in the loader data is replaced by a
 * pre-resolved one, so the page renders its full content in the first frame - no skeletons, no late insertion of
 * the streamed first-page remainder between the first page and the load-more tiles.
 */

type ProductSearchHit = ShopperSearch.schemas['ProductSearchHit'];

/** Maximum age of cached data. */
export const LISTING_CACHE_TTL_MS = 300_000;

/**
 * Listings (each with its load-more products) kept at once, oldest written evicted first. Enough to walk back
 * through a short drill-down (category -> subcategory -> filtered list) with product-page detours in between.
 * Memory stays bounded: an entry holds at most `maxProducts` hits, and everything is dropped after the TTL.
 */
export const LISTING_CACHE_MAX_ENTRIES = 5;

/** Products the shopper loaded after the server-rendered first page ("Load more"), in display order. */
export interface ListingLoadMore {
    items: ProductSearchHit[];
    /** Offset the next "Load more" request starts at. */
    nextOffset: number;
}

/**
 * A listing depends on whose data, in which currency, for which store it shows, so the cache context is a snapshot
 * of these cookies: the guest/registered hint (`__sfdc_usertype_<site>`, the only auth signal readable on the
 * client), the site-context currency cookie, the shopper context revision (the shopper context and source code
 * cookies themselves are httpOnly, so the revision is what tells that they changed) and the selected store. Add
 * any further script-readable cookie that changes what a listing shows (e.g. a market cookie of your own) here.
 */
// The site-context currency cookie has no shared constant; its default name is `currency` (a configurable name is
// not picked up).
export const LISTING_CACHE_CONTEXT_COOKIES: readonly string[] = [
    USERTYPE_COOKIE_NAME,
    SHOPPER_CONTEXT_REVISION_COOKIE_NAME,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    SELECTED_STORE_COOKIE_NAME,
    'currency',
];

export const listingCache = createHistoryCache<ListingLoadMore>({
    ttlMs: LISTING_CACHE_TTL_MS,
    maxEntries: LISTING_CACHE_MAX_ENTRIES,
    context: createCookieContext(LISTING_CACHE_CONTEXT_COOKIES),
});

/** The history entry whose listing page is on screen: it is revalidated, never answered from cache. */
export const listingActiveEntry = createActiveEntry();

/** `clientLoader` for listing routes: Back/Forward arrivals are answered from {@link listingCache}. */
export const createListingClientLoader = <T>() => createHistoryClientLoader<T>(listingCache, listingActiveEntry);

/**
 * Stores (or, for an empty list, removes) the products loaded past the first page for a history entry. Products
 * loaded while the first page is still streaming in wait for its cache entry. See {@link HistoryCache.writeAttachment}.
 */
export function writeListingLoadMore(
    historyKey: string,
    validity: string,
    loadMore: ListingLoadMore,
    ticket?: WriteTicket
): void {
    listingCache.writeAttachment(historyKey, validity, loadMore.items.length > 0 ? loadMore : null, ticket);
}

/**
 * Returns the load-more products saved for a history entry, or `null` when there are none, they belong to a
 * different query or first page (`validity` mismatch), or they are stale.
 */
export function readListingLoadMore(historyKey: string, validity: string): ListingLoadMore | null {
    return listingCache.readAttachment(historyKey, validity);
}
