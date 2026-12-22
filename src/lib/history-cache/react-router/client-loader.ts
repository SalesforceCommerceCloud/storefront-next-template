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
import type { LoaderFunctionArgs } from 'react-router';
import type { ActiveEntry } from '../active-entry';
import type { HistoryCache } from '../history-cache';

/**
 * `clientLoader` for routes whose result is cached in `cache`: answers Back/Forward arrivals from memory,
 * everything else from the server.
 *
 * This is a deliberate exception to the project's "no `clientLoader`" convention (and its lint rule, hence the
 * `oxlint-disable` at each export): skipping the server loader on a client-side navigation is only possible
 * there. `clientLoader.hydrate` stays false, so a document load keeps using the server data. Cost: a route with
 * both loaders is not batched with its parents by React Router single fetch, so a navigation that also
 * revalidates them can issue two `.data` requests instead of one (not measured).
 *
 * On a history navigation the browser has already moved to the target entry, so `history.state.key` is that
 * entry's key and no page of it is on screen. On a fresh navigation it is still the entry being left, and when
 * the loader re-runs for the page already shown (revalidation) it is the on-screen entry - both go to the
 * server. A hit also needs the exact same URL.
 */
export function createHistoryClientLoader<T>(cache: Pick<HistoryCache, 'read'>, activeEntry: Pick<ActiveEntry, 'is'>) {
    return async function clientLoader({
        request,
        serverLoader,
    }: Pick<LoaderFunctionArgs, 'request'> & {
        serverLoader: () => Promise<T>;
    }): Promise<T> {
        if (typeof window !== 'undefined') {
            const historyKey = (window.history.state as { key?: string } | null)?.key ?? 'default';
            if (!activeEntry.is(historyKey)) {
                const url = new URL(request.url);
                const cached = cache.read(historyKey, `${url.pathname}${url.search}`);
                if (cached) return cached as T;
            }
        }
        return serverLoader();
    };
}
