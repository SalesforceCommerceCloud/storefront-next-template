import "./logger2.js";
import "./types.js";
import { i as AuthResponse, n as cloudflareContextKey, r as ScapiCacheTier, t as CloudflarePlatformContext } from "./types2.js";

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
//#region src/scapi-client/cache-config.d.ts

/**
 * Closed list of built-in SCAPI families a customer can override.
 * Excludes private families. Custom APIs (e.g. `loyalty`, `inventory`)
 * are accepted via the open string side of {@link ApiFamily}.
 */
type BuiltinApiFamily = 'shopper-products' | 'shopper-search' | 'shopper-promotions' | 'shopper-stores' | 'shopper-experience' | 'shopper-seo' | 'shopper-discovery';
/**
 * Cache-config family key. Built-in families autocomplete; custom API
 * names (`'loyalty'`, etc.) are accepted as arbitrary strings via the
 * `(string & {})` literal-preservation trick.
 */
type ApiFamily = BuiltinApiFamily | (string & {});
/**
 * Override knobs at the family level. Tier is intentionally NOT here —
 * a family-level tier override would let customers turn catalog data
 * (region-shareable) into per-shopper data, which is almost always a
 * mistake. Use per-operation or per-call overrides for tier control.
 */
interface CacheFamilyOverride {
  /** Duration the entry serves without revalidation (ms). */
  freshMs?: number;
  /** Duration the entry serves while revalidating (ms). */
  staleMs?: number;
  /** When `false`, force the family off the cache. */
  cacheable?: boolean;
}
/**
 * Override knobs at the operation level. Strict superset of family
 * overrides — adds `tier`, which is meaningful at op scope but not
 * family scope.
 */
interface CacheOperationOverride extends CacheFamilyOverride {
  /**
   * Cache tier override for this specific operation. Sets the
   * default tier whenever the operation is called without an
   * explicit chainable. Per-call `.shared()` / `.realtime()` etc.
   * still win over this default.
   */
  tier?: ScapiCacheTier;
}
/**
 * Operation key — qualified `family.op` form so collisions between
 * families (`shopperBaskets.getBasket` vs custom `loyalty.getBasket`)
 * stay distinct.
 */
type OperationKey = `${ApiFamily}.${string}`;
/**
 * Top-level cache config block. Lives at `commerce.api.scapiCache` in
 * the template's resolved `AppConfig`.
 *
 * @example
 * ```typescript
 * // config.server.ts → commerce.api
 * scapiCache: {
 *   familyDefaults: {
 *     'shopper-products': { freshMs: 60 * 60_000 },
 *     'shopper-experience': { cacheable: false },
 *     loyalty: { freshMs: 5 * 60_000 },           // custom API
 *   },
 *   operationDefaults: {
 *     'shopper-products.getProduct': { freshMs: 4 * 60 * 60_000 },
 *     'shopper-search.productSearch': { tier: 'segment' },
 *     'loyalty.getPoints': { freshMs: 30_000 },
 *   },
 * }
 * ```
 */
interface CacheConfig {
  /** Per-family TTL / cacheable overrides. */
  familyDefaults?: Partial<Record<ApiFamily, CacheFamilyOverride>>;
  /**
   * Per-operation overrides — finer-grained than family. Keys take
   * the qualified `family.op` form (e.g. `'shopper-products.getProduct'`).
   */
  operationDefaults?: Partial<Record<OperationKey, CacheOperationOverride>>;
}
/**
 * Replace the active overrides. Idempotent — call as many times as
 * needed at init; later calls overwrite earlier ones. Pass empty
 * objects (or omit) to clear.
 */
declare function setCacheOverrides(overrides: {
  familyDefaults?: Partial<Record<string, CacheFamilyOverride>>;
  operationDefaults?: Partial<Record<string, CacheOperationOverride>>;
}): void;
/** Read the family-level override for a family, or `undefined`. */
declare function getCacheFamilyOverride(family: string): CacheFamilyOverride | undefined;
/** Read the operation-level override for a qualified `family.op` key, or `undefined`. */
declare function getCacheOperationOverride(operationKey: string): CacheOperationOverride | undefined;
/**
 * Backwards-compat wrapper for callers (LocalCloudflarePlatformContext init,
 * platform edge wrapper) that previously called
 * `setCacheFamilyOverrides`. Forwards into the unified
 * {@link setCacheOverrides} with only the family map populated.
 *
 * @deprecated Use {@link setCacheOverrides} directly.
 */
declare function setCacheFamilyOverrides(overrides: Partial<Record<string, CacheFamilyOverride>>): void;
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
/** The slice of the local Cloudflare cache binding `LocalCloudflarePlatformContext` calls: resolve a named store instance. */
interface LocalScapiCacheNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): unknown;
}
interface LocalCloudflarePlatformEnv {
  /**
   * Local-dev Cloudflare cache namespace (declared in the in-memory Cloudflare runtime config).
   * Production does its own caching transparently.
   */
  LOCAL_SCAPI_CACHE: LocalScapiCacheNamespace;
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
  /**
   * Local-dev SCAPI cache toggle. **Disabled by default** — every
   * call hits SCAPI fresh. Set to `'true'` (or `'1'`) to engage the
   * SQLite-backed local cache. Read inside
   * `LocalCloudflarePlatformContext.fetchScapi`.
   */
  SFNEXT_CLOUDFLARE_LOCAL_CACHE?: string;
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
  accessToken: string | null;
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
 *    dev, no Cloudflare cache for now).
 * 2. Getters — site/locale/currency/org/domain/shortCode from env+request.
 *
 * Auth is NOT owned here. Template's `auth.server.ts` handles SLAS guest
 * minting / refresh / cookie persistence directly; LocalCloudflarePlatformContext only
 * carries the current request's access token for `fetchScapi` to forward
 * as a bearer header. Production's `EdgeRpcTarget` pre-mints through the
 * platform's SLAS token pool; that optimization is a prod-only path and
 * not mirrored locally.
 */
declare class LocalCloudflarePlatformContext implements CloudflarePlatformContext {
  private readonly init;
  constructor(init: LocalCloudflarePlatformContextInit);
  /**
   * Whether the local SCAPI cache is engaged this request. Surfaced
   * by the dev Cloudflare entry via `x-sfnext-local-cache-status` on the
   * outgoing page / `.data` response so a developer can confirm the
   * flag from browser DevTools without scraping the dev console.
   *
   * Local-dev only — production has its own observability for cache state.
   */
  isLocalCacheEnabled(): boolean;
  static fromFetch(args: LocalCloudflarePlatformContextFromFetchArgs): Promise<LocalCloudflarePlatformContext>;
  /**
   * Templates build SCAPI clients via `createApiClients(context)` at the
   * loader layer, not through this getter. Prod's `EdgeRpcTarget` assembles
   * clients on the platform side before dispatch; the local path keeps
   * the existing template shape and does not re-assemble.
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
  /**
   * Build a per-request SDK auth client the way the template would have
   * built one before the Cloudflare refactor. In local dev we have
   * `process.env.COMMERCE_API_SLAS_SECRET` in scope (a plain local Cloudflare
   * emulator run propagates the host shell's env), so the SDK path works exactly
   * like MRT: no pool, no credential stub, direct SLAS over HTTPS.
   *
   * This helper exists so every `CloudflarePlatformContext` auth RPC in local dev
   * shares one client and consistent config — mirroring the platform's
   * credential-stub hand-off on a single line of code here.
   *
   * `siteId` is the per-call resolved site (mirrors the platform's
   * `EdgeRpcTarget`, which uses the caller-supplied `siteId` — not a
   * fixed instance value — for the SLAS `channel_id`).
   *
   * @env COMMERCE_API_SLAS_SECRET - optional. SLAS client secret.
   *   Required when `app.commerce.api.privateKeyEnabled === true`.
   *   Read via `process.env` through `nodejs_compat`.
   */
  private buildSdkAuthClient;
  /**
   * Mint a SLAS guest token. In local dev this delegates to the SDK
   * (`clients.auth.loginAsGuest`) — same path the MRT runtime uses.
   * Production routes through the platform's SLAS token pool; local dev
   * has no pool.
   */
  loginGuestUser(options: {
    siteId: string;
    usid?: string;
  }): Promise<AuthResponse | null>;
  refreshToken(refreshToken: string, options: {
    siteId: string;
    dnt?: boolean;
  }): Promise<AuthResponse>;
  loginRegisteredUser(params: {
    username: string;
    password: string;
    redirectUri: string;
    siteId: string;
    usid?: string;
    dnt?: boolean;
  }): Promise<AuthResponse>;
  getSocialAuthorizationUrl(params: {
    hint: string;
    redirectUri: string;
    siteId: string;
    usid?: string;
  }): Promise<{
    url: string;
    codeVerifier: string;
  }>;
  exchangeSocialCode(params: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    siteId: string;
    usid?: string;
    dnt?: boolean;
  }): Promise<AuthResponse>;
  authorizePasswordless(params: {
    userId: string;
    mode: 'email' | 'sms' | 'callback';
    callbackUri?: string;
    siteId: string;
    usid?: string;
    locale?: string;
    registerCustomer?: boolean;
    firstName?: string;
    lastName?: string;
    email?: string;
    phoneNumber?: string;
    customerNo?: string;
  }): Promise<unknown>;
  exchangePasswordlessToken(params: {
    pwdlessLoginToken: string;
    loginId: string;
    usid?: string;
    dnt?: boolean;
  }): Promise<AuthResponse>;
  requestPasswordReset(params: {
    userId: string;
    mode: 'email' | 'sms' | 'callback';
    callbackUri?: string;
    siteId: string;
    locale?: string;
    codeChallenge?: string;
    hint?: string;
  }): Promise<unknown>;
  resetPassword(params: {
    userId: string;
    token: string;
    newPassword: string;
    siteId: string;
    codeVerifier?: string;
    hint?: string;
  }): Promise<unknown>;
  logout(params: {
    accessToken: string;
    refreshToken: string;
    siteId: string;
  }): Promise<unknown>;
  /**
   * SCAPI fetch with the same cache policy shape as the platform.
   *
   * Reads the upstream `x-sfdc-cache-scope`, `x-sfdc-cache-ttl`,
   * `x-sfdc-cache-age`, and `sfdc_customization` headers via
   * `resolveCachePolicy()` — same parsing the production platform
   * uses, so cache hit/miss behavior in local dev tracks prod for
   * SCAPI calls served by the same realm.
   *
   * Skipped automatically:
   *   - Non-GET methods (write paths must always go upstream).
   *   - Private API families (`shopper-baskets`, `shopper-customers`,
   *     etc. — listed in `cache-key.ts`).
   *   - Responses with `x-sfdc-cache-scope: private`,
   *     `sfdc_customization: HOOK`, or no cacheable scope/TTL.
   *   - Bearer-bound responses (Authorization header set by upstream
   *     resolver) — skipped because the cache key doesn't include
   *     the bearer; matches the platform's regional-only behavior.
   *
   * Stale-while-revalidate: when a stored response is past its fresh
   * window but inside its stale window, we serve it immediately and
   * kick off a background revalidation via `ctx.waitUntil(...)`.
   *
   * `options.tier` is accepted for API parity with `EdgeRpcTarget`
   * but isn't consulted locally — header-driven TTLs win, and the
   * single regional bucket has no per-tier segmentation.
   */
  fetchScapi(path: string, options?: {
    method?: string;
    body?: string;
    headers?: Record<string, string>;
    tier?: ScapiCacheTier;
    freshMs?: number;
    staleMs?: number;
  }): Promise<Response>;
  /**
   * Resolve the bound `LOCAL_SCAPI_CACHE` stateful store stub for this
   * request, or `null` when the binding isn't present (e.g. a unit
   * test that constructs `LocalCloudflarePlatformContext` without a real env).
   */
  private getCacheStub;
  /**
   * Fetch a SCAPI response and write it through if the cache policy
   * permits. Used as both the foreground store path and the
   * background revalidation fired off when a stale response served.
   */
  private maybeStore;
  private revalidate;
}
//#endregion
//#region src/cloudflare/cache-key.d.ts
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
 * Cache-key / API-family helpers for local dev.
 *
 * Intentionally duplicated from `storefront-next-edge-platform/src/scapi/ttl.ts`
 * — the runtime SDK cannot import from the closed-source platform package.
 * Duplication is small and stable; both copies are keyed off the same SCAPI
 * path shape, so the cache keys line up between local dev and production.
 */
type CacheScope = 'regional' | 'group' | 'private';
/** Extract the API family (e.g. `shopper-products`) from a SCAPI path. */
declare function getApiFamily(scapiPath: string): string | null;
/** Whether a SCAPI path belongs to a private (user-scoped) family. */
declare function isPrivateFamily(scapiPath: string): boolean;
/**
 * Normalize the query string so keys sort stably and irrelevant noise
 * (cache-busters etc.) doesn't fragment the cache. Same shape used by
 * platform's `normalizeSearch()` so the local and prod cache keys match.
 */
declare function normalizeSearch(search: string): string;
/**
 * Compute the SCAPI cache key for a given path (with query string).
 * Stable across local dev and production so keys can be cross-referenced.
 */
declare function computeScapiCacheKey(scapiPath: string): string;
//#endregion
//#region src/cloudflare/registry.d.ts
/**
 * Run `fn` with `platformContext` available to every async descendant via
 * {@link getCloudflareContext}. Called once per request from
 * `createCloudflareWorker.fetch`; the store is automatically cleared when the
 * promise settles.
 *
 * On MRT this function is never invoked — `createCloudflareWorker` is the
 * Cloudflare-only entry — so MRT consumers always see `getCloudflareContext()`
 * return `undefined`.
 */
declare function runWithCloudflareContext<T>(platformContext: CloudflarePlatformContext, fn: () => Promise<T>): Promise<T>;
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
//#endregion
export { type ApiFamily, type BuiltinApiFamily, type CacheConfig, type CacheFamilyOverride, type CacheOperationOverride, type CacheScope, type CloudflarePlatformContext, type DirectScapiOptions, LocalCloudflarePlatformContext, type LocalCloudflarePlatformContextFromFetchArgs, type LocalCloudflarePlatformContextInit, type LocalCloudflarePlatformEnv, type OperationKey, type RealmConfigError, type ScapiCacheTier, type ScapiConfig, cloudflareContextKey, computeScapiCacheKey, fetchScapiRaw, getApiFamily, getCacheFamilyOverride, getCacheOperationOverride, getCloudflareContext, isPrivateFamily, isRealmConfigError, normalizeSearch, runWithCloudflareContext, setCacheFamilyOverrides, setCacheOverrides };
//# sourceMappingURL=cloudflare.d.ts.map