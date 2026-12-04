import { n as CloudflareRequestScope, r as cloudflareContextKey, t as CloudflarePlatformContext } from "./types.js";

//#region src/cloudflare/realm-config-error.d.ts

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
 * Shape of the error a production `CloudflarePlatformContext` throws when the
 * platform can't resolve realm configuration for the current request —
 * `getOrgId()`, `getScapiDomain()`, `getScapiShortCode()`, and
 * `fetchScapi()` (see `./types.ts`) can all throw this.
 *
 * This crosses the platform's RPC boundary, so it never arrives here as
 * a real class instance — detect it with {@link isRealmConfigError},
 * never `instanceof`. `missing` and `realmId` are platform-defined and
 * not enumerated further here; only `phase` is a stable discriminator.
 */
interface RealmConfigError {
  /** `'config'`: realm config failed to resolve. `'config_unavailable'`: no realm config was available to resolve. */
  phase: 'config' | 'config_unavailable';
  /** Present when the platform can name what's missing. */
  missing?: unknown;
  /** Present when the platform can attribute the failure to a specific realm. */
  realmId?: unknown;
}
/**
 * Type guard for {@link RealmConfigError} — true when `error` carries
 * an own `phase` property of `'config'` or `'config_unavailable'`.
 *
 * The platform latches this failure and renders its own white-label
 * response regardless of what happens on this side, so Cloudflare-path code
 * must let a phase-tagged error propagate rather than converting it to
 * a generic fallback or a template-rendered error page: catch it only
 * to log, then rethrow.
 */
declare function isRealmConfigError(error: unknown): error is RealmConfigError;
//#endregion
//#region src/cloudflare/scapi-fetch.d.ts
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
interface ScapiConfig {
  /** Commerce Cloud organization id (`f_ecom_*`). */
  orgId: string;
  /**
   * Short code (e.g. `abcd1234`). `undefined` when `baseUrl` is already
   * a fully custom origin (`SCAPI_PROXY_HOST` set) and no short code was
   * separately configured — see `./local.ts`'s `resolveScapiConfig`,
   * which is the only producer of this type.
   */
  shortCode: string | undefined;
  /**
   * Fully-resolved SCAPI/SLAS base URL — scheme + host, no path. Either
   * the literal `SCAPI_PROXY_HOST` override or the derived default
   * `https://${shortCode}.api.commercecloud.salesforce.com`. Used
   * verbatim to build request URLs; never re-concatenated with
   * `shortCode`. Always read from env / manifest; never hardcode the
   * public host.
   */
  baseUrl: string;
  /** SLAS client id used for guest-token minting. */
  slasClientId?: string;
}
interface DirectScapiOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  accessToken?: string | null;
}
/**
 * Direct SCAPI fetch used by local dev. In production the platform edge layer
 * routes through the SCAPI proxy transport; locally we hit SCAPI over
 * ordinary outbound HTTPS (the Cloudflare runtime supports this natively).
 *
 * `scapiPath` is normalized to always start with `/` so callers can pass
 * either form (`/checkout/orders` or `checkout/orders`) without producing
 * a malformed `${baseUrl}path` URL.
 */
