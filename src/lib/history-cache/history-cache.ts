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
/**
 * In-memory cache of route loader results for history navigation: the browser's Back and Forward buttons.
 *
 * Coming back to a page the shopper has already paid for must not repeat its requests. A route `clientLoader`
 * (see {@link createHistoryClientLoader}) answers such an arrival from a cache like this one and calls the server
 * loader in every other case. A cache is filled from the rendered page (not from the loader), so the
 * document-load result of the very first page is covered too, and with data that was {@link settleLoaderData
 * settled} first, so it renders completely in the first frame.
 *
 * One entry per history entry (`history.state.key`) - the same URL reached again by a fresh navigation is a new
 * entry and is loaded from the server. An entry can carry one optional *attachment*: state that is only
 * meaningful together with the entry's data (restoring it next to freshly loaded data would be wrong), so the
 * two are restored completely or not at all.
 *
 * A cache is **client-only by construction** (a module on the server is shared by all requests) and must be
 * cleared whenever the shopper identity or pricing context changes (see {@link clearHistoryCaches}).
 * Create caches once, at module level.
 */
export interface HistoryCacheOptions {
    /** Maximum age of cached data. */
    ttlMs: number;
    /** Entries kept at once; the oldest written is evicted first. */
    maxEntries: number;
    /**
     * Snapshot of everything besides the URL that the cached data depends on: who the shopper is, currency,
     * market, locale... Entries written under a different snapshot are stale, also when it changed in another tab,
     * which no navigation in this tab would notice. Called on every read, so keep it cheap. See
     * {@link createCookieContext} for one built from cookies.
     */
    context: () => string;
}

/**
 * Proof of the session (cache epoch, context snapshot) and the moment some data was obtained in. A write only
 * succeeds while the ticket is still valid: not older than the TTL and no {@link HistoryCache.clear} since. The
 * entry is stamped with the context of the ticket, so a context that changed since (without a clear) makes it
 * stale on read. Open the ticket when the data arrives, not when it is stored.
 */
export interface WriteTicket {
    epoch: number;
    context: string;
    at: number;
}

interface StoredAttachment<A> {
    value: A;
    /** Describes what the attachment belongs to; a mismatch means it is not safe to reuse. */
    validity: string;
    /** Context when the attachment was first written. */
    context: string;
    /** When it was first written; re-saving with the same validity does not refresh it. */
    savedAt: number;
}

interface StoredEntry<A> {
    url: string;
    data: unknown;
    /** The loader data this entry was written for (before it was settled); lets a re-keyed page find its entry. */
    source: object;
    /** Context at write time; a login/logout or currency change (also in another tab) makes it unusable. */
    context: string;
    savedAt: number;
    attachment?: StoredAttachment<A>;
}

export interface HistoryCache<A = never> {
    /** See {@link WriteTicket}. */
    openWrite(): WriteTicket;
    /** The ticket of loader data, opened the first time it is asked for: when the data reached the page. */
    ticketFor(loaderData: object): WriteTicket;
    /**
     * Stores settled loader data for a history entry, unless the ticket is no longer valid. The entry ages from
     * the ticket, not from the write. `source` is the loader data it was settled from (default: `data` itself).
     * An attachment survives a rewrite for the same URL (it carries its own validity token).
     */
    write(historyKey: string, url: string, data: unknown, ticket?: WriteTicket, source?: object): void;
    /**
     * Carries the entry written for `source` to another history key (and the URL shown there), keeping its age and
     * attachment. Used when the history entry of the on-screen page is re-keyed without its data changing, e.g. a
     * client-only search-param toggle: pressing Back to the new entry must find the same data. An entry written
     * for other data (the page was revalidated meanwhile) is not carried. The source entry stays (a push keeps it
     * reachable via Back) unless `keepSource` is false (the entry was replaced, nothing can return to it).
     * Returns whether an entry was carried.
     */
    carry(fromKey: string, toKey: string, toUrl: string, source: object, keepSource?: boolean): boolean;
    /** The cached loader data for this history entry and URL, or `null` if absent, expired or stale. */
    read(historyKey: string, url: string): unknown;
    /**
     * Stores (or, for `null`, removes) the attachment of a history entry. An attachment is never readable without
     * the entry's data: one saved before that is cached waits for it (the newest per history key, at most
     * `maxEntries` of them) and joins it when it is written, unless it is stale by then. Writing again with the
     * same `validity` keeps the original age, so remounting cannot make old data look fresh. A write with an
     * invalid ticket is dropped.
     */
    writeAttachment(historyKey: string, validity: string, value: A | null, ticket?: WriteTicket): void;
    /**
     * The attachment of a history entry, or `null` when there is none, it belongs to something else (`validity`
     * mismatch) or is stale. Unusable ones are dropped.
     */
    readAttachment(historyKey: string, validity: string): A | null;
    /** Drops everything and invalidates in-flight writes of either kind. */
    clear(): void;
}

