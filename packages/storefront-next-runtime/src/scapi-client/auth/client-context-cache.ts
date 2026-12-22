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

import type {
    ClientContextTokenAcquisition,
    ClientContextTokenCacheEntry,
    ClientContextTokenCacheProvider,
    ClientContextTokenSnapshot,
} from './types';

/** Current CCT entries for this warm Lambda, keyed by the server-derived CCT cache key. */
const entries = new Map<string, ClientContextTokenCacheEntry>();
/** Shared in-flight SLAS acquisitions so concurrent misses for one key issue one request. */
const acquisitions = new Map<string, Promise<ClientContextTokenSnapshot>>();

export const defaultClientContextTokenCacheProvider: ClientContextTokenCacheProvider = {
    get(key) {
        const entry = entries.get(key);
        return Promise.resolve(entry ? { ...entry } : undefined);
    },
    set(key, entry) {
        entries.set(key, { ...entry });
        return Promise.resolve();
    },
    update(key, expectedCacheVersion, entry) {
        const current = entries.get(key);
        if (!current || current.cacheVersion !== expectedCacheVersion) {
            return Promise.resolve(false);
        }
        entries.set(key, { ...entry });
        return Promise.resolve(true);
    },
    delete(key, expectedCacheVersion) {
        const entry = entries.get(key);
        if (!entry || entry.cacheVersion !== expectedCacheVersion) {
            return Promise.resolve(false);
        }
        return Promise.resolve(entries.delete(key));
    },
};

/** Coordinate acquisition locally without coupling the provider to a shared lock API. */
export function getOrCreateClientContextTokenAcquisition(
    key: string,
    acquire: () => Promise<ClientContextTokenSnapshot>
): ClientContextTokenAcquisition {
    const existing = acquisitions.get(key);
    if (existing) {
        return { promise: existing, started: false };
    }

    const promise = acquire().finally(() => {
        if (acquisitions.get(key) === promise) {
            acquisitions.delete(key);
        }
    });
    acquisitions.set(key, promise);
    return { promise, started: true };
}

/** Test-only reset for the canonical module-scoped provider. */
export function resetClientContextTokenCacheForTests(): void {
    entries.clear();
    acquisitions.clear();
}
