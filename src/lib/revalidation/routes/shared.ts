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
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { isMatchingCompletedChange } from '@/extensions/store-locator/lib/completed-change';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import type { ShouldRevalidateFunctionArgs } from 'react-router';
import { resourceRoutes, routes } from '@/route-paths';
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
import { CART_SLOT_QUERY_PARAM } from '@/lib/cart/cart-slot-query';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { getConfig } from '@salesforce/storefront-next-runtime/config';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { isNativeStoreSelectionEnabled } from '@/lib/shopper-context/store-selection';

/**
 * @fileoverview Shared helpers for the `shouldRevalidate` policies in this folder.
 *
 * The request-wide dimensions a suppress-by-default policy MUST let through. A policy that opts a route out of React
 * Router's blanket post-action revalidation (an allowlist gate, as on home and the product listing pages) takes on the
 * burden of re-admitting every mutation that changes data the loader reads through an ambient input rather than the
 * URL. Revalidate-by-default policies normally inherit these; committed store effects must also override error-status defaults.
 *
 * Two ambient dimensions are modeled here, exposed both separately and as a combined predicate so each consumer admits
 * exactly the dimensions its loader is sensitive to:
 *
 * - **Context** ({@link isContextMutation}) — `set-site-context` (currency → per-currency SCAPI prices; site/locale
 *   switches hard-reload and bypass `shouldRevalidate`) and `update-shopper-context` (a cross-cutting input to every
 *   SCAPI response: pricing, promotions, A/B segments). These are unprefixed `/action/*` resource routes, matched
 *   exactly.
 * - **Auth identity** ({@link isIdentityMutation}) — password, OTP, passkey and registration completion, plus logout. An identity transition re-scopes
 *   every customer-scoped read and any customer-group-scoped SCAPI output (pricing / promotions) a page loader reads.
 *   These are site/locale-prefixed (`buildUrl` prefixes them; they are not in `url.excludeRoutes`), so they are matched
 *   on the trailing path segment, anchored on a leading slash so a route like `/account/auto-logout` cannot match
 *   `/logout`. (Wishlist eviction rides the `_app` shell's client-auth binding, not a loader value.)
 *
 * {@link isAmbientMutation} is the union — the right gate for a page loader that stays matched across an identity
 * redirect back to its own route (home, the product listing pages), so it must re-run to refresh customer-group-scoped
 * reads. The resource-route fetcher policy (`api-client.ts`) admits {@link isContextMutation} only: identity routes
 * navigate away and the basket it governs is re-seeded server-side on that redirect, so a fetcher reload is redundant.
 *
 * Not modeled here, by design — a suppress-by-default policy must justify each omission against the route's loader:
 * `cartPickupStoreUpdate` (shipment-only changes) and
 * `updateTrackingConsent` (consent → personalization; coupling unsettled). A policy whose loader reads store-scoped or
 * consent-gated data must enumerate those itself.
 */

/** Context — currency / shopper-context, unprefixed `/action/*` resource routes, matched by exact path. */
const CONTEXT_MUTATIONS: readonly string[] = [resourceRoutes.setSiteContext, resourceRoutes.updateShopperContext];

/** Auth identity — site/locale-prefixed routes, matched on the trailing path segment, anchored on a leading slash. */
const IDENTITY_MUTATIONS: readonly string[] = [
    routes.login,
    routes.signup,
    routes.logout,
    routes.resetPassword,
    resourceRoutes.verifyPasswordlessOtp,
    resourceRoutes.passkeyFinishAuthentication,
    resourceRoutes.postOrderRegister,
];

/**
 * Normalizes a form action to a pathname for comparison: resolves it against the current origin (handling both a bare
 * path and an absolute URL) and drops any trailing query string (e.g. an index-route `?index`). Returns `undefined`
 * when no form action was submitted.
 */
export function getActionPath(formAction: string | undefined, origin: string): string | undefined {
    return formAction ? new URL(formAction, origin).pathname : undefined;
}

// @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
/** A slot-editor location change affects presentation only. */
export function isCartSlotEditorLocation(
    current: { pathname: string; search: string },
    next: { pathname: string; search: string }
): boolean {
    if (!current.pathname.replace(/\/+$/, '').endsWith(routes.cart) || current.pathname !== next.pathname) return false;
    const currentSearch = new URLSearchParams(current.search);
    const nextSearch = new URLSearchParams(next.search);
    if (currentSearch.get(CART_SLOT_QUERY_PARAM) === nextSearch.get(CART_SLOT_QUERY_PARAM)) return false;
    currentSearch.delete(CART_SLOT_QUERY_PARAM);
    nextSearch.delete(CART_SLOT_QUERY_PARAM);
    return currentSearch.toString() === nextSearch.toString();
}

