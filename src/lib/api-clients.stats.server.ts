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
 * The statistics of SCAPI clients: how many calls reached the network, and the checks that may refuse one.
 *
 * `createApiClients` places `count` in its fetch pipeline directly above the runtime's own transport, below the
 * request-scoped dedupe, and takes the statistics from `getApiClientStats`. Clients bound to the same request signal
 * (the operation that runs inside a request) share the statistics of that signal, and clients without a signal share
 * those of their router context, the request's own. A call of the former counts in both, so `stats.request` holds the
 * calls of the whole request; a guard refuses only the calls of the clients it was registered for. A read the dedupe
 * collapses is counted once, as it is sent once, and a call a guard refuses never leaves the process. Consumers read
 * `clients.stats`.
 */

/** What a set of clients knows about the calls it has made. */
export interface ApiClientStats {
    /** The calls that reached the network so far. */
    calls: () => number;
    /**
     * Registers a check that runs before each call is sent, with the number of calls made so far. A check refuses the call
     * by throwing: the call rejects with that error, never leaves the process and is not counted. The check stays for
     * the lifetime of the statistics.
     */
    guard: (check: (calls: number) => void) => void;
    /**
     * The statistics of the whole request these clients belong to: every call of every client of the request counts
     * there. For the request's own clients, this object itself.
     */
    request: ApiClientStats;
}

/** The statistics and the fetch layer that feeds them. */
export interface ApiClientStatsLayer {
    stats: ApiClientStats;
    /** Wraps a fetch so that every call it sends is counted and passes the guards first. */
    count: (base: typeof globalThis.fetch) => typeof globalThis.fetch;
    /** Counts one call that was sent, here and in the request's statistics. */
    record: () => void;
}

/**
 * Creates the statistics of a set of clients and the fetch layer that feeds them.
 *
 * @param request - the layer of the request the clients belong to, when they are one operation inside it; each call
 *   they send counts there too
 */
export function createApiClientStats(request?: ApiClientStatsLayer): ApiClientStatsLayer {
    let calls = 0;
    const checks = new Set<(calls: number) => void>();
    const stats: ApiClientStats = {
        calls: () => calls,
        guard: (check) => {
            checks.add(check);
        },
        get request() {
            return request?.stats ?? stats;
        },
    };
    const record = () => {
        calls += 1;
        request?.record();
    };

    return {
        stats,
        record,
        count: (base) => (input, init) => {
            try {
                for (const check of checks) check(calls);
            } catch (error) {
                return Promise.reject(error);
            }
            record();
            return base(input, init);
        },
    };
}

const SCOPE_STATS = new WeakMap<object, ApiClientStatsLayer>();

/**
 * The statistics of `scope`: created on first use, then shared by every set of clients created for it. `scope` is the
 * request signal the clients are bound to or, without one, their router context. An operation that runs inside a
 * request therefore keeps its own count and guards, whoever else in the request calls SCAPI, while its calls also
 * count in the request's.
 *
 * @param requestScope - the router context of the request `scope` belongs to, when `scope` is a signal
 */
export function getApiClientStats(scope: object, requestScope?: object): ApiClientStatsLayer {
    let layer = SCOPE_STATS.get(scope);
    if (!layer) {
        layer = createApiClientStats(
            requestScope && requestScope !== scope ? getApiClientStats(requestScope) : undefined
        );
        SCOPE_STATS.set(scope, layer);
    }
    return layer;
}
