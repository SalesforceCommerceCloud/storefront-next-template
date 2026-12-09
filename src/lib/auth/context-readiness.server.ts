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
import { createContext, matchPath, type RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { resourceRoutes } from '@/route-paths';
import { buildUrlFromContext } from '@/lib/url.server';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';

/** Why native Shopper Context reconciliation is unavailable; drives the retry copy. */
export type ContextDegradedKind = 'transient' | 'conflict' | 'pending-confirmation';

/** Serializable readiness state exposed to the client. */
export type ContextReadiness =
    | { status: 'ready' }
    | {
          status: 'degraded';
          kind: ContextDegradedKind;
          code: string;
          /** Seconds the shopper should wait before retrying, when the upstream supplied `Retry-After`. */
          retryAfter?: number;
          /** Store id from the shopper's last committed selection. Remembered, not verified. */
          rememberedStoreId?: string;
      };

export type DegradedContextReadiness = Extract<ContextReadiness, { status: 'degraded' }>;

/** What the root loader sends to the browser: the banner needs the kind and wait, never internal codes or store ids. */
export type PublicContextReadiness =
    | { status: 'ready' }
    | { status: 'degraded'; kind: ContextDegradedKind; retryAfter?: number };

/** Drops `code` and `rememberedStoreId` so they stay out of the SSR hydration payload. */
export function toPublicContextReadiness(readiness: ContextReadiness): PublicContextReadiness {
    if (readiness.status === 'ready') return { status: 'ready' };
    return {
        status: 'degraded',
        kind: readiness.kind,
        ...(readiness.retryAfter !== undefined ? { retryAfter: readiness.retryAfter } : {}),
    };
}

/** Code thrown when a context-dependent read is attempted while reconciliation is unavailable. */
export const CONTEXT_DEGRADED_CODE = 'CONTEXT_DEGRADED';

/** The default is shared by every request that records no failure, so it is frozen: set a new value, never edit one. */
export const contextReadinessContext = createContext<ContextReadiness>(Object.freeze({ status: 'ready' }));

/**
 * Page routes that can render context-independent content when reconciliation fails. Everything else
 * (resource routes, actions, cart, checkout, account) keeps the full error, except the actions listed in
 * `isContextIndependentAction`.
 *
 * Matching uses the concrete site/locale prefix of the resolved request (`buildUrlFromContext`), not the route
 * pattern: with a `/:siteId/:localeId` prefix a pattern match would read `/account/orders` as a home page.
 */
const SAFE_BROWSING_SEGMENTS = ['/p/', '/c/'];

/**
 * Generic SCAPI read route that safe-browsing pages call from the browser (for example a PDP's child-product
 * inventory fetch). It sits outside the site/locale prefix. A failure here must not become a route error, or a
 * fetcher on a rendered page replaces the whole page with the error boundary. It is safe to degrade: the SCAPI guard
 * still refuses every read that is not context-independent, and the route returns that refusal as a structured error.
 */
const SAFE_BROWSING_RESOURCE_PREFIX = '/resource/api/client/';

/** Failures that mean the shopper's configuration is rejected rather than temporarily unreachable. */
const CONFLICT_CODES = new Set([
    'INVALID_STORE',
    'INVALID_STORE_MAPPING',
    'INVALID_STORE_INFO',
    'STORE_NOT_ELIGIBLE',
    'STORE_CONTEXT_REJECTED',
    'NATIVE_STORE_CONTEXT_CONFLICT',
]);

/** Failures that must keep the existing recovery path because credentials, not context, are the problem. */
const NON_DEGRADABLE_CODES = new Set(['STORE_CONTEXT_AUTH_REQUIRED']);

/** True for document or client-navigation (`.data`) GET/HEAD requests on a safe-browsing page route. */
export function isSafeBrowsingRequest(request: Request, context: Readonly<RouterContextProvider>): boolean {
    if (request.method !== 'GET' && request.method !== 'HEAD') return false;
    const pathname =
        new URL(request.url).pathname
            .replace(/\.data$/, '')
            .replace(/\/_root$/, '')
            .replace(/\/+$/, '') || '/';
    const base = buildUrlFromContext('/search', context).replace(/\/search$/, '');
    return (
        pathname.startsWith(SAFE_BROWSING_RESOURCE_PREFIX) ||
        pathname === '/' ||
        pathname === (base || '/') ||
        pathname === `${base}/search` ||
        SAFE_BROWSING_SEGMENTS.some(
            (segment) => pathname.startsWith(`${base}${segment}`) && pathname.length > base.length + segment.length
        )
    );
}

/** True for a POST to `route`, with or without the configured site/locale URL prefix and the `.data` suffix. */
export function isActionRoute(request: Request, context: Readonly<RouterContextProvider>, route: string): boolean {
    if (request.method !== 'POST') return false;
    const pathname = new URL(request.url).pathname.replace(/\.data$/, '');
    const prefix = getConfig(context).url?.prefix;
    return [route, ...(prefix ? [`${prefix.replace(/\/+$/, '')}${route}`] : [])].some(
        (pattern) => matchPath(pattern, pathname) !== null
    );
}

/**
 * The only actions that may proceed when reconciliation fails, besides safe-browsing page reads. They never read or
 * write store-dependent data. Consent is global to the shopper: refusing it would turn a store outage into a
 * full-page error from the banner. Every other action keeps the full error.
 */
export function isContextIndependentAction(request: Request, context: Readonly<RouterContextProvider>): boolean {
    return isActionRoute(request, context, resourceRoutes.updateTrackingConsent);
}

/**
 * Classifies a reconciliation failure, or returns `null` when it must not degrade.
 *
 * An unknown code degrades as `transient` on purpose (open allowlist). Degrading only exposes context-independent
 * catalog content: the SCAPI guard stays fail-closed for everything store-dependent, so a new upstream outage code
 * costs the shopper prices and stock, not data. A closed allowlist would turn each new code back into a full error
 * page. Add a code to `NON_DEGRADABLE_CODES` when a failure is about credentials, or to `CONFLICT_CODES` when retrying
 * cannot help.
 */
export function classifyContextFailure(
    code: string,
    options: { pendingConfirmation?: boolean; retryAfter?: string | null; rememberedStoreId?: string } = {}
): DegradedContextReadiness | null {
    if (NON_DEGRADABLE_CODES.has(code)) return null;
    const retryAfter = parseRetryAfter(options.retryAfter);
    return {
        status: 'degraded',
        kind:
            options.pendingConfirmation || code === 'STORE_CHANGE_CONFIRMATION_REQUIRED'
                ? 'pending-confirmation'
                : CONFLICT_CODES.has(code)
                  ? 'conflict'
                  : 'transient',
        code,
        ...(retryAfter !== undefined ? { retryAfter } : {}),
        ...(options.rememberedStoreId ? { rememberedStoreId: options.rememberedStoreId } : {}),
    };
}

/** Accepts delta-seconds or an HTTP date; bounded so an upstream value cannot disable retry for long. */
function parseRetryAfter(value: string | null | undefined): number | undefined {
    if (!value) return undefined;
    const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 300) : undefined;
}

export function getContextReadiness(context: Readonly<RouterContextProvider>): ContextReadiness {
    // `?? ready` tolerates partial contexts (tests, tooling) that do not seed the default.
    return context.get(contextReadinessContext) ?? { status: 'ready' };
}

export function isContextDegraded(context: Readonly<RouterContextProvider>): boolean {
    return getContextReadiness(context).status === 'degraded';
}

export function setContextDegraded(
    context: Readonly<RouterContextProvider>,
    readiness: DegradedContextReadiness
): void {
    context.set(contextReadinessContext, readiness);
}

/** Error raised when a context-dependent SCAPI read is attempted while reconciliation is unavailable. */
export function contextDegradedError(): CommerceContextError {
    return new CommerceContextError(CONTEXT_DEGRADED_CODE, 503);
}
