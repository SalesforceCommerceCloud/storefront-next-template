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
/** Content-type helpers of the plugins: the allow-list check shared by the content-type guard and the mutation guard. */

/** A bare media type such as `application/json`: a type and a subtype, no parameters, no wildcard, no list. */
const MEDIA_TYPE = /^[^\s/;,*]+\/[^\s/;,*]+$/;

/**
 * The media type of a `Content-Type` header value, derived the way Yoga derives it: the first entry of a
 * comma-separated list, without parameters such as `charset`, trimmed and lowercased.
 */
function mediaTypeOf(contentType: string | null): string {
    return contentType?.split(',')[0]?.split(';')[0]?.trim().toLowerCase() ?? '';
}

/**
 * Returns `allowedContentTypes` as a lowercase set, and throws when it is empty or holds an entry that is not a bare
 * media type (a wildcard, parameters, a list): the list is matched exactly, so such an entry would match nothing.
 */
export function parseAllowedContentTypes(factory: string, allowedContentTypes: readonly string[]): ReadonlySet<string> {
    if (allowedContentTypes.length === 0) {
        throw new Error(`${factory}: allowedContentTypes must list at least one media type.`);
    }
    const parsed = allowedContentTypes.map((entry) => entry.trim().toLowerCase());
    const invalid = parsed.find((entry) => !MEDIA_TYPE.test(entry));
    if (invalid !== undefined) {
        throw new Error(
            `${factory}: allowedContentTypes must list bare media types such as "application/json", not "${invalid}".`
        );
    }
    return new Set(parsed);
}

/** Whether the media type of a `Content-Type` header value (`null` when the header is absent) is in `allowed`. */
export function isAllowedContentType(contentType: string | null, allowed: ReadonlySet<string>): boolean {
    return allowed.has(mediaTypeOf(contentType));
}
