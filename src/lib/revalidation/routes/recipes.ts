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
import {
    getActionPath,
    isAmbientMutation,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    isStoreQualificationMutation,
} from './shared';

/**
 * `shouldRevalidate` policy for the Recipes pages. Neither loader is shopper-scoped, so cart
 * mutations (add, update, remove) must not re-run the loader.
 *
 * Re-run only for ambient mutations (currency / locale switch, login / logout) which change
 * the site context under which ingredient prices are resolved.
 *
 * Plain GET navigations re-run when the pathname changes (e.g. /recipes/a → /recipes/b) or
 * when the `refine` search params change (server-side collection filter via SCAPI). Other
 * search-param changes (e.g. `start` used by the load-more fetcher) are handled by the fetcher
 * directly and do not need to trigger a full revalidation.
 *
 * @see https://reactrouter.com/start/framework/route-module#shouldrevalidate
 */
export function shouldRevalidate({
    currentUrl,
    nextUrl,
    formMethod,
    formAction,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    actionResult,
}: ShouldRevalidateFunctionArgs): boolean {
    if (formMethod && formMethod !== 'GET') {
        const actionPath = getActionPath(formAction, currentUrl.origin);
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        if (actionPath && isStoreQualificationMutation(actionPath, actionResult)) return true;
        if (actionPath && isAmbientMutation(actionPath)) return true;
        return false;
    }
    if (currentUrl.pathname !== nextUrl.pathname) return true;
    // Revalidate when the active refinements change (server-side filter).
    const currentRefine = currentUrl.searchParams.getAll('refine').sort().join('\0');
    const nextRefine = nextUrl.searchParams.getAll('refine').sort().join('\0');
    return currentRefine !== nextRefine;
}
