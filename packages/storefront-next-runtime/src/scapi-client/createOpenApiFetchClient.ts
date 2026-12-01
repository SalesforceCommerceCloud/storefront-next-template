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

import createBaseClient, { type ClientOptions, type Client } from 'openapi-fetch';
import { resolvePlatformFetch } from './cloudflare-scapi-fetch';

/**
 * Cloudflare-aware wrapper around `openapi-fetch`'s default export.
 *
 * `createCommerceApiClients` auto-wires SCAPI fetch through the
 * platform on Cloudflare, but customer-defined custom-API clients reach
 * `openapi-fetch` directly. This wrapper auto-wires those too — when
 * a Cloudflare context is registered (via `runWithCloudflareContext` from the
 * Cloudflare entry) and the caller passed no explicit `fetch`, the client's
 * `fetch` becomes `createCloudflareScapiFetch(platformContext)`. On MRT (or with no
 * override either way) the wrapper is a pass-through.
 *
 * Explicit `fetch` always wins so tests and unusual setups can opt out
 * without touching the registry — but see
 * {@link resolvePlatformFetch} if the explicit `fetch` is itself a
 * layered wrapper (timeout, dedupe, …) built on `globalThis.fetch`: that
 * wrapper should resolve its own base through the same function, or it
 * will silently defeat this auto-wiring for every call that goes
 * through it.
 */
export function createOpenApiFetchClient<Paths extends object>(
    options: ClientOptions = {}
): Client<Paths, `${string}/${string}`> {
    const effectiveFetch = options.fetch ?? resolvePlatformFetch();
    return createBaseClient<Paths>({
        ...options,
        ...(effectiveFetch && { fetch: effectiveFetch }),
    });
}
