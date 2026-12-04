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
import { getCloudflareContext } from './cloudflare-wire';
import { abortable } from './abortable';

/**
 * Build a `fetch`-shaped function that routes every SCAPI request
 * through `platformContext.fetchScapi`.
 *
 * The platform owns the SLAS pool token, observability wiring and
 * direct-vs-proxy transport selection. This
 * adapter unwraps `openapi-fetch`'s `Request` argument into the
 * `(pathAndQuery, init)` shape the platform RpcTarget expects.
 *
 * Three concerns the wrapper handles that a naive `(req) => fetchScapi(req.url)` would miss:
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
 *   3. **Abort semantics.** `fetchScapi` is an RPC with primitive-only
 *      arguments, so an `AbortSignal` cannot cross it. The caller's signal
 *      (`init.signal`, else the one carried on a `Request` input) is raced
 *      against body buffering and the call instead: on abort the returned
 *      promise rejects with the signal's reason, the platform call is not
 *      started if the abort came first, and a call already started is left
 *      to finish on its own. Timeouts and caller aborts therefore behave as they do
 *      on a runtime whose `fetch` honours the signal, except that the
 *      upstream request is not cancelled.
 */
export function createCloudflareScapiFetch(
    platformContext: Pick<CloudflarePlatformContext, 'fetchScapi'>
): typeof fetch {
    return async (input, init) => {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        signal?.throwIfAborted();
        const req = input instanceof Request ? input : new Request(input as string, init);
        const url = new URL(req.url);
        const pathAndQuery = url.pathname + url.search;

        const headers: Record<string, string> = {};
        req.headers.forEach((v, k) => {
            headers[k] = v;
        });

        const hasBody = req.headers.has('content-type');
        const body = hasBody ? await abortable(req.clone().text(), signal) : undefined;

        return abortable(
            platformContext.fetchScapi(pathAndQuery, {
                method: req.method || 'GET',
                headers,
                body,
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
 * platform's `fetchScapi`.
 *
 * Building the wrapper with `wrapPlatformFetch` (rather than closing over
 * `globalThis.fetch` directly) fixes this: off-Cloudflare nothing changes, and
 * on Cloudflare the wrapper's real network call becomes `fetchScapi`.
 * `createCommerceApiClients` replaces a wrapper that was not built this way by
 * `fetchScapi` on Cloudflare, dropping its layers.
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
 * `layer` receives the transport, which is the platform's `fetchScapi` on Cloudflare and `globalThis.fetch`
 * elsewhere, and returns the fetch that wraps it. Where a Cloudflare context is registered, the result is marked as
 * built on the platform transport, so `createCommerceApiClients` uses it as given there. Any other `fetch` option,
 * and a fetch built where no context was registered, is replaced there by the platform's `fetchScapi`, because it
 * would reach the SCAPI host directly.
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
