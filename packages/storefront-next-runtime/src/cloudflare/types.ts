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
import { createContext } from 'react-router';

/**
 * Mirrors the binding contract with the Cloudflare Workers-for-Platforms platform worker, which
 * injects it into the user worker as `env.EDGE`. Wire names (`env.EDGE`, RPC method names) are fixed
 * externally and must not be renamed; the TypeScript names are free to change.
 *
 * CloudflarePlatformContext — shared contract between the two ways the template can
 * reach platform services:
 *
 * 1. In production, the platform worker passes its RPC target to the user worker
 *    as `env.EDGE`.
 *
 * 2. In local dev (`sfnext cloudflare dev`), the SDK-hosted Cloudflare entry
 *    (`createCloudflareWorker`) constructs a `LocalCloudflarePlatformContext` in the
 *    `import.meta.env.DEV` branch. It implements the same interface as a
 *    plain class against emulator-bound state + direct HTTPS fetch to SCAPI.
 *
 * Shopper authentication is not part of this contract. SLAS runs in the user worker with the
 * SDK's standard auth helpers, the same as on MRT Lambda: SLAS calls go directly to SLAS, and every
 * `fetchScapi` call carries the shopper's own `Authorization` header. The SLAS client secret never
 * crosses this boundary.
 *
 * Template loaders and middleware read a single `cloudflareContextKey` off
 * the `RouterContextProvider` — they don't know or care which
 * implementation they have. Production and development are the same
 * codepath.
 *
 * All URLs constructed from `getScapiDomain()` / `getScapiShortCode()`
 * — never hardcode the public `api.commercecloud.salesforce.com` host,
 * as real deployments use ECDN-proxied non-standard domains.
 */
export interface CloudflarePlatformContext {
    /** Pre-assembled SCAPI clients (already authorized). */
    getClients(): unknown;
    /**
     * SCAPI fetch routed through the platform's proxy transport.
     * Returns a `Response` so SDK clients see a normal HTTP shape.
     * The caller supplies `Authorization` in `options.headers`; the platform
     * forwards it and does not add a token of its own. SLAS (`/shopper/auth/`)
     * requests must not be sent here — they carry the client secret.
     * The caching layer is intentionally absent from this surface —
     * the platform chooses when (and how) to add caching in front of
     * this call. Template code shouldn't assume or care.
     *
     * On a production `CloudflarePlatformContext`, can throw an `RealmConfigError`
     * (`./realm-config-error.ts`) — same realm-config throw behavior as
     * `getOrgId()`.
     */
    fetchScapi(
        path: string,
        options?: {
            method?: string;
            body?: string;
            headers?: Record<string, string>;
        }
    ): Promise<Response>;

    getSiteId(): string;
    getLocale(): string;
    getCurrency(): string;
    getCorrelationId(): string;
    getAppConfig(): Record<string, unknown> | null;
    /**
     * On a production `CloudflarePlatformContext`, throws an `RealmConfigError`
     * (`./realm-config-error.ts`) when realm config can't be resolved
     * for this request. Detect it with `isRealmConfigError` and let
     * it propagate — don't swallow it or convert it to a different
     * error.
     */
    getOrgId(): string;
    /**
     * The resolved SCAPI base origin's host (e.g. `scapi.example.com` for
     * a base URL of `https://scapi.example.com`) — read from
     * manifest/env, never hardcode. Same realm-config throw behavior as
     * `getOrgId()`.
     */
    getScapiDomain(): string;
    /**
     * Short code (e.g. `abcd1234`), when the realm has one configured.
     * `undefined` on a proxied realm with no short code — e.g. when
     * `SCAPI_PROXY_HOST` already is the full SCAPI/SLAS origin and no
     * short code backs it. Matches MRT, which has the same gap. Same
     * realm-config throw behavior as `getOrgId()`.
     */
    getScapiShortCode(): string | undefined;
}

/**
 * Router context key — populated by the Cloudflare entry
 * (production: platform-generated entry module; local dev: the
 * SDK-hosted Cloudflare entry under `import.meta.env.DEV`). Template loaders and
 * middleware read it via `context.get(cloudflareContextKey)`.
 */
export const cloudflareContextKey = createContext<CloudflarePlatformContext | null>(null);

/**
 * Server-only per-request values the Cloudflare entry reads from the incoming request.
 * Held in the request's async context (see `runWithCloudflareContext`) and never serialized to the browser.
 */
export interface CloudflareRequestScope {
    /** Shopper IP from the incoming request's `cf-connecting-ip` header. */
    clientIp?: string;
}
