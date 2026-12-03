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
import Cookies from 'js-cookie';
import { readWishlistSessionHint } from '@/lib/wishlist/session-hint';

/** Detect shopper, site, and consent changes while an analytics event is prepared. */
export function captureAnalyticsSession(siteId: string, getCurrentSite: () => string): () => boolean {
    const marker = readWishlistSessionHint(document.cookie, siteId);
    const consent = Cookies.get('dw_dnt');
    return () =>
        getCurrentSite() === siteId &&
        readWishlistSessionHint(document.cookie, siteId) === marker &&
        Cookies.get('dw_dnt') === consent;
}
