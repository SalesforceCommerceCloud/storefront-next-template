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
/** A non-authorizing, site-scoped marker that changes on auth transitions. */
export const WISHLIST_SESSION_COOKIE = '__sfdc_wishlist_session';

export function readWishlistSessionHint(cookieHeader: string, siteId: string): string | null {
    const prefix = `${WISHLIST_SESSION_COOKIE}_${siteId}=`;
    const value = cookieHeader
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(prefix))
        ?.slice(prefix.length);
    return value && /^[A-Za-z0-9_-]+$/.test(value) ? value : null;
}
