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
export const pinnedRun = new URLSearchParams(window.location.search).get('run') ?? undefined;

/** `?print=1`: the whole report as one printable document, for the PDF export. */
export const printMode = new URLSearchParams(window.location.search).get('print') === '1';

/** An API path for the run this tab shows. */
export const forRun = (apiPath: string): string =>
    pinnedRun ? `${apiPath}?run=${encodeURIComponent(pinnedRun)}` : apiPath;

export interface RunEntry {
    id: string;
    complete: boolean;
}

/** `2026-10-14T10-26-00Z` → `2026-10-14 10:26:00 UTC`. */
export const runLabel = (id: string): string => id.replace(/T(\d{2})-(\d{2})-(\d{2})Z$/, ' $1:$2:$3 UTC');

export const openRun = (id: string | undefined): void => {
    window.location.href = id ? `/?run=${encodeURIComponent(id)}` : '/';
};
