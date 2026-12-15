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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { useCallback } from 'react';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { useAuth } from '@/providers/auth';
import { useStoreCommerceState } from '@/extensions/store-locator/providers/context';
import { isStoreCartReviewEnabled } from '@/extensions/store-locator/lib/store-cart-review/config';
import {
    isFreshMiniCartReview,
    miniCartReviewScope,
    type MiniCartReviewPrefetch,
} from '@/extensions/store-locator/lib/mini-cart-review-prefetch';

/** The open panel accepts only recent, identity/context-scoped consolidated review data. */
export function useMiniCartReviewPrefetch() {
    const config = useConfig();
    const authVersion = useAuth()?.authContextVersion;
    const { site, locale, currency } = useSite();
    const enabled = isStoreCartReviewEnabled(config, currency);
    const contextRevision = useStoreCommerceState()?.contextRevision;
    const scope = miniCartReviewScope(authVersion, site?.id, locale?.id, currency, contextRevision);
    const isFresh = useCallback(
        (entry?: MiniCartReviewPrefetch) => enabled && isFreshMiniCartReview(entry, scope),
        [enabled, scope]
    );
    return { enabled, scope, isFresh };
}
