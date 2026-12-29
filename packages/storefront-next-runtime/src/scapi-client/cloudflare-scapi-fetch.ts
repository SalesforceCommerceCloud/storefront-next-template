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

import type { CloudflarePlatformContext } from '../cloudflare/types';
import { SCAPI_METHODS, type CloudflareScapiMethod } from './scapi-methods';
import { getCloudflareContext, getCloudflareRequestScope } from './cloudflare-wire';
import { abortable } from './abortable';

/**
 * The request's method as `scapi.fetch` takes it: upper case, and one SCAPI uses. `Request` upper-cases most
 * standard methods but not `patch`, so this does it for all of them.
 */
function toScapiMethod(method: string): CloudflareScapiMethod {
    const upper = (method || 'GET').toUpperCase();
    if (!(SCAPI_METHODS as readonly string[]).includes(upper)) {
        throw new TypeError(`Unsupported SCAPI method: ${upper}`);
    }
    return upper as CloudflareScapiMethod;
}

/** Every SLAS endpoint lives under this base path (see `BUILT_IN_CLIENT_DEFAULTS.shopperLogin`). */
const SLAS_BASE_PATH = '/shopper/auth/';

/**
 * SLAS requests carry the private-client secret (`Authorization: Basic …`) or shopper
 * credentials, so they go straight from the user worker to SLAS and never cross the
 * platform boundary.
 */
function isSlasRequest(url: URL): boolean {
    return url.pathname.includes(SLAS_BASE_PATH);
}

/**
 * Add the shopper's IP to `sfdc_shopper_context` on client-context (CCT) guest requests.
 *
 * A CCT identifies the SLAS client, not the shopper, so SCAPI takes shopper identity from headers.
 * The runtime sets `sfdc_usid` only on CCT requests (see `createClient.ts`), which makes it the
 * marker here. A caller-supplied `sfdc_shopper_context` is kept; `clientIp` is added only when the
 * existing value is a JSON object that doesn't set one.
 */
function withShopperContext(headers: Record<string, string>): void {
    if (!headers.sfdc_usid) return;
    const clientIp = getCloudflareRequestScope()?.clientIp;
    if (!clientIp) return;

    const existing = headers.sfdc_shopper_context;
    if (existing === undefined) {
        headers.sfdc_shopper_context = JSON.stringify({ clientIp });
        return;
    }
    try {
        const parsed: unknown = JSON.parse(existing);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && !('clientIp' in parsed)) {
            headers.sfdc_shopper_context = JSON.stringify({ ...parsed, clientIp });
        }
    } catch {
        // Not JSON: leave the caller's value untouched.
    }
}

/**
 * Build a `fetch`-shaped function for SCAPI on Cloudflare.
 *
 * - **SLAS** (`/shopper/auth/…`) goes directly to SLAS via `globalThis.fetch`. Those requests
 *   carry the client secret or shopper credentials, which must never reach the platform worker.
 * - **Everything else** goes through `platformContext.scapi.fetch`. The caller owns the
 *   token: the request must already carry `Authorization` (the shopper's token, or the CCT
 *   for client-context guests), and the platform forwards it unchanged. A request with no
 *   `Authorization` is an auth bug, so it is rejected rather than sent unauthenticated.
 *   CCT guest requests also get `sfdc_shopper_context` with the shopper's `cf-connecting-ip`.
 *
 * Three concerns the `scapi.fetch` path handles that a naive `(req) => scapi.fetch(req.url)` would miss:
 *
 *   1. **URL stripping.** SDK clients build absolute URLs like
 *      `https://{shortCode}.{domain}/path?query`. The platform RpcTarget
 *      rebuilds the absolute form from its bound SCAPI config, so it
 *      only wants the `/path?query` portion.
 *   2. **Body presence detection.** `openapi-fetch` (and every
 *      well-behaved HTTP client) only sets `Content-Type` when it has
 *      a body to serialize. Method-based heuristics
 *      (`!== 'GET' && !== 'HEAD'`) and `req.body !== null` both
 *      produce empty-string bodies for bodyless DELETE/POST calls;
 *      the Cloudflare runtime's native fetch then stamps
 *      `Content-Type: text/plain;charset=UTF-8` on the wire and SCAPI
 *      rejects with 415. Presence of `Content-Type` is the
 *      authoritative signal that a body actually exists.
 *   3. **Abort semantics.** The caller's signal (`init.signal`, else the one
 *      carried on a `Request` input) is passed to `scapi.fetch`, and crosses
 *      the RPC boundary to the platform, which stops its own request to SCAPI
 *      when the signal aborts. It is also raced against body buffering and the
 *      call, so the returned promise rejects with the signal's reason as soon
 *      as the signal aborts, and the platform call is not started if the abort
 *      came first.
 *
 * The method must be one of `SCAPI_METHODS`; any other method rejects with a `TypeError` before anything is sent.
 */
