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

import type { ScapiCacheTier } from './tiered-promise';

/**
 * Non-header channel that carries a per-call SCAPI cache tier/TTL
 * override from `createClient.ts`'s `executeOperation` through to
 * `createCloudflareScapiFetch` — the one place a request actually leaves this
 * isolate.
 *
 * # Why not headers
 *
 * `tier`/`freshMs`/`staleMs` are `fetchScapi` RPC options the platform
 * consumes directly — they were never meant to go out over the wire to
 * SCAPI. The previous implementation stamped them as `X-Sfnext-*`
 * headers in `executeOperation` and stripped the headers back off in
 * `createCloudflareScapiFetch`, which meant off-Cloudflare (MRT, where no RpcTarget
 * intercepts the request) the headers leaked straight through to SCAPI.
 * This module replaces that round trip with a channel that never
 * touches an outgoing header at all.
 *
 * # Why not a WeakMap keyed by the Request
 *
 * `executeOperation` doesn't have the `Request` instance — openapi-fetch
 * builds it internally from `(path, fetchOptions)`. Global middleware
 * (anything registered via a client's `.use()`, including this SDK's
 * own org-id-rewrite middleware in `createClients.ts`) is free to
 * REPLACE that instance before our custom `fetch` ever sees it
 * (`onRequest` returning a `new Request(...)` swaps the reference a
 * later middleware — or `fetch` itself — receives). A WeakMap populated
 * before middleware runs would miss on a replaced instance.
 *
 * # The mechanism
 *
 * {@link createTierChannelMiddleware} builds a per-call, REQUEST-level
 * openapi-fetch middleware — passed via `fetchOptions.middleware`, never
 * via `.use()` (which would register it globally for every call made
 * through that client). openapi-fetch always runs request-level
 * middleware after every global one (`finalMiddlewares =
 * [...globalMiddlewares, ...requestMiddlewares]`), so by the time ours
 * runs, `request` is guaranteed to be whichever instance survived every
 * earlier middleware — the exact instance that reaches our custom
 * `fetch` next. Its `onRequest` stamps a module-private `Symbol`-keyed
 * own-property directly onto that instance (mutating in place, the same
 * way openapi-fetch's own "add custom parameters to Request" step
 * does), and {@link readTierChannelOverride} reads it back off the exact
 * same `Request` object `createCloudflareScapiFetch` receives as `input`.
 */

/** Per-call tier/TTL override carried through the channel. No `groupId` — cache-key material is exclusively server-resolved. */
export interface TierChannelOverride {
    tier?: ScapiCacheTier;
    freshMs?: number;
    staleMs?: number;
}

const TIER_CHANNEL = Symbol('sfnext.tierChannel');

/** Minimal shape of the openapi-fetch `Middleware` this module needs — avoids a dependency on its exported type. */
interface TierChannelMiddleware {
    onRequest(ctx: { request: Request }): void;
}

/**
 * Build a one-shot, per-call openapi-fetch middleware that stamps
 * `override` onto whatever `Request` instance it receives. Pass it via
 * `fetchOptions.middleware: [createTierChannelMiddleware(override)]` —
 * passing it to `.use()` instead would apply it to every call the
 * client ever makes.
 */
export function createTierChannelMiddleware(override: TierChannelOverride): TierChannelMiddleware {
    return {
        onRequest({ request }) {
            (request as unknown as Record<symbol, TierChannelOverride>)[TIER_CHANNEL] = override;
        },
    };
}

/** Read back the override stamped by {@link createTierChannelMiddleware}, or `undefined` if none was set. */
export function readTierChannelOverride(request: Request): TierChannelOverride | undefined {
    return (request as unknown as Record<symbol, TierChannelOverride>)[TIER_CHANNEL];
}
