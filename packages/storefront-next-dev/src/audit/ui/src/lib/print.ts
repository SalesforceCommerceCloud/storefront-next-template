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
import type { AuditResult } from '../types';

/** Long evidence (a source excerpt, a header value) is cut to this many lines so one item can't fill a page. */
const EVIDENCE_LINES = 14;

/** `2026-10-14T10:26:00.123Z` → `October 14, 2026 at 10:26 AM UTC`; anything unparseable is shown as is. */
export function printDate(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return `${new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(date)} UTC`;
}

/** The document title, which Chromium also prints in every page footer. */
/** The audited site's host (the home page's, else the first page's): what a reader knows the storefront by. */
export function siteHost(result: AuditResult): string | undefined {
    const url = (result.pages.find((page) => page.label === 'home') ?? result.pages[0])?.url;
    try {
        return url ? new URL(url).host : undefined;
    } catch {
        return undefined;
    }
}

/** The PDF's title, also its footer: the site's host, since an unrenamed project's package name says little. */
export const printTitle = (result: AuditResult): string =>
    `${siteHost(result) ?? result.project.name ?? 'Storefront'} — Pre-Launch Site Audit`;

/** Cuts text to `lines` lines, saying how many were left out. */
export function clampLines(text: string, lines = EVIDENCE_LINES): string {
    const all = text.split('\n');
    if (all.length <= lines) return text;
    const hidden = all.length - lines;
    return `${all.slice(0, lines).join('\n')}\n… ${hidden} more ${hidden === 1 ? 'line' : 'lines'}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Whether `value` has the shape the print view reads. `/api/audit` serves the file as it is on disk, and the zod
 * schema behind it is a runtime value the UI doesn't bundle, so this checks the fields the report can't do without.
 */
export function isAuditResult(value: unknown): value is AuditResult {
    return (
        isRecord(value) &&
        isRecord(value.run) &&
        isRecord(value.project) &&
        Array.isArray(value.pages) &&
        Array.isArray(value.evaluations) &&
        value.evaluations.every(isRecord)
    );
}
