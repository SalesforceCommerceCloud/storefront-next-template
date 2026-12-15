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
import type { ShouldRevalidateFunctionArgs } from 'react-router';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getSearchWithoutClientOnlyParams } from '@/hooks/use-filters-panel-state';
import { resourceRoutes } from '@/route-paths';
import {
    getActionPath,
    isAmbientMutation,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    isStoreInventoryMutation,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    isStoreQualificationMutation,
} from './shared';

/**
 * Shared `shouldRevalidate` policy for the product listing pages (category + search). Both routes derive their data
 * from the URL, site context and preparing-store selection, so the loader refreshes when those inputs change.
 *
 * Two cases are suppressed beyond React Router's default:
 *
 * 1. **Client-only param toggles.** The filters-panel open/closed flag and pending-action params live in the URL for
 *    shareability but never affect server data. A navigation that touches only those, is skipped.
 * 2. **Listing-irrelevant mutations.** A non-`GET` submission triggers RR's default post-action revalidation, but
 *    cart/wishlist/etc. mutations don't change listing data — cart state propagates via the `__sfdc_basket` cookie
 *    and the action's own fetcher result, wishlist via the client-side module-level store. Only the shared
 *    {@link isAmbientMutation} dimensions are allowed to revalidate: currency / shopper-context change the
 *    loader's SCAPI prices and promotions, and an auth identity transition (login / signup / logout) changes
 *    customer-group-scoped SCAPI output (pricing / promotions). A submission with no resolvable `formAction`
 *    cannot be confirmed as an ambient dimension, so it is skipped too. (Wishlist eviction is handled by the
 *    `_app` shell from client auth, not this loader.)
 *
 * Committed/reconciled store effects also invalidate stock and refinements after a failed account-default save.
 * Uncertain effects wait for the existing recovery; preference-only changes do not change stock.
 *
 * Everything else falls through to `defaultShouldRevalidate`, so genuine navigations (new query, refinement, sort,
 * page) and explicit `useRevalidator()` calls (no `formMethod`) behave normally.
 */
export function shouldRevalidate({
    currentUrl,
    nextUrl,
    formMethod,
    formAction,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    actionResult,
    defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs): boolean {
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    // A verified operation wins even when the shopper toggled a panel during its response.
    if (formMethod && formMethod !== 'GET' && actionResult?.storeChange) {
        const path = getActionPath(formAction, currentUrl.origin);
        if (path) return isStoreQualificationMutation(path, actionResult);
    }
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    // Client-only param toggles (filters panel, pending action)
    const clientOnlyParamsChanged =
        currentUrl.pathname === nextUrl.pathname &&
        currentUrl.search !== nextUrl.search &&
        getSearchWithoutClientOnlyParams(currentUrl.search) === getSearchWithoutClientOnlyParams(nextUrl.search);
    if (clientOnlyParamsChanged) {
        return false;
    }

    // A mutation submitted from the listing (formMethod is set and non-GET). Skip the revalidation unless the action
    // is one of the ambient dimensions that actually changes listing data. An unclassifiable submission (no
    // `formAction`) cannot be confirmed as an ambient dimension, so it is skipped too.
    if (formMethod && formMethod !== 'GET') {
        const actionPath = getActionPath(formAction, currentUrl.origin);
        // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
        if (
            actionPath &&
            (isStoreQualificationMutation(actionPath, actionResult) ||
                (getConfig().features?.localInventory?.enabled && isStoreInventoryMutation(actionPath, actionResult)))
        )
            return true;
        // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
        if (!actionPath || (!isAmbientMutation(actionPath) && actionPath !== resourceRoutes.cartPickupStoreUpdate)) {
            return false;
        }
    }

    return defaultShouldRevalidate;
}