declare function fetchScapiRaw(scapi: ScapiConfig, scapiPath: string, options?: DirectScapiOptions): Promise<Response>;
//#endregion
//#region src/cloudflare/local.d.ts
interface LocalCloudflarePlatformEnv {
  COMMERCE_API_CLIENT_ID?: string;
  COMMERCE_API_ORG_ID?: string;
  /** Required unless `SCAPI_PROXY_HOST` is set — see `resolveScapiConfig`. */
  COMMERCE_API_SHORT_CODE?: string;
  /**
   * Full SCAPI/SLAS origin override (see `ScapiConfig.baseUrl`). Mirrors
   * MRT's `SCAPI_PROXY_HOST` (`packages/template/src/lib/utils.ts`'s
   * `getScapiBaseUrl`) so Cloudflare and MRT share one env var and semantics.
   */
  SCAPI_PROXY_HOST?: string;
  [key: string]: unknown;
}
interface LocalCloudflarePlatformContextInit {
  env: LocalCloudflarePlatformEnv;
  ctx: ExecutionContext;
  scapi: ScapiConfig;
  siteId: string;
  locale: string;
  currency: string;
  correlationId: string;
  appConfig: Record<string, unknown> | null;
}
interface LocalCloudflarePlatformContextFromFetchArgs {
  request: Request;
  env: LocalCloudflarePlatformEnv;
  ctx: ExecutionContext;
  /**
   * Resolved site id. Templates should compute this from the URL via
   * their existing site-context middleware and pass it in. If omitted
   * we fall back to `env.PUBLIC_SITE_ID` — suitable only for quick
   * bring-up; production-style routing expects a caller-provided value.
   */
  siteId?: string;
  locale?: string;
  currency?: string;
  appConfig?: Record<string, unknown> | null;
}
/**
 * Local-dev implementation of `CloudflarePlatformContext`. Lives in the runtime SDK so
 * the SDK-hosted Cloudflare entry can use it for its dev branch.
 *
 * Intentionally small:
 * 1. `fetchScapi` — direct HTTPS to SCAPI (no proxy transport in local
 *    dev), forwarding the caller's `Authorization` header.
 * 2. Getters — site/locale/currency/org/domain/shortCode from env+request.
 *
 * Auth is NOT owned here, locally or in production: the SDK's standard SLAS
 * helpers run in the user worker. Locally, the SLAS client secret comes from
 * `COMMERCE_API_SLAS_SECRET` in the project's `.dev.vars` file, which the local
 * Cloudflare emulator exposes on the worker `env` the same way the deployed
 * secret binding is.
 */
declare class LocalCloudflarePlatformContext implements CloudflarePlatformContext {
  private readonly init;
  constructor(init: LocalCloudflarePlatformContextInit);
  static fromFetch(args: LocalCloudflarePlatformContextFromFetchArgs): Promise<LocalCloudflarePlatformContext>;
  /**
   * Templates build SCAPI clients via `createApiClients(context)` at the
   * loader layer, not through this getter, so local dev does not implement it.
   */
  getClients(): unknown;
  getSiteId(): string;
  getLocale(): string;
  getCurrency(): string;
  getCorrelationId(): string;
  getAppConfig(): Record<string, unknown> | null;
  getOrgId(): string;
  getScapiDomain(): string;
  getScapiShortCode(): string | undefined;
  /** Direct HTTPS to SCAPI. The caller's `Authorization` header is forwarded unchanged, as the platform does. */
  fetchScapi(path: string, options?: {
    method?: string;
    body?: string;
    headers?: Record<string, string>;
  }): Promise<Response>;
}
//#endregion
//#region src/cloudflare/registry.d.ts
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
declare function runWithCloudflareContext<T>(platformContext: CloudflarePlatformContext, fn: () => Promise<T>, scope?: CloudflareRequestScope): Promise<T>;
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
declare function getCloudflareContext(): CloudflarePlatformContext | undefined;
/** Read the request scope registered with {@link runWithCloudflareContext}, or `undefined` outside one. */
declare function getCloudflareRequestScope(): CloudflareRequestScope | undefined;
//#endregion
export { type CloudflarePlatformContext, type CloudflareRequestScope, type DirectScapiOptions, LocalCloudflarePlatformContext, type LocalCloudflarePlatformContextFromFetchArgs, type LocalCloudflarePlatformContextInit, type LocalCloudflarePlatformEnv, type RealmConfigError, type ScapiConfig, cloudflareContextKey, fetchScapiRaw, getCloudflareContext, getCloudflareRequestScope, isRealmConfigError, runWithCloudflareContext };
//# sourceMappingURL=cloudflare.d.ts.map