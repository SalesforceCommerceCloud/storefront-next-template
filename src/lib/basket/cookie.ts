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
import { parseCookie } from '@/lib/cookie';

// Cookie-safe snapshot of a basket used before full hydration.
// All fields must remain ASCII so the client cookie decoder's ASCII-only shortcut stays valid.
export type BasketSnapshot = {
    basketId: string;
    totalItemCount: number;
    uniqueProductCount: number;
    /** ISO-8601 timestamp from SCAPI's `basket.lastModified`. Empty string when absent. Must be ASCII. */
    lastModified: string;
    authContextVersion?: string;
    [key: string]: unknown;
};

// Shared between the basket middleware (server) and BasketProvider (client).
// Kept in a neutral module to avoid a server → client import cycle.
export const BASKET_COOKIE_NAME = '__sfdc_basket';
export const BASKET_COOKIE_RESPONSE_HEADER = 'X-Storefront-Basket-Cookie';

/** Identify responses that mean an existing basket snapshot is no longer usable. */
export function isMissingBasketStatus(status: number | undefined): boolean {
    return status === 400 || status === 404 || status === 410;
}

// Product-line counts remain non-negative safe integers even when ordered quantities are fractional.
const isNonNegativeSafeInteger = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

// totalItemCount retains the legacy sum of quantities, which can contain native fractional measures.
// It is not a meaningful count of physical items in a mixed-unit grocery basket; use uniqueProductCount there.
const isNonNegativeQuantitySum = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;

// Printable-ASCII guard for the snapshot's string fields (`basketId`, `lastModified`). SFCC `basketId` values are
// UUID-style ASCII and `lastModified` is ISO-8601 ASCII; the writer never emits anything else. A non-ASCII value
// arriving on the read side means either (a) the client decoder misread a non-ASCII payload as Latin-1 Mojibake
// (see ASCII-only pipeline limits below), or (b) cookie tampering. Either way, refuse the value: a corrupted id
// flowing into a downstream basket fetch would target the wrong (or no) basket, and control bytes could become a
// vector for downstream string handling.
const ASCII_PRINTABLE = /^[\x20-\x7E]+$/;

/**
 * Validates that an arbitrary value matches the {@link BasketSnapshot} shape.
 *
 * Returns the value as a `BasketSnapshot` when it has a non-empty string `basketId` and non-negative integer
 * `uniqueProductCount` and finite non-negative `totalItemCount`. Returns `null` for everything else (wrong type, missing required field,
 * `NaN`, `Infinity`, negative count, fractional uniqueProductCount, etc.). A missing `lastModified` is tolerated (cookies written
 * before that field existed) and normalized to `''`; a present but non-string or non-ASCII `lastModified` is rejected.
 *
 * Shared between the client cookie reader (`parseBasketCookie`) and the server basket middleware so that
 * a malformed or tampered cookie can never surface in the UI as e.g. `"NaN items"` regardless of which
 * code path read it.
 */
export function validateBasketSnapshot(value: unknown): BasketSnapshot | null {
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    const candidate = value as Partial<BasketSnapshot>;
    if (
        typeof candidate.basketId !== 'string' ||
        !candidate.basketId ||
        !ASCII_PRINTABLE.test(candidate.basketId) ||
        // Guard the numeric fields: Reject the snapshot rather than serving a corrupt value (malformed cookie,
        // tampering, or future writer regression). Keep fractional quantity sums finite and bounded while
        // requiring product-line counts to remain safe integers.
        !isNonNegativeQuantitySum(candidate.totalItemCount) ||
        !isNonNegativeSafeInteger(candidate.uniqueProductCount) ||
        // `lastModified` is tolerated as absent (a cookie written before this field existed) and normalized to ''
        // below — rejecting it would discard otherwise-valid cookies on the first read after a deploy. When present
        // it must be a string, and when non-empty it must be ASCII (the writer only ever emits ASCII ISO-8601);
        // a present non-string or non-ASCII value indicates tampering or an incompatible writer revision.
        (candidate.lastModified !== undefined &&
            (typeof candidate.lastModified !== 'string' ||
                (candidate.lastModified !== '' && !ASCII_PRINTABLE.test(candidate.lastModified))))
    ) {
        return null;
    }
    // Normalize a missing `lastModified` to '' so the returned value satisfies the required-string field.
    return {
        ...candidate,
        totalItemCount: Number(candidate.totalItemCount.toFixed(12)),
        lastModified: candidate.lastModified ?? '',
    } as BasketSnapshot;
}

/**
 * Extracts the basket snapshot from a raw `Cookie` header string.
 *
 * Reads and decodes the cookie via the shared {@link parseCookie} helper (which inverts React Router's
 * `createCookie` encoding for the ASCII payloads we write), then applies the {@link validateBasketSnapshot}
 * shape check. Returns `null` when the cookie is absent, decoding fails, or the value fails validation.
 *
 * # ASCII-only snapshot assumption
 *
 * The current BasketSnapshot payload — `basketId` (SFCC UUID-style), `totalItemCount`, `uniqueProductCount`,
 * `lastModified` (ISO-8601) — is guaranteed ASCII, which is what lets `parseCookie` use its base64(JSON) decode
 * shortcut. If the snapshot is ever extended with a field that may contain non-ASCII content (display names,
 * product titles, localized strings, emoji, currency symbols, …) that shortcut stops being correct — see the note
 * on {@link parseCookie}. The {@link validateBasketSnapshot} ASCII guard on `basketId`/`lastModified` is what
 * fails such a value closed (as Mojibake) rather than serving a silently-corrupted id to downstream fetches.
 */
export function parseBasketCookie(cookieHeader: string): BasketSnapshot | null {
    return validateBasketSnapshot(parseCookie(cookieHeader, BASKET_COOKIE_NAME));
}
