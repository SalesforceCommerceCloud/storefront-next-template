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
 * Per-request Cloudflare-context registry.
 *
 * The Cloudflare runtime can serve concurrent requests from the same isolate, so a plain
 * module-level variable would race between requests. AsyncLocalStorage
 * is the Cloudflare runtime mechanism for request-scoped storage that the
 * `nodejs_compat` flag exposes (already on in our Cloudflare runtime config).
 *
 * The contract:
 *
 *   1. The platform Cloudflare wrapper (`createCloudflareWorker.fetch`) calls
 *      `runWithCloudflareContext(platformContext, () => handler(...))` once at the
 *      top of every request.
 *   2. Anywhere downstream — loaders, middlewares, `createCommerceApiClients`
 *      — `getCloudflareContext()` returns the same instance, or `undefined` on
 *      MRT (where the wrapper never runs).
 *
 * Template code never imports this file. It exists so the SDK can wire
 * Cloudflare integration internally without forcing customers to thread the
 * Cloudflare context through every call site.
 *
 * Both APIs are exported so the wiring is greppable: search for
 * `runWithCloudflareContext` to find the single platform-side call site,
 * search for `getCloudflareContext` to find every SDK consumer.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { CloudflarePlatformContext, CloudflareRequestScope } from './types';
import { registerCloudflareContextGetter, registerCloudflareRequestScopeGetter } from '../scapi-client/cloudflare-wire';

const storage = new AsyncLocalStorage<{ platformContext: CloudflarePlatformContext; scope: CloudflareRequestScope }>();

/**
 * Run `fn` with `platformContext` available to every async descendant via
 * {@link getCloudflareContext}. Called once per request from
 * `createCloudflareWorker.fetch`; the store is automatically cleared when the
 * promise settles.
 *
 * `scope` carries server-only per-request values read from the incoming request (the shopper's IP). It lives only
 * in this request's async context.
 *
 * On MRT this function is never invoked — `createCloudflareWorker` is the
 * Cloudflare-only entry — so MRT consumers always see `getCloudflareContext()`
 * return `undefined`.
 */
export function runWithCloudflareContext<T>(
    platformContext: CloudflarePlatformContext,
    fn: () => Promise<T>,
    scope: CloudflareRequestScope = {}
): Promise<T> {
    return storage.run({ platformContext, scope }, fn);
}

/**
 * Read the Cloudflare context registered for the current request. Returns
 * `undefined` when called outside a Cloudflare request (MRT runtime, top-level
 * module evaluation, tests that haven't wrapped the call site in
 * `runWithCloudflareContext`).
 *
 * Consumers MUST be prepared for `undefined` — receiving it is the
 * signal "no Cloudflare integration available, fall through to default
 * behavior." Throwing on absence would couple every consumer to the
 * Cloudflare runtime.
 */
export function getCloudflareContext(): CloudflarePlatformContext | undefined {
    return storage.getStore()?.platformContext;
}

/** Read the request scope registered with {@link runWithCloudflareContext}, or `undefined` outside one. */
export function getCloudflareRequestScope(): CloudflareRequestScope | undefined {
    return storage.getStore()?.scope;
}

registerCloudflareContextGetter(getCloudflareContext);
registerCloudflareRequestScopeGetter(getCloudflareRequestScope);
