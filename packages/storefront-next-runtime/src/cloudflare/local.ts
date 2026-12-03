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

import type { CloudflarePlatformContext } from './types';
import type { AuthResponse } from '../scapi-client/auth/types';
import { createCommerceApiClients } from '../scapi-client/createClients';
import { markLocalCloudflareContext } from '../scapi-client/cloudflare-wire';
import { fetchScapiRaw, type ScapiConfig } from './scapi-fetch';

export interface LocalCloudflarePlatformEnv {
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
 *    dev).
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

    // ── SCAPI fetch ──

    /** Direct HTTPS to SCAPI, forwarding the current request's access token as a bearer header. */
    fetchScapi(
        path: string,
        options?: {
            method?: string;
            body?: string;
            headers?: Record<string, string>;
        }
    ): Promise<Response> {
        return fetchScapiRaw(this.init.scapi, path, {
            method: (options?.method ?? 'GET').toUpperCase(),
            headers: options?.headers,
            body: options?.body,
            accessToken: this.init.accessToken,
        });
    }
}

function detectLocaleFromPath(pathname: string): string | null {
    const segment = pathname.split('/').filter(Boolean)[0];
    if (!segment) return null;
    // Simple `xx-XX` / `xx_XX` match; template's real site-context middleware
    // resolves the canonical locale. We only need a non-throwing default.
    return /^[a-z]{2}[-_][A-Z]{2}$/.test(segment) ? segment.replace('_', '-') : null;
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