const caches = new Set<{ clear(): void }>();

/** Clears every cache created by {@link createHistoryCache}: the shopper identity or pricing context changed. */
export function clearHistoryCaches(): void {
    for (const cache of caches) cache.clear();
}

const isClient = () => typeof window !== 'undefined';

export function createHistoryCache<A = never>({
    ttlMs,
    maxEntries,
    context: readContext,
}: HistoryCacheOptions): HistoryCache<A> {
    const entries = new Map<string, StoredEntry<A>>();
    // Attachments saved before their entry was written (the entry is written once its data has settled).
    const waiting = new Map<string, StoredAttachment<A>>();
    const tickets = new WeakMap<object, WriteTicket>();
    let epoch = 0;

    const isStale = (stored: { context: string; savedAt: number }) =>
        stored.context !== readContext() || Date.now() - stored.savedAt > ttlMs;

    const isTicketValid = (ticket: WriteTicket) =>
        isClient() && ticket.epoch === epoch && Date.now() - ticket.at <= ttlMs;

    const evictOverflow = () => {
        for (const key of entries.keys()) {
            if (entries.size <= maxEntries) return;
            entries.delete(key);
        }
    };

    const toAttachment = (
        previous: StoredAttachment<A> | undefined,
        validity: string,
        value: A,
        ticket: WriteTicket
    ): StoredAttachment<A> => {
        const existing = previous?.validity === validity ? previous : undefined;
        return {
            value,
            validity,
            context: existing?.context ?? ticket.context,
            savedAt: existing?.savedAt ?? ticket.at,
        };
    };

    const openWrite = (): WriteTicket => ({ epoch, context: isClient() ? readContext() : '', at: Date.now() });

    const cache: HistoryCache<A> = {
        openWrite,

        ticketFor(loaderData) {
            let ticket = tickets.get(loaderData);
            if (!ticket) {
                ticket = openWrite();
                tickets.set(loaderData, ticket);
            }
            return ticket;
        },

        write(historyKey, url, data, ticket = openWrite(), source = data as object) {
            if (!isTicketValid(ticket)) return;
            const existing = entries.get(historyKey);
            const early = waiting.get(historyKey);
            waiting.delete(historyKey);
            entries.delete(historyKey);
            entries.set(historyKey, {
                url,
                data,
                source,
                context: ticket.context,
                savedAt: ticket.at,
                // Revalidating the shown page rewrites its data; the attachment stays valid for it (its own
                // validity token guards against changed data).
                attachment: early && !isStale(early) ? early : existing?.url === url ? existing.attachment : undefined,
            });
            evictOverflow();
        },

        carry(fromKey, toKey, toUrl, source, keepSource = true) {
            if (!isClient()) return false;
            const entry = entries.get(fromKey);
            if (!entry || (entry.source !== source && entry.data !== source)) return false;
            if (isStale(entry)) {
                entries.delete(fromKey);
                return false;
            }
            if (!keepSource) entries.delete(fromKey);
            entries.delete(toKey);
            entries.set(toKey, { ...entry, url: toUrl });
            evictOverflow();
            return true;
        },

        read(historyKey, url) {
            if (!isClient()) return null;
            const entry = entries.get(historyKey);
            if (!entry) return null;
            if (entry.url !== url || isStale(entry)) {
                if (entry.url === url) entries.delete(historyKey);
                return null;
            }
            return entry.data;
        },

        writeAttachment(historyKey, validity, value, ticket = openWrite()) {
            if (!isTicketValid(ticket)) return;
            const entry = entries.get(historyKey);
            if (value === null) {
                waiting.delete(historyKey);
                if (entry) entry.attachment = undefined;
                return;
            }
            if (entry) {
                entry.attachment = toAttachment(entry.attachment, validity, value, ticket);
                return;
            }
            const early = toAttachment(waiting.get(historyKey), validity, value, ticket);
            waiting.delete(historyKey);
            waiting.set(historyKey, early);
            for (const key of waiting.keys()) {
                if (waiting.size <= maxEntries) break;
                waiting.delete(key);
            }
        },

        readAttachment(historyKey, validity) {
            const entry = isClient() ? entries.get(historyKey) : undefined;
            const attachment = entry?.attachment;
            if (!entry || !attachment) return null;
            if (attachment.validity !== validity || isStale(attachment)) {
                entry.attachment = undefined;
                return null;
            }
            return attachment.value;
        },

        clear() {
            entries.clear();
            waiting.clear();
            epoch++;
        },
    };
    caches.add(cache);
    return cache;
}
