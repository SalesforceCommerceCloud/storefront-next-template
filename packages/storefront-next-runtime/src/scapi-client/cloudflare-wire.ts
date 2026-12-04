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

/**
 * Indirection slot for Cloudflare-context access from the SCAPI client layer.
 *
 * `createClients.ts` needs to probe for a per-request CloudflarePlatformContext to
 * route SCAPI fetches on Cloudflare. But the real registry
 * (`cloudflare/registry.ts`) has a static `import 'node:async_hooks'` that
 * the Cloudflare runtime requires — pulling that into `createClients.ts` would drag
 * `node:async_hooks` into the MRT client bundle (which can't resolve it).
 *
 * This module is the decoupling seam: it exposes a getter slot with zero
 * Node.js dependencies. The Cloudflare registry self-registers into the slot
 * at module-init time (see `registerCloudflareContextGetter` call at the
 * bottom of `cloudflare/registry.ts`). On MRT, nothing ever imports the
 * registry, so the slot stays `undefined` and `getCloudflareContext()` here
 * returns `undefined` — same semantics, no import contamination.
 */

import type { CloudflarePlatformContext, CloudflareRequestScope } from '../cloudflare/types';

/**
 * The key string `…/edge-wire` is a contract: the Platform Worker repo's `scripts/storefront-shim.mjs` reads the same
 * `Symbol.for` key from `globalThis` (`getter`, `localContexts`), so it must not change without that script.
 *
 * Slot state lives on a global key, not in module variables: the `scapi` and `cloudflare` entries are built
 * separately, so each bundle carries its own copy of this module and must still see the same slot.
 */
interface CloudflareWireState {
    getter: (() => CloudflarePlatformContext | undefined) | undefined;
    localContexts: WeakSet<object>;
    /** Optional so a slot created by an older bundle copy (which lacks it) still reads as "no scope". */
    scopeGetter?: () => CloudflareRequestScope | undefined;
}

const STATE_KEY = Symbol.for('@salesforce/storefront-next-runtime/edge-wire');
const globalSlots = globalThis as typeof globalThis & { [STATE_KEY]?: CloudflareWireState };
const state: CloudflareWireState = (globalSlots[STATE_KEY] ??= {
    getter: undefined,
    localContexts: new WeakSet<object>(),
});

export function registerCloudflareContextGetter(fn: () => CloudflarePlatformContext | undefined): void {
    state.getter = fn;
}

export function getCloudflareContext(): CloudflarePlatformContext | undefined {
    return state.getter?.();
}

export function registerCloudflareRequestScopeGetter(fn: () => CloudflareRequestScope | undefined): void {
    state.scopeGetter = fn;
}

/** Server-only values the Cloudflare entry read from the worker `env` and request for the current request. */
export function getCloudflareRequestScope(): CloudflareRequestScope | undefined {
    return state.scopeGetter?.();
}

/**
 * Marks a context as a local-dev stand-in (not a deployed platform context). Tracked in a WeakSet
 * rather than by a property check: the deployed platform context is a remote-call stub, so any
 * property read on it returns a truthy stub.
 */
export function markLocalCloudflareContext(ctx: object): void {
    state.localContexts.add(ctx);
}

/** True only when a deployed platform Cloudflare context is active for this request. */
export function isCloudflareRemote(): boolean {
    const ctx = getCloudflareContext();
    return ctx !== undefined && !state.localContexts.has(ctx);
}
