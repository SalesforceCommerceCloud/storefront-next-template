import { i as ShopperLogin } from "./types.js";
import * as react_router18 from "react-router";
import "openapi-fetch";

//#region src/scapi-client/auth/types.d.ts

/**
 * Re-export TokenResponse from the generated SLAS types for convenience.
 * This is the base response structure from SLAS token endpoints.
 */
type TokenResponse = ShopperLogin.schemas['TokenResponse'];
/**
 * Authentication response returned by all auth methods.
 *
 * Extends TokenResponse with the dwsid (DemandWare Session ID) which is
 * automatically extracted from the Set-Cookie response header. The dwsid
 * is used by hybrid storefronts for session management.
 */
type AuthResponse = TokenResponse & {
  /** DemandWare Session ID extracted from Set-Cookie header (for hybrid storefronts) */
  dwsid?: string;
};
//#endregion
//#region src/scapi-client/tiered-promise.d.ts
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
 * TieredPromise — a deferred thenable returned by every SCAPI client
 * method call. Two call shapes:
 *
 * ```ts
 * // 1. Default tier — applies the platform's per-operation default:
 * const basket = await clients.shopperBaskets.getBasket({ ... });
 *
 * // 2. Per-call tier override — chain a tier method before awaiting:
 * const basket = await clients.shopperBaskets.getBasket({ ... }).realtime();
 *
 * // 3. Tier + TTL override:
 * const products = await clients.shopperProducts.getProduct({ ... })
 *     .shared({ freshMs: 60 * 60_000, staleMs: 4 * 60 * 60_000 });
 *
 * // 4. Segment — platform-derived personalization group, with an
 * //    optional TTL override. There is no caller-supplied group id;
 * //    cache-key material is exclusively server-resolved:
 * const promos = await clients.shopperPromotions.getPromotions({ ... })
 *     .segment();
 * const promos = await clients.shopperPromotions.getPromotions({ ... })
 *     .segment({ freshMs: 5 * 60_000 });
 * ```
 *
 * Aliases (read more naturally at the call site):
 *
 *   - `.regional(...)` ↔ `.shared(...)`
 *   - `.group(...)` ↔ `.segment(...)`
 *   - `.privateCache(...)` ↔ `.session(...)`
 *   - `.nocache()` ↔ `.realtime()`
 *
 * Key property: the underlying fetch is DEFERRED until either `.then()`
 * (implicit via `await`) or a tier method is called. This avoids the
 * classic `marker(await call())` bug where the request has already
 * left by the time the tier hint is applied.
 *
 * Memoization:
 *
 *   - `.then()` (or `await`) triggers the fetch with the platform
 *     default tier. Calling `.then()` multiple times returns the same
 *     resolved value without re-fetching.
 *   - A tier method triggers the fetch with the requested tier
 *     (and any TTL overrides).
 *   - Only ONE tier can be selected per call. Calling a second tier
 *     method (whether the same or different) after the first throws.
 *     Calling a tier method after awaiting throws for the same reason.
 */
/**
 * SCAPI cache tier — narrowed form passed down to the edge cache.
 * The four buckets the platform supports.
 */
