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
 * Which history entry has its page on screen right now. Presentation state, kept apart from the data store: a
 * route that shows an entry's page revalidates it from the server, and only an entry whose page is not on
 * screen (a Back/Forward arrival) may be answered from cache.
 */
export interface ActiveEntry {
    /** Marks the entry whose page is on screen; `null` when no page is. */
    set(historyKey: string | null): void;
    is(historyKey: string): boolean;
}

export function createActiveEntry(): ActiveEntry {
    let activeKey: string | null = null;
    return {
        set(historyKey) {
            activeKey = historyKey;
        },
        is: (historyKey) => historyKey === activeKey,
    };
}
