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
import { readTierChannelOverride } from './tier-channel';
import { getCloudflareContext } from './cloudflare-wire';
import { abortable } from './abortable';

/**
 * Build a `fetch`-shaped function that routes every SCAPI request
 * through `platformContext.fetchScapi`.
 *
 * The platform owns the SLAS pool token, observability wiring,
 * direct-vs-proxy transport selection, and the SCAPI cache. This
 * adapter unwraps `openapi-fetch`'s `Request` argument into the
 * `(pathAndQuery, init)` shape the platform RpcTarget expects.
 *
 * Four concerns the wrapper handles that a naive `(req) => fetchScapi(req.url)` would miss:
 *
 *   1. **URL stripping.** SDK clients build absolute URLs like
 *      `https://{shortCode}.{domain}/path?query`. The platform RpcTarget
 *      rebuilds the absolute form from its bound SCAPI config, so it
 *      only wants the `/path?query` portion.
 *   2. **Tier-channel read.** Per-call cache-tier/TTL overrides never
 *      touch the wire — `createClient.ts` attaches them to this exact
 *      `Request` instance via the non-header channel in
 *      `tier-channel.ts` (see that module for why not a header). This
 *      adapter reads the override back off and forwards it as the
 *      `tier`/`freshMs`/`staleMs` options `fetchScapi` expects.
 *   3. **Body presence detection.** `openapi-fetch` (and every
 *      well-behaved HTTP client) only sets `Content-Type` when it has
 *      a body to serialize. Method-based heuristics
 *      (`!== 'GET' && !== 'HEAD'`) and `req.body !== null` both
 *      produce empty-string bodies for bodyless DELETE/POST calls;
 *      the Cloudflare runtime's native fetch then stamps
 *      `Content-Type: text/plain;charset=UTF-8` on the wire and SCAPI
 *      rejects with 415. Presence of `Content-Type` is the
 *      authoritative signal that a body actually exists.
 *   4. **Abort semantics.** `fetchScapi` is an RPC with primitive-only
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

        const override = readTierChannelOverride(req);

        const hasBody = req.headers.has('content-type');
        const body = hasBody ? await abortable(req.clone().text(), signal) : undefined;

        return abortable(
            platformContext.fetchScapi(pathAndQuery, {
                method: req.method || 'GET',
                headers,
                body,
                ...(override?.tier !== undefined && { tier: override.tier }),
                ...(override?.freshMs !== undefined && { freshMs: override.freshMs }),
                ...(override?.staleMs !== undefined && { staleMs: override.staleMs }),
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
 * lives, so both (and any caller building its own fetch wrapper, like the
 * template's request-scoped dedupe) stay in sync.
 *
 * # Why callers that layer their own fetch wrapper should use this
 *
 * `createOpenApiFetchClient` only auto-wires Cloudflare routing when its caller
 * passes **no** explicit `fetch` — an explicit `fetch` always wins, so
 * tests and intentional opt-outs keep working. A wrapper built by closing
 * over `globalThis.fetch` directly (timeouts, request-scoped dedupe,
 * health observation, …) is always "explicit" from
 * `createOpenApiFetchClient`'s point of view, so it would silently defeat
 * Cloudflare auto-wiring for every call that goes through it — on Cloudflare, those
 * calls would reach the real SCAPI host directly instead of the
 * platform's `fetchScapi`, bypassing its cache and the per-call
 * tier/TTL channel entirely.
 *
 * Calling `resolvePlatformFetch(globalThis.fetch)` as the *base* of such
 * a wrapper (rather than closing over `globalThis.fetch` directly) fixes
 * this: off-Cloudflare nothing changes, and on Cloudflare the wrapper's real network
 * call becomes `fetchScapi`, carrying through whatever tier/TTL override
 * the tier channel attached to the request.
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
