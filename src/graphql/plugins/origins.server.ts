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
/** Origin helpers of the plugins: `requestOrigin` serves the mutation guard, `assertExactOrigins` the guard and CORS. */

/** The request's origin: its `Origin` header, or only when that is absent the origin of its `Referer`. */
export function requestOrigin(request: Request): string | null {
    const origin = request.headers.get('origin');
    if (origin !== null) return origin;
    const referer = request.headers.get('referer');
    if (!referer) return null;
    try {
        return new URL(referer).origin;
    } catch {
        return null;
    }
}

/** Throws when `allowedOrigins` holds the wildcard: origin lists are exact matches, so `*` would match nothing. */
export function assertExactOrigins(factory: string, allowedOrigins: readonly string[]): void {
    if (allowedOrigins.includes('*')) throw new Error(`${factory}: allowedOrigins must list exact origins, not "*".`);
}
