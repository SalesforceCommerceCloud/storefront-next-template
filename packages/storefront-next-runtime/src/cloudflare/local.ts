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

/// <reference types="@cloudflare/workers-types" />

import type { CloudflarePlatformContext, ScapiCacheTier } from './types';
import type { AuthResponse } from '../scapi-client/auth/types';
import { createCommerceApiClients } from '../scapi-client/createClients';
import { markLocalCloudflareContext } from '../scapi-client/cloudflare-wire';
import { fetchScapiRaw, type ScapiConfig } from './scapi-fetch';
import { computeScapiCacheKey, isPrivateFamily, resolveCachePolicy } from './cache-key';

/**
 * Stateful Cloudflare stores bound in local dev by the Cloudflare runtime config that
 * `sfnext cloudflare dev` assembles in memory. The class names match the
 * platform package so the local emulator registers them against the same
 * migration. In production (platform dispatch), these bindings are
 * ignored — the real stores live on the platform side.
 */
/** Local-dev SCAPI cache store surface used by `LocalCloudflarePlatformContext` (see `ScapiCache`). */
export interface LocalScapiCacheStub {
    getScapiResponse: (k: string) => Promise<{ body: string; stale: boolean; ageMs: number } | null>;
    cacheScapiResponse: (k: string, b: string, freshMs?: number, staleMs?: number) => Promise<void>;
}

/** The slice of the local Cloudflare cache binding `LocalCloudflarePlatformContext` calls: resolve a named store instance. */
export interface LocalScapiCacheNamespace {
    idFromName(name: string): unknown;
    get(id: unknown): unknown;
}

export interface LocalCloudflarePlatformEnv {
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

export interface LocalCloudflarePlatformContextInit {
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

export interface LocalCloudflarePlatformContextFromFetchArgs {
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
export class LocalCloudflarePlatformContext implements CloudflarePlatformContext {
    private readonly init: LocalCloudflarePlatformContextInit;

    constructor(init: LocalCloudflarePlatformContextInit) {
        this.init = init;
        markLocalCloudflareContext(this);
    }

    /**
     * Whether the local SCAPI cache is engaged this request. Surfaced
     * by the dev Cloudflare entry via `x-sfnext-local-cache-status` on the
     * outgoing page / `.data` response so a developer can confirm the
     * flag from browser DevTools without scraping the dev console.
     *
     * Local-dev only — production has its own observability for cache state.
     */
    isLocalCacheEnabled(): boolean {
        return isLocalCacheEnabled(this.init.env);
    }

    // `async` keeps the signature symmetric with the platform RpcTarget's
    // `fromFetch` (which awaits credential pool setup). Local dev has no
    // async work, but customers shouldn't see a different return type.
    // eslint-disable-next-line @typescript-eslint/require-await
    static async fromFetch(args: LocalCloudflarePlatformContextFromFetchArgs): Promise<LocalCloudflarePlatformContext> {
        const { request, env, ctx } = args;
        const url = new URL(request.url);

        const orgId = requireEnv(env, 'COMMERCE_API_ORG_ID');
        const scapi = resolveScapiConfig(env, orgId);

        return new LocalCloudflarePlatformContext({
            env,
            ctx,
            scapi,
            siteId: args.siteId ?? (typeof env.PUBLIC_SITE_ID === 'string' ? env.PUBLIC_SITE_ID : 'RefArch'),
            locale: args.locale ?? detectLocaleFromPath(url.pathname) ?? 'en-US',
            currency: args.currency ?? 'USD',
            correlationId: request.headers.get('correlation-id') ?? crypto.randomUUID(),
            appConfig: args.appConfig ?? null,
            accessToken: null,
        });
    }

    // ── Getters — mirror EdgeRpcTarget's RPC surface ──

    /**
     * Templates build SCAPI clients via `createApiClients(context)` at the
     * loader layer, not through this getter. Prod's `EdgeRpcTarget` assembles
     * clients on the platform side before dispatch; the local path keeps
     * the existing template shape and does not re-assemble.
     */
    getClients(): unknown {
        throw new Error(
            'LocalCloudflarePlatformContext.getClients() is not used in local dev — template loaders call createApiClients(context) directly.'
        );
    }

