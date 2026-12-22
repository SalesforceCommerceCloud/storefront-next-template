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
 * A `context` for {@link createHistoryCache} built from cookies: one string snapshot of the cookies that decide
 * whose data, in which market or currency, a cached result belongs to (matching cookies in document order). Two
 * snapshots differ exactly when one of them was added, removed or changed - also by another tab, which no
 * navigation in this tab would notice.
 *
 * `prefixes` match cookie names by prefix, so per-site suffixes (`currency_<site>`) are covered. Cookies that
 * change in normal browsing (e.g. a basket hint) should not be listed: they would make every entry stale.
 */
export function createCookieContext(prefixes: readonly string[]): () => string {
    // An empty alternation would match every cookie.
    if (prefixes.length === 0) return () => '';
    const escaped = prefixes.map((name) => name.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')).join('|');
    const cookies = new RegExp(`(?:^|;\\s*)((?:${escaped})[^=;\\s]*=[^;]*)`, 'g');
    return () => Array.from(document.cookie.matchAll(cookies), (match) => match[1]).join('|');
}