export function createCloudflareScapiFetch(platformContext: Pick<CloudflarePlatformContext, 'scapi'>): typeof fetch {
    return async (input, init) => {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        signal?.throwIfAborted();
        const req = input instanceof Request ? input : new Request(input as string, init);
        const url = new URL(req.url);

        if (isSlasRequest(url)) {
            // Read `globalThis.fetch` per call, not at construction, so stubs installed later are honoured.
            return globalThis.fetch(input, init);
        }

        const pathAndQuery = url.pathname + url.search;
        const method = toScapiMethod(req.method);

        const headers: Record<string, string> = {};
        // Lowercase keys so the checks below hold even where `Headers` does not normalize names.
        req.headers.forEach((v, k) => {
            headers[k.toLowerCase()] = v;
        });
        // Fail closed if `isSlasRequest` ever misses a SLAS request: the platform only receives the shopper's own
        // bearer token, never client credentials (`Basic`, or `x-slas-client-auth` on credentials login).
        // Errors name the path only: header values, query strings, and bodies can carry secrets or shopper data.
        if (!headers.authorization) {
            throw new Error(`SCAPI request to ${url.pathname} has no Authorization header`);
        }
        if (!/^Bearer\s/i.test(headers.authorization)) {
            throw new Error(`SCAPI request to ${url.pathname} must use a Bearer token`);
        }
        if ('x-slas-client-auth' in headers) {
            throw new Error(`SCAPI request to ${url.pathname} must not carry SLAS client credentials`);
        }
        withShopperContext(headers);

        const hasBody = req.headers.has('content-type');
        const body = hasBody ? await abortable(req.clone().text(), signal) : undefined;

        return abortable(
            platformContext.scapi.fetch(pathAndQuery, {
                method,
                headers,
                body,
                ...(signal ? { signal } : {}),
            }),
            signal
        );
    };
}

/**
 * Resolve the `fetch` that belongs at the innermost layer of a SCAPI
 * client's fetch pipeline: `createCloudflareScapiFetch` for the registered Cloudflare
 * context when one exists, otherwise `fallback` unchanged.
 *
 * `createCommerceApiClients` and `createOpenApiFetchClient` each resolve
 * this exact choice already — this function is the one place that logic
 * lives. A caller that layers its own fetch wrapper (timeouts, request-scoped
 * dedupe, counting) builds it with `wrapPlatformFetch`, which resolves the
 * transport here and marks the result so that `createCommerceApiClients` keeps
 * it on Cloudflare.
 *
 * # Why a layered fetch must be built on the platform transport
 *
 * `createOpenApiFetchClient` only auto-wires Cloudflare routing when its caller
 * passes **no** explicit `fetch` — an explicit `fetch` always wins, so
 * tests and intentional opt-outs keep working. A wrapper built by closing
 * over `globalThis.fetch` directly (timeouts, request-scoped dedupe,
 * health observation, …) is always "explicit" from
 * `createOpenApiFetchClient`'s point of view, so it would silently defeat
 * Cloudflare auto-wiring for every call that goes through it — on Cloudflare, those
 * calls would reach the real SCAPI host directly instead of the
 * platform's `scapi.fetch`.
 *
 * Building the wrapper with `wrapPlatformFetch` (rather than closing over
 * `globalThis.fetch` directly) fixes this: off-Cloudflare nothing changes, and
 * on Cloudflare the wrapper's real network call becomes `scapi.fetch` (or a
 * direct fetch for SLAS). `createCommerceApiClients` replaces a wrapper that
 * was not built this way by the platform transport on Cloudflare, dropping its
 * layers.
 *
 * @param fallback - The fetch to use when no Cloudflare context is registered. Omit for `createOpenApiFetchClient`'s
 *   own "no override" case, which falls through to `openapi-fetch`'s own default.
 */
export function resolvePlatformFetch(fallback: typeof fetch): typeof fetch;
export function resolvePlatformFetch(fallback?: typeof fetch): typeof fetch | undefined;
export function resolvePlatformFetch(fallback?: typeof fetch): typeof fetch | undefined {
    const platformContext = getCloudflareContext();
    return platformContext ? createCloudflareScapiFetch(platformContext) : fallback;
}

const platformBasedFetches = new WeakSet<typeof fetch>();

/**
 * Builds a `fetch` for `createCommerceApiClients` (and `createOpenApiFetchClient`) from a layer around the runtime's
 * own transport: timeouts, request-scoped dedupe, counting and the like. Pass the result as the `fetch` option.
 *
 * `layer` receives the transport and returns the fetch that wraps it. Elsewhere the transport is `globalThis.fetch`.
 * On Cloudflare it is `createCloudflareScapiFetch`, which sends SLAS calls directly to SLAS and everything else
 * through the platform's `scapi.fetch`. Where a Cloudflare context is registered, the result is marked as built on
 * the platform transport, so `createCommerceApiClients` uses it as given there. Any other `fetch` option, and a fetch
 * built where no context was registered, is replaced there by the platform transport, because it would reach the
 * SCAPI host directly.
 *
 * Call it inside the request, where the Cloudflare context is registered: the transport is chosen when `wrapPlatformFetch`
 * runs. Off Cloudflare, `globalThis.fetch` itself is read when each call is made. A layer that never calls the
 * transport answers the request itself; nothing prevents that.
 *
 * @param layer - receives the transport and returns the fetch that builds on it
 */
export function wrapPlatformFetch(layer: (transport: typeof fetch) => typeof fetch): typeof fetch {
    const wrapped = layer(resolvePlatformFetch((input, init) => globalThis.fetch(input, init)));
    if (getCloudflareContext()) platformBasedFetches.add(wrapped);
    return wrapped;
}

/** Whether `candidate` was built by `wrapPlatformFetch` where a Cloudflare context was registered, on the platform transport. */
export function isPlatformBasedFetch(candidate: typeof fetch): boolean {
    return platformBasedFetches.has(candidate);
}
