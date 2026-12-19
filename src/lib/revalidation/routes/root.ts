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
import { resourceRoutes, routes } from '@/route-paths';
import { AUTH_CONTEXT_CHANGED } from '@/lib/auth/context-binding';
import { CHECKOUT_ACTION_INTENTS } from '@/components/checkout/utils/checkout-context-types';
import {
    getActionPath,
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    isCartSlotEditorNavigation,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    getStoreSelectionRevalidation,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    shouldRefreshContextReadiness,
} from './shared';

/**
 * Mutations that change none of the fields the root loader returns. Skipping them avoids
 * selected-store profile/store lookups and re-serialization of the root payload.
 *
 * Every entry is proven on two axes: (1) the action mutates no root field — it never calls `updateAuth` (so
 * `clientAuth` is untouched) and writes no site/locale/currency cookie; and (2) it is submitted via a non-navigating
 * `useFetcher().submit()` and returns data (not a `redirect`), so root would otherwise revalidate for nothing.
 * Cart/wishlist state reaches the client without the root loader anyway — the basket via the `__sfdc_basket` cookie +
 * `BasketProvider` and the action's own fetcher result, the wishlist via the client-side module-level wishlist store;
 * `basketSnapshot` on the root loader is only an SSR seed, the cookie is the post-hydration source of truth.
 *
 * This is a denylist, NOT an allowlist. The root loader carries `clientAuth`, so the safe default must be to
 * revalidate: a forgotten entry only wastes a payload, whereas a wrongly-skipped auth-relevant mutation would leave
 * `clientAuth` stale (stale header auth state, broken post-login pending-action resume). Only paths proven to touch no
 * root field belong here — notably NOT `setSiteContext` (currency/site/locale), `updateTrackingConsent`,
 * `verifyPasswordlessOtp`, or `postOrderRegister`, each of which changes `clientAuth` or the site context.
 * `updateShopperContext` is deliberately excluded too. The shopper context is a cross-cutting input to every SCAPI
 * response (promotions, pricing, A/B segments); keeping it on the revalidating path is the safe stance. So is
 * `setSelectedStore`: root resolves selectedStoreInfo for the current identity and site.
 */
const ROOT_IRRELEVANT_MUTATIONS: readonly string[] = [
    // Cart & wishlist — state propagates via cookie/provider, never the root loader.
    resourceRoutes.cartItemAdd,
    resourceRoutes.cartItemRemove,
    resourceRoutes.cartItemsRemove,
    resourceRoutes.cartItemUpdate,
    resourceRoutes.cartItemSubstitute,
    resourceRoutes.cartBundleAdd,
    resourceRoutes.cartBundleUpdate,
    resourceRoutes.cartSetAdd,
    resourceRoutes.bonusProductAdd,
    resourceRoutes.promoCodeAdd,
    resourceRoutes.promoCodeRemove,
    resourceRoutes.wishlistAdd,
    resourceRoutes.wishlistRemove,
    // Account & preferences — SCAPI-only mutations, no `updateAuth`, no site-context cookie.
    resourceRoutes.updateMarketingConsent,
    resourceRoutes.paymentMethodAdd,
    resourceRoutes.paymentMethodRemove,
    resourceRoutes.paymentMethodSetDefault,
    resourceRoutes.customerPreferencesUpdate,
    // Pre-auth flows — SLAS calls that issue no session (distinct from verifyPasswordlessOtp, which logs in).
    resourceRoutes.requestPasswordReset,
    resourceRoutes.otpRequest,
    resourceRoutes.otpVerify,
    // Extension actions — same two axes hold. Notably NOT setSelectedStore: the root loader returns `selectedStoreInfo`
    // from the selected-store cookie that action writes, so it must keep revalidating.
    resourceRoutes.cartPickupStoreUpdate,
    resourceRoutes.addReview,
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Delivery slot reservation and confirmation write only SA records and basket custom attrs — no root fields.
    '/resource/delivery-slots',
    '/action/delivery-slot-confirm',
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
];

// Checkout step intents — same two axes as ROOT_IRRELEVANT_MUTATIONS: each step action touches only the basket, no
// `updateAuth`, no site/locale/currency cookie write. Step submissions post back to `/checkout` itself, so they need
// an intent check (below) rather than a path-only match. Derived from CHECKOUT_ACTION_INTENTS so a new step intent
// automatically participates in the skip.
const CHECKOUT_STEP_INTENTS: ReadonlySet<string> = new Set(Object.values(CHECKOUT_ACTION_INTENTS));

/**
 * `shouldRevalidate` policy for the root route. Suppresses the root loader's post-action revalidation only for
 * mutations proven not to affect any root field ({@link ROOT_IRRELEVANT_MUTATIONS}).
 *
 * Store effects override the status-based default: committed/reconciled changes refresh root even
 * after a partial account-save failure; unknown and explicit no-op outcomes do not.
 * Everything else defers to `defaultShouldRevalidate`:
 *
 * - **Commerce navigations and explicit `useRevalidator().revalidate()` calls** retain the default. Only a change
 *   to the cart slot editor's presentation query skips navigation revalidation. This is load-bearing — the checkout login flow and the back/forward `BackNavigationRevalidator` call
 *   `revalidate()` specifically to refresh `clientAuth`, and the currency switch (`set-site-context`) submits an
 *   action whose result the root loader must pick up.
 * - **Unlisted mutations** fall through too, so a new auth-/currency-/locale-affecting action revalidates by default
 *   until it is explicitly proven safe to skip.
 * @see https://reactrouter.com/start/framework/route-module#shouldrevalidate
 */
export function shouldRevalidate({
    currentUrl,
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    nextUrl: slotEditorNextUrl,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    nextUrl: contextReadinessNextUrl,
    formMethod,
    formAction,
    actionResult,
    formData,
    actionStatus,
    defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs): boolean {
    // Other 409s (e.g. store-selection conflicts) must not refresh identity, so the status alone is not enough.
    const authErrorCode = (actionResult as { error?: unknown } | undefined)?.error;
    if (
        (actionStatus === 401 || actionStatus === 409) &&
        (authErrorCode === AUTH_CONTEXT_CHANGED || authErrorCode === 'TAOB_REAUTH_REQUIRED')
    )
        return true;
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    if (isCartSlotEditorNavigation(currentUrl, slotEditorNextUrl, formMethod)) return false;
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    if (formMethod && formMethod !== 'GET') {
        const actionPath = getActionPath(formAction, currentUrl.origin);
        // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
        const storeDecision = actionPath && getStoreSelectionRevalidation(actionPath, actionResult);
        if (typeof storeDecision === 'boolean') return storeDecision;
        // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
        if (!actionPath) {
            return defaultShouldRevalidate;
        }
        if (ROOT_IRRELEVANT_MUTATIONS.includes(actionPath)) {
            return false;
        }
        // Checkout step submissions: post back to `/checkout` itself; dispatch on the `intent` form field.
        if (actionPath.endsWith(routes.checkout)) {
            const intent = formData?.get('intent');
            if (typeof intent === 'string' && CHECKOUT_STEP_INTENTS.has(intent)) {
                return false;
            }
        }
    }

    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    if (shouldRefreshContextReadiness(currentUrl, contextReadinessNextUrl, formMethod)) return true;
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    return defaultShouldRevalidate;
}