/** A slot-editor URL change never suppresses an explicit refresh or commerce mutation. */
export function isCartSlotEditorNavigation(currentUrl: URL, nextUrl: URL, formMethod?: string): boolean {
    return !formMethod && currentUrl.origin === nextUrl.origin && isCartSlotEditorLocation(currentUrl, nextUrl);
}
// @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

/**
 * Whether a submitted action path changes the request-wide context dimension — currency / shopper context. Exact-match
 * on the unprefixed `/action/*` routes.
 */
export function isContextMutation(actionPath: string): boolean {
    return CONTEXT_MUTATIONS.includes(actionPath);
}

/**
 * Whether a submitted action path completes authentication or logs out. Matches the
 * site/locale-prefixed routes on their anchored trailing segment (leading slash), so `/account/auto-logout` does not
 * match `/logout`.
 */
export function isIdentityMutation(actionPath: string): boolean {
    return IDENTITY_MUTATIONS.some((route) => actionPath === route || actionPath.endsWith(route));
}

/**
 * Whether a submitted action path is one of the ambient dimensions a suppress-by-default page loader must revalidate
 * for (see the module overview): the union of {@link isContextMutation} and {@link isIdentityMutation}.
 */
export function isAmbientMutation(actionPath: string): boolean {
    return isContextMutation(actionPath) || isIdentityMutation(actionPath);
}

// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
/** An uncertain native write must settle through the existing read-only recovery before publishing dependent reads. */
export function isUnsettledStoreSelection(
    actionPath: string,
    actionResult: ShouldRevalidateFunctionArgs['actionResult']
): boolean {
    if (actionResult?.storeChange)
        return (
            actionResult.outcome === 'unknown' ||
            actionResult.effects?.nativeContext === 'unknown' ||
            actionResult.effects?.storeSelection === 'unknown' ||
            !isMatchingCompletedChange(actionResult.storeChange, actionResult.selectedStoreInfo)
        );
    return (
        actionPath === resourceRoutes.setSelectedStore &&
        (actionResult?.outcome === 'unknown' ||
            actionResult?.effects?.storeSelection === 'unknown' ||
            actionResult?.effects?.nativeContext === 'unknown')
    );
}

/** Root/PDP/basket consumers also depend on the selected store's inventory, even without native qualification. */
export function getStoreSelectionRevalidation(
    actionPath: string,
    actionResult: ShouldRevalidateFunctionArgs['actionResult']
): boolean | undefined {
    if (actionResult?.storeChange) return !isUnsettledStoreSelection(actionPath, actionResult);
    if (actionPath !== resourceRoutes.setSelectedStore) return undefined;
    if (isUnsettledStoreSelection(actionPath, actionResult)) return false;
    return (
        actionResult?.effects?.storeSelection !== 'unchanged' || actionResult?.effects?.nativeContext !== 'unchanged'
    );
}

/** Store pricing changes only after the existing owner commits or reconciles native qualification. */
export function isStoreQualificationMutation(
    actionPath: string,
    actionResult: ShouldRevalidateFunctionArgs['actionResult']
): boolean {
    if (actionResult?.storeChange) return getStoreSelectionRevalidation(actionPath, actionResult) === true;
    if (actionPath !== resourceRoutes.setSelectedStore) return false;
    if (isUnsettledStoreSelection(actionPath, actionResult)) return false;
    // Uncertain writes were held above. Refresh committed/reconciled writes and custom contracts
    // conservatively; only an explicit unchanged native context proves no refresh is needed.
    return actionResult?.effects?.nativeContext !== 'unchanged';
}
/** Refresh preparing-store stock after committed/reconciled effects, including partial account-save failures. */
export function isStoreInventoryMutation(
    actionPath: string,
    actionResult: ShouldRevalidateFunctionArgs['actionResult']
): boolean {
    return getStoreSelectionRevalidation(actionPath, actionResult) === true;
}
/**
 * True when a navigation must refresh the root loader so global UI (the degraded banner, its retry and the header's
 * search suggestions) learns whether native Shopper Context reconciliation succeeded for the next page. Root data is
 * otherwise reused across navigations, so a healthy home page followed by a degraded product page, or the reverse,
 * would leave `contextReadiness` stale. Costs one root loader run per navigation, and only when native store
 * selection is enabled (opt-in, off by default); the request's reconciliation call happens either way.
 */
export function shouldRefreshContextReadiness(
    currentUrl: URL,
    nextUrl: URL,
    formMethod: ShouldRevalidateFunctionArgs['formMethod']
): boolean {
    if (formMethod) return false;
    const feature = getConfig().features?.shopperContext;
    if (!feature || !isNativeStoreSelectionEnabled(feature)) return false;
    return currentUrl.pathname !== nextUrl.pathname;
}
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