    getSiteId(): string {
        return this.init.siteId;
    }
    getLocale(): string {
        return this.init.locale;
    }
    getCurrency(): string {
        return this.init.currency;
    }
    getCorrelationId(): string {
        return this.init.correlationId;
    }
    getAppConfig(): Record<string, unknown> | null {
        return this.init.appConfig;
    }
    getOrgId(): string {
        return this.init.scapi.orgId;
    }
    getScapiDomain(): string {
        return new URL(this.init.scapi.baseUrl).host;
    }
    getScapiShortCode(): string | undefined {
        return this.init.scapi.shortCode;
    }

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
    private buildSdkAuthClient(siteId: string): ReturnType<typeof createCommerceApiClients> | null {
        const appConfig = this.init.appConfig as {
            commerce?: {
                api?: {
                    clientId?: string;
                    callback?: string;
                    privateKeyEnabled?: boolean;
                };
            };
        } | null;
        const clientId = appConfig?.commerce?.api?.clientId ?? this.init.scapi.slasClientId;
        if (!clientId) {
            console.error('LocalCloudflarePlatformContext.buildSdkAuthClient: missing clientId');
            return null;
        }
        const isSlasPrivate = appConfig?.commerce?.api?.privateKeyEnabled === true;
        const slasSecret = isSlasPrivate
            ? (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env
                  ?.COMMERCE_API_SLAS_SECRET
            : undefined;

        const baseUrl = this.init.scapi.baseUrl;
        return createCommerceApiClients({
            baseUrl,
            organizationId: this.init.scapi.orgId,
            siteId,
            locale: this.init.locale,
            clientId,
            clientSecret: slasSecret,
            redirectUri: appConfig?.commerce?.api?.callback ?? '/callback',
        });
    }

    /**
     * Mint a SLAS guest token. In local dev this delegates to the SDK
     * (`clients.auth.loginAsGuest`) — same path the MRT runtime uses.
     * Production routes through the platform's SLAS token pool; local dev
     * has no pool.
     */
    async loginGuestUser(options: { siteId: string; usid?: string }): Promise<AuthResponse | null> {
        const clients = this.buildSdkAuthClient(options.siteId);
        if (!clients) return null;
        try {
            return await clients.auth.loginAsGuest(options.usid ? { usid: options.usid } : {});
        } catch (error) {
            console.error('LocalCloudflarePlatformContext.loginGuestUser: SDK call failed', {
                error: error instanceof Error ? error.message : String(error),
            });
            return null;
        }
    }

    async refreshToken(refreshToken: string, options: { siteId: string; dnt?: boolean }): Promise<AuthResponse> {
        const clients = this.buildSdkAuthClient(options.siteId);
        if (!clients) {
            throw new Error('LocalCloudflarePlatformContext.refreshToken: missing clientId');
        }
        return clients.auth.refreshToken({ refreshToken, ...(options.dnt !== undefined && { dnt: options.dnt }) });
    }

    async loginRegisteredUser(params: {
        username: string;
        password: string;
        redirectUri: string;
        siteId: string;
        usid?: string;
        dnt?: boolean;
    }): Promise<AuthResponse> {
        const clients = this.buildSdkAuthClient(params.siteId);
        if (!clients) {
            throw new Error('LocalCloudflarePlatformContext.loginRegisteredUser: missing clientId');
        }
        // The SDK client pulls `redirectUri` from its own config; we pass
        // username/password/usid/dnt through. The SDK handles the two-step
        // PKCE dance internally.
        void params.redirectUri; // SDK uses its configured redirect URI
        return clients.auth.loginWithCredentials({
            username: params.username,
            password: params.password,
            ...(params.usid && { usid: params.usid }),
            ...(params.dnt !== undefined && { dnt: params.dnt }),
        });
    }

    async getSocialAuthorizationUrl(params: {
        hint: string;
        redirectUri: string;
        siteId: string;
        usid?: string;
    }): Promise<{ url: string; codeVerifier: string }> {
        const clients = this.buildSdkAuthClient(params.siteId);
        if (!clients) {
            throw new Error('LocalCloudflarePlatformContext.getSocialAuthorizationUrl: missing clientId');
        }
        return clients.auth.social.getAuthorizationUrl({
            hint: params.hint,
            redirectUri: params.redirectUri,
            ...(params.usid && { usid: params.usid }),
        });
    }

    async exchangeSocialCode(params: {
        code: string;
        codeVerifier: string;
        redirectUri: string;
        siteId: string;
        usid?: string;
        dnt?: boolean;
    }): Promise<AuthResponse> {
        const clients = this.buildSdkAuthClient(params.siteId);
        if (!clients) {
            throw new Error('LocalCloudflarePlatformContext.exchangeSocialCode: missing clientId');
        }
        return clients.auth.social.exchangeCode({
            code: params.code,
            codeVerifier: params.codeVerifier,
            redirectUri: params.redirectUri,
            ...(params.usid && { usid: params.usid }),
            ...(params.dnt !== undefined && { dnt: params.dnt }),
        });
    }

    async authorizePasswordless(params: {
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
    }): Promise<unknown> {
        const clients = this.buildSdkAuthClient(params.siteId);
        if (!clients) {
            throw new Error('LocalCloudflarePlatformContext.authorizePasswordless: missing clientId');
        }
        return clients.auth.passwordless.authorize(params);
    }

    async exchangePasswordlessToken(params: {
        pwdlessLoginToken: string;
        loginId: string;
        usid?: string;
        dnt?: boolean;
    }): Promise<AuthResponse> {
        // No siteId — this SLAS call doesn't take `channel_id`, so the
        // client's configured siteId doesn't matter here. Use the fixed
        // instance siteId to build the client.
        const clients = this.buildSdkAuthClient(this.init.siteId);
        if (!clients) {
            throw new Error('LocalCloudflarePlatformContext.exchangePasswordlessToken: missing clientId');
        }
        return clients.auth.passwordless.exchangeToken(params);
    }

    async requestPasswordReset(params: {
        userId: string;
        mode: 'email' | 'sms' | 'callback';
        callbackUri?: string;
        siteId: string;
        locale?: string;
        codeChallenge?: string;
        hint?: string;
    }): Promise<unknown> {
        const clients = this.buildSdkAuthClient(params.siteId);
        if (!clients) {
            throw new Error('LocalCloudflarePlatformContext.requestPasswordReset: missing clientId');
        }
        return clients.auth.password.requestReset(params);
    }

    async resetPassword(params: {
        userId: string;
        token: string;
        newPassword: string;
        siteId: string;
        codeVerifier?: string;
        hint?: string;
    }): Promise<unknown> {
        const clients = this.buildSdkAuthClient(params.siteId);
        if (!clients) {
            throw new Error('LocalCloudflarePlatformContext.resetPassword: missing clientId');
        }
        return clients.auth.password.reset(params);
    }

    async logout(params: { accessToken: string; refreshToken: string; siteId: string }): Promise<unknown> {
        const clients = this.buildSdkAuthClient(params.siteId);
        if (!clients) {
            throw new Error('LocalCloudflarePlatformContext.logout: missing clientId');
        }
        return clients.auth.logout(params);
    }

    // ── SCAPI fetch with cache ──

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
    async fetchScapi(
        path: string,
        options?: {
            method?: string;
            body?: string;
            headers?: Record<string, string>;
            tier?: ScapiCacheTier;
            freshMs?: number;
            staleMs?: number;
        }
    ): Promise<Response> {
        const method = (options?.method ?? 'GET').toUpperCase();
        const enabled = isLocalCacheEnabled(this.init.env);
        // `realtime` (= `nocache`) and `session` bypass cache
        // regardless of family policy. Same shape used in production,
        // mirrored here so dev + prod behave identically.
        const tierBypass = options?.tier === 'realtime' || options?.tier === 'session';
        const cacheable = method === 'GET' && !isPrivateFamily(path) && enabled && !tierBypass;

        if (!cacheable) {
            const fresh = await fetchScapiRaw(this.init.scapi, path, {
                method,
                headers: options?.headers,
                body: options?.body,
                accessToken: this.init.accessToken,
            });
            // Local-dev SCAPI debug headers: surface why the cache
            // wasn't consulted. `disabled` = SFNEXT_CLOUDFLARE_LOCAL_CACHE
            // not set; `bypass` = non-GET, private family, or
            // `tier: realtime`/`session`.
            return stampLocalCacheHeaders(fresh, {
                status: !enabled ? 'disabled' : 'bypass',
                key: path,
            });
        }

        const cache = this.getCacheStub();
        const cacheKey = computeScapiCacheKey(path);

        if (cache) {
            const cached = await cache.getScapiResponse(cacheKey);
            if (cached) {
                console.log(`[scapi-cache] ${cached.stale ? 'STALE' : 'HIT '} ${path}`);
                if (cached.stale) {
                    // Background revalidation — fire-and-forget so the
                    // shopper gets the stale body now and a fresh one
                    // lands in cache for the next request.
                    this.init.ctx.waitUntil(this.revalidate(path, options, cacheKey, cache));
                }
                return stampLocalCacheHeaders(
                    new Response(cached.body, {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                    }),
                    {
                        status: cached.stale ? 'stale' : 'hit',
                        key: cacheKey,
                        ageMs: cached.ageMs,
                    }
                );
            }
        }

        console.log(`[scapi-cache] MISS  ${path}`);
        const response = await fetchScapiRaw(this.init.scapi, path, {
            method,
            headers: options?.headers,
            body: options?.body,
            accessToken: this.init.accessToken,
        });

        if (cache) {
            this.init.ctx.waitUntil(
                this.maybeStore(path, response.clone(), cacheKey, cache, {
                    freshMs: options?.freshMs,
                    staleMs: options?.staleMs,
                })
            );
        }
        return stampLocalCacheHeaders(response, { status: 'miss', key: cacheKey });
    }

    /**
     * Resolve the bound `LOCAL_SCAPI_CACHE` stateful store stub for this
     * request, or `null` when the binding isn't present (e.g. a unit
     * test that constructs `LocalCloudflarePlatformContext` without a real env).
     */
    private getCacheStub(): LocalScapiCacheStub | null {
        const ns = this.init.env.LOCAL_SCAPI_CACHE;
        if (!ns || typeof ns.idFromName !== 'function') return null;
        const id = ns.idFromName('local-scapi-cache');
        return ns.get(id) as LocalScapiCacheStub;
    }

    /**
     * Fetch a SCAPI response and write it through if the cache policy
     * permits. Used as both the foreground store path and the
     * background revalidation fired off when a stale response served.
     */
    private async maybeStore(
        path: string,
        response: Response,
        cacheKey: string,
        cache: NonNullable<ReturnType<LocalCloudflarePlatformContext['getCacheStub']>>,
        overrides?: { freshMs?: number; staleMs?: number }
    ): Promise<void> {
        const policy = resolveCachePolicy(path, response);
        if (!policy.cacheable) return;
        // Per-call overrides win over policy-derived TTLs when set.
        // Policy already merged with the customer's family-level
        // overrides; this layer is the chainable's per-call override.
        const freshMs = overrides?.freshMs ?? policy.freshMs;
        const staleMs = overrides?.staleMs ?? policy.staleMs;
        const body = await response.text();
        await cache.cacheScapiResponse(cacheKey, body, freshMs, staleMs);
    }

    private async revalidate(
        path: string,
        options:
            | {
                  method?: string;
                  body?: string;
                  headers?: Record<string, string>;
                  tier?: ScapiCacheTier;
                  freshMs?: number;
                  staleMs?: number;
              }
            | undefined,
        cacheKey: string,
        cache: NonNullable<ReturnType<LocalCloudflarePlatformContext['getCacheStub']>>
    ): Promise<void> {
        try {
            const fresh = await fetchScapiRaw(this.init.scapi, path, {
                method: options?.method ?? 'GET',
                headers: options?.headers,
                body: options?.body,
                accessToken: this.init.accessToken,
            });
            await this.maybeStore(path, fresh, cacheKey, cache, {
                freshMs: options?.freshMs,
                staleMs: options?.staleMs,
            });
        } catch {
            // SWR is best-effort; the stale entry already served the
            // foreground request, and the next miss will retry.
        }
    }
}

function detectLocaleFromPath(pathname: string): string | null {
    const segment = pathname.split('/').filter(Boolean)[0];
    if (!segment) return null;
    // Simple `xx-XX` / `xx_XX` match; template's real site-context middleware
    // resolves the canonical locale. We only need a non-throwing default.
    return /^[a-z]{2}[-_][A-Z]{2}$/.test(segment) ? segment.replace('_', '-') : null;
}

/**
 * Local Cloudflare cache opt-in.
 *
 * The local SCAPI cache is **disabled by default** — every call hits
 * SCAPI fresh. Template developers opt in by setting
 * `SFNEXT_CLOUDFLARE_LOCAL_CACHE=true` in their `.env`. Useful when:
 *  - simulating production cache behavior locally
 *  - tuning per-family TTLs against real SCAPI traffic
 *  - exercising stale-while-revalidate paths during dev
 *
 * Production caching is platform-side and unaffected by this flag —
 * it only governs the local dev SQLite cache fronting `LocalCloudflarePlatformContext`.
 *
 * The flag is read from the Cloudflare bundle's `env` (stamped into the config `vars`
 * by `loadWorkerConfig`) — the Cloudflare runtime's `process.env` is a separate empty
 * bag from the parent Node process, so reading directly from `env`
 * is the only path that works.
 *
 * @env SFNEXT_CLOUDFLARE_LOCAL_CACHE - optional. `'true'` or `'1'` engages
 *   the local SCAPI cache. Anything else (default) keeps it off.
 */
function isLocalCacheEnabled(env: LocalCloudflarePlatformEnv): boolean {
    const value = env.SFNEXT_CLOUDFLARE_LOCAL_CACHE;
    return value === 'true' || value === '1';
}

/**
 * Stamp local-dev SCAPI cache disposition on a `Response`. Non-mutating —
 * returns a fresh `Response` because some `Response` instances (e.g.
 * cached bodies built from a string) have read-only header bags. Headers:
 *
 *   - `x-sfnext-local-cache-status`: hit | stale | miss | bypass | disabled
 *   - `x-sfnext-local-cache-key`: cache key (or SCAPI path for bypass/disabled)
 *   - `x-sfnext-local-cache-age`: ms since the entry was written (hit/stale only)
 *
 * Local-dev only — production has its own platform-side observability.
 */
function stampLocalCacheHeaders(
    response: Response,
    info: { status: 'hit' | 'stale' | 'miss' | 'bypass' | 'disabled'; key: string; ageMs?: number }
): Response {
    const headers = new Headers(response.headers);
    headers.set('x-sfnext-local-cache-status', info.status);
    headers.set('x-sfnext-local-cache-key', info.key);
    if (typeof info.ageMs === 'number') {
        headers.set('x-sfnext-local-cache-age', String(Math.round(info.ageMs)));
    }
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
    });
}

function requireEnv(env: LocalCloudflarePlatformEnv, key: keyof LocalCloudflarePlatformEnv): string {
    const value = env[key];
    if (typeof value !== 'string' || value.length === 0) {
        throw new Error(
            `LocalCloudflarePlatformContext: missing required env var \`${String(key)}\`. Set it in your .env (see .env.default) and restart \`sfnext cloudflare dev\`.`
        );
    }
    return value;
}

/**
 * Resolve the request's `ScapiConfig` from env — the one place
 * `fromFetch` derives `baseUrl` / `shortCode` / `slasClientId`.
 *
 * `SCAPI_PROXY_HOST`, when set, already IS the full SCAPI/SLAS base URL
 * (mirrors MRT's `getScapiBaseUrl()` in `packages/template/src/lib/utils.ts`
 * and `storefront-next-dev`'s `getCommerceCloudApiUrl()`) — in that case
 * `COMMERCE_API_SHORT_CODE` is not required. If present it's carried
 * through only for display (`getScapiShortCode()`); if absent,
 * `getScapiShortCode()` returns `undefined` — this proxied realm simply
 * has no short code, matching MRT's behavior in the same situation.
 * Either way it plays no part in building `baseUrl`. Without a proxy
 * host, `COMMERCE_API_SHORT_CODE` is required and `baseUrl` falls back
 * to the public SCAPI host.
 */
function resolveScapiConfig(env: LocalCloudflarePlatformEnv, orgId: string): ScapiConfig {
    const proxyHost = requireScapiProxyHost(env);
    const shortCode = proxyHost
        ? typeof env.COMMERCE_API_SHORT_CODE === 'string'
            ? env.COMMERCE_API_SHORT_CODE
            : undefined
        : requireEnv(env, 'COMMERCE_API_SHORT_CODE');

    return {
        orgId,
        shortCode,
        baseUrl: proxyHost ?? `https://${shortCode}.api.commercecloud.salesforce.com`,
        slasClientId: typeof env.COMMERCE_API_CLIENT_ID === 'string' ? env.COMMERCE_API_CLIENT_ID : undefined,
    };
}

/**
 * Validate and return the configured `SCAPI_PROXY_HOST`, or `null` when
 * unset — callers fall back to the derived default
 * `https://${shortCode}.api.commercecloud.salesforce.com`.
 *
 * Must be an exact origin: `new URL(value).origin === value` and
 * `protocol === 'https:'`. `origin` never carries a path, query, hash,
 * userinfo, or trailing slash, so comparing it back against the raw
 * value rejects all of those in one check; a port is allowed (it's part
 * of `origin`).
 *
 * Also guards the rename: if the old `SCAPI_DOMAIN` var is still set,
 * throws instead of silently falling back to the public default, since
 * `SCAPI_DOMAIN` is no longer read at all.
 *
 * @env SCAPI_PROXY_HOST - optional. Full SCAPI/SLAS origin override
 *   (scheme + host, no path, query, or trailing slash). Example:
 *   `'https://scapi.example.com'`. When
 *   unset, the default public SCAPI host is derived from
 *   `COMMERCE_API_SHORT_CODE` instead.
 */
function requireScapiProxyHost(env: LocalCloudflarePlatformEnv): string | null {
    if (typeof env.SCAPI_DOMAIN === 'string' && env.SCAPI_DOMAIN.trim().length > 0) {
        throw new Error(
            'LocalCloudflarePlatformContext: SCAPI_DOMAIN is no longer read. Rename it to SCAPI_PROXY_HOST, using the ' +
                'full https:// origin form (e.g. "https://scapi.example.com"), ' +
                'not the bare domain it used to hold.'
        );
    }

    const raw = typeof env.SCAPI_PROXY_HOST === 'string' ? env.SCAPI_PROXY_HOST.trim() : '';
    if (!raw) return null;

    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new Error(
            `LocalCloudflarePlatformContext: SCAPI_PROXY_HOST "${raw}" is not a valid URL. Expected a full https origin ` +
                'with no path, query, hash, or trailing slash (e.g. "https://scapi.example.com").'
        );
    }
    if (url.protocol !== 'https:' || url.origin !== raw) {
        throw new Error(
            `LocalCloudflarePlatformContext: SCAPI_PROXY_HOST "${raw}" is invalid. Expected a full https origin with no ` +
                'path, query, hash, or trailing slash (e.g. "https://scapi.example.com").'
        );
    }
    return raw;
}