type ScapiCacheTier = 'shared' | 'segment' | 'session' | 'realtime';
//#endregion
//#region src/cloudflare/types.d.ts
/**
 * Mirrors the binding contract with the Cloudflare Workers-for-Platforms platform worker, which
 * injects it into the user worker as `env.EDGE`. Wire names (`env.EDGE`, RPC method names) are fixed
 * externally and must not be renamed; the TypeScript names are free to change.
 *
 * CloudflarePlatformContext — shared contract between the two ways the template can
 * reach platform services:
 *
 * 1. In production, the platform dispatches to the user Cloudflare bundle
 *    over the Cloudflare runtime's dynamic-dispatch API and passes an
 *    `EdgeRpcTarget` (defined in
 *    `@salesforce/storefront-next-edge-platform`). That class implements
 *    this interface as a Cloudflare runtime `RpcTarget` subclass.
 *
 * 2. In local dev (`sfnext cloudflare dev`), the SDK-hosted Cloudflare entry
 *    (`createCloudflareWorker`) constructs a `LocalCloudflarePlatformContext` in the
 *    `import.meta.env.DEV` branch. It implements the same interface as a
 *    plain class against emulator-bound state + direct HTTPS fetch to SCAPI.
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
interface CloudflarePlatformContext {
  /** Pre-assembled SCAPI clients (already authorized). */
  getClients(): unknown;
  /**
   * SCAPI fetch routed through the platform's proxy transport.
   * Returns a `Response` so SDK clients see a normal HTTP shape.
   * The caching layer is intentionally absent from this surface —
   * the platform chooses when (and how) to add caching in front of
   * this call. Template code shouldn't assume or care.
   *
   * On a production `CloudflarePlatformContext`, can throw an `RealmConfigError`
   * (`./realm-config-error.ts`) — same realm-config throw behavior as
   * `getOrgId()`.
   */
  fetchScapi(path: string, options?: {
    method?: string;
    body?: string;
    headers?: Record<string, string>;
    /**
     * Per-call cache tier override. Set by the SDK clients via
     * the chainable `.shared()` / `.segment()` / `.session()` /
     * `.realtime()` methods (and aliases `.regional()` /
     * `.group()` / `.privateCache()` / `.nocache()`). Templates
     * rarely set this directly. Options-only — there is no
     * platform-side default tier a caller can widen, only
     * narrow (e.g. force a normally-shared family to bypass
     * cache for one call).
     */
    tier?: ScapiCacheTier;
    /**
     * Per-call TTL override — duration the entry serves
     * without revalidation, in milliseconds. Honored for
     * cacheable reads, clamped by the platform; the tier can
     * only narrow, never widen. Ignored outright for the
     * shopper-private families (orders, customers, baskets,
     * context, consents, payments) and non-GET calls. Supplied
     * alone (no `staleMs`), `staleMs` defaults to this same
     * (clamped) value — no extra stale-while-revalidate runway
     * is appended. A value `<= 0` means "don't cache this
     * call."
     */
    freshMs?: number;
    /**
     * Per-call override for the entry's TOTAL lifetime in
     * milliseconds, fresh window included — NOT an additional
     * stale-while-revalidate window stacked on top of
     * `freshMs`. Same honor/ignore rules as `freshMs`, clamped
     * by the platform to be at least the resolved fresh
     * window. Supplied alone (no `freshMs`), the platform's own
     * fresh window is left untouched (it's platform-trusted,
     * not subject to the caller cap).
     */
    staleMs?: number;
  }): Promise<Response>;
  /**
   * Mint a fresh guest session from the platform's SLAS token pool and
   * return it as an `AuthResponse`. Drop-in replacement for the SDK's
   * `clients.auth.loginAsGuest(...)` — the template's auth middleware
   * calls this instead of the SDK path so the POC single-sources guest
   * JWTs through the platform's pool.
   *
   * @param options.usid Optional caller-supplied USID. When present, it
   *   overrides the constructor-injected `this._usid` for THIS CALL ONLY
   *   (no instance mutation). Used by the template's auth middleware to
   *   thread the cookie-derived USID through the RPC boundary so the
   *   platform has a second source of truth when the cookie USID was
   *   stripped by an upstream layer. A caller-supplied USID forces the
   *   USID-bound direct-mint path; if that mint fails, the platform
   *   throws (rather than silently falling through to the pool, which
   *   would mint a fresh gcid and orphan the shopper's basket).
   *
   * Pool-minted tokens do not carry a `refresh_token` and typically do
   * not carry a `dwsid` (no Set-Cookie roundtrip via SLAS). `dwsid`
   * comes back as `undefined` when SLAS didn't emit a `Set-Cookie: dwsid=`
   * header for this flow — the template's cookie writer gates on truthy
   * dwsid and correctly skips the write in that case.
   *
   * Returns `null` ONLY when credentials are completely missing and no
   * USID was provided (first-time shopper, platform misconfigured).
   * Every other failure mode — USID-bound mint failure, pool exhaustion,
   * transient SLAS faults — throws an Error tagged with the correlationId.
   * Callers should treat `null` as "no USID to bind to, cannot recover"
   * and `throw` as "this shopper's session must be preserved; render
   * a 5xx and let them retry".
   *
   * `options.siteId` is sent to the platform as the SLAS `channel_id`
   * for this call. The SDK always forwards the per-request resolved
   * site — there is no platform-side default.
   */
  loginGuestUser(options: {
    siteId: string;
    usid?: string;
  }): Promise<AuthResponse | null>;
  /**
   * Refresh a SLAS access+refresh token pair via `grant_type=refresh_token`.
   * Replaces `clients.auth.refreshToken(...)` on the Cloudflare path.
   *
   * Works for both guest and registered shoppers — SLAS's refresh_token
   * grant is user-type agnostic. The returned rotated `refresh_token`
   * carries the same user type as the incoming one.
   *
   * Throws on non-2xx / network failure with a correlationId-tagged
   * message. Callers mirror the MRT SDK path and fall back to guest
   * login on refresh failure.
   *
   * `options.siteId` is sent to the platform as the SLAS `channel_id`
   * for this call. The SDK always forwards the per-request resolved
   * site — there is no platform-side default.
   */
  refreshToken(refreshToken: string, options: {
    siteId: string;
    dnt?: boolean;
  }): Promise<AuthResponse>;
  /**
   * Registered-user credentials login. Two-step SLAS PKCE dance:
   *   1. POST `/oauth2/login` with HTTP Basic username:password → 303
   *      redirect carrying auth code in Location header.
   *   2. POST `/oauth2/token` with `grant_type=authorization_code_pkce`
   *      and Basic clientId:clientSecret → access+refresh pair.
   *
   * Replaces `clients.auth.loginWithCredentials(...)` on the Cloudflare path.
   * The template hands us the SLAS-registered `redirectUri`; we don't
   * assume anything about the template's callback config.
   *
   * Throws on invalid credentials (401 from SLAS), expired code, or
   * rate-limit. Callers surface a `errors:loginFailed` translation.
   *
   * `params.siteId` is sent to the platform as the SLAS `channel_id`
   * for this call. The SDK always forwards the per-request resolved
   * site — there is no platform-side default.
   */
  loginRegisteredUser(params: {
    username: string;
    password: string;
    redirectUri: string;
    siteId: string;
    usid?: string;
    dnt?: boolean;
  }): Promise<AuthResponse>;
  /**
   * Build the SLAS social-login authorization URL (non-network step 1
   * of social login). Returns the URL the shopper redirects to plus
   * the PKCE code_verifier the template stores for step 2.
   *
   * Exposed via RPC so the template has ONE auth surface — it
   * doesn't strictly need the client secret (URL construction only)
   * but routing through RPC keeps the template code runtime-agnostic.
   *
   * `params.siteId` is sent to the platform as the SLAS `channel_id`
   * for this call. The SDK always forwards the per-request resolved
   * site — there is no platform-side default.
   */
  getSocialAuthorizationUrl(params: {
    hint: string;
    redirectUri: string;
    siteId: string;
    usid?: string;
  }): Promise<{
    url: string;
    codeVerifier: string;
  }>;
  /**
   * Social/IDP code exchange (step 2 of social login). Takes the code
   * SLAS sent to the callback URL + the PKCE code_verifier from step 1
   * and returns an access+refresh token pair.
   *
   * Replaces `clients.auth.social.exchangeCode(...)` on the Cloudflare path.
   *
   * `params.siteId` is sent to the platform as the SLAS `channel_id`
   * for this call. The SDK always forwards the per-request resolved
   * site — there is no platform-side default.
   */
  exchangeSocialCode(params: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    siteId: string;
    usid?: string;
    dnt?: boolean;
  }): Promise<AuthResponse>;
  /**
   * Send the passwordless login magic link / OTP. SLAS requires Basic
   * auth on this endpoint — not possible from the template side without
   * the client secret.
   *
   * Returns the parsed JSON response body (SLAS emits the shape defined
   * by the shopper-login OpenAPI spec). Throws on non-2xx.
   *
   * `params.siteId` is sent to the platform as the SLAS `channel_id`
   * for this call. The SDK always forwards the per-request resolved
   * site — there is no platform-side default.
   */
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
  /**
   * Exchange a passwordless login token (OTP / magic-link token) into
   * a SLAS access+refresh pair. Replaces
   * `clients.auth.passwordless.exchangeToken(...)` on the Cloudflare path.
   *
   * No `siteId` — the underlying SLAS `getPasswordLessAccessToken` call
   * doesn't take `channel_id` (MRT's `auth/index.ts` sends none either).
   */
  exchangePasswordlessToken(params: {
    pwdlessLoginToken: string;
    /** Same user ID passed to `authorizePasswordless`; SLAS rejects the exchange on mismatch. */
    loginId: string;
    usid?: string;
    dnt?: boolean;
  }): Promise<AuthResponse>;
  /**
   * Request a password-reset magic link / OTP. SLAS requires Basic auth
   * on private clients. Replaces `clients.auth.password.requestReset(...)`.
   *
   * `params.siteId` is sent to the platform as the SLAS `channel_id`
   * for this call. The SDK always forwards the per-request resolved
   * site — there is no platform-side default.
   */
  requestPasswordReset(params: {
    userId: string;
    mode: 'email' | 'sms' | 'callback';
    callbackUri?: string;
    siteId: string;
    locale?: string;
    codeChallenge?: string;
    hint?: string;
  }): Promise<unknown>;
  /**
   * Apply a password reset using the token from the magic link / OTP.
   * Replaces `clients.auth.password.reset(...)`.
   *
   * `params.siteId` is sent to the platform as the SLAS `channel_id`
   * for this call. The SDK always forwards the per-request resolved
   * site — there is no platform-side default.
   */
  resetPassword(params: {
    userId: string;
    token: string;
    newPassword: string;
    siteId: string;
    codeVerifier?: string;
    hint?: string;
  }): Promise<unknown>;
  /**
   * Logout / token revocation. SLAS `DELETE /oauth2/logout` with Bearer
   * auth. No client secret strictly required, but exposed via RPC so
   * the template has ONE auth surface.
   *
   * Throws on non-2xx so the template can log; callers typically wrap
   * in try/catch and proceed with local session cleanup regardless.
   *
   * `params.siteId` is sent to the platform as the SLAS `channel_id`
   * for this call. The SDK always forwards the per-request resolved
   * site — there is no platform-side default.
   */
  logout(params: {
    accessToken: string;
    refreshToken: string;
    siteId: string;
  }): Promise<unknown>;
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
declare const cloudflareContextKey: react_router18.RouterContext<CloudflarePlatformContext | null>;
//#endregion
export { AuthResponse as i, cloudflareContextKey as n, ScapiCacheTier as r, CloudflarePlatformContext as t };
//# sourceMappingURL=types2.d.ts.map