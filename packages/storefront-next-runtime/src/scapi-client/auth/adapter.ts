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
 * Cloudflare-runtime auth adapter.
 *
 * On the Cloudflare runtime, every SLAS auth call must route through the
 * platform's named RPC methods (`env.EDGE.loginGuestUser`, `refreshToken`,
 * etc.) — not through the SDK's internal HTTP path that goes via
 * `fetchScapi`. The platform unconditionally injects `Authorization:
 * Bearer <pool-token>` on `fetchScapi` which SLAS rejects, leading the
 * SDK auth client to error and the template's auth middleware to clear
 * every cookie on every request.
 *
 * This adapter exposes the same `AuthNamespace` shape the SDK builds
 * normally, but every method delegates to a `CloudflarePlatformContext`-shaped object
 * the customer passes through `createCommerceApiClients({ auth })`.
 * Templates stay 100% runtime-agnostic — they call `clients.auth.X(...)`
 * and never see this adapter.
 */

import type { AuthNamespace, AuthResponse } from './types';

/**
 * Public auth adapter contract — the shape `createCommerceApiClients`
 * accepts on its `auth` option to replace the SDK's internal SLAS
 * implementation.
 *
 * Customers writing their own auth integration (federated identity,
 * on-prem auth proxy, custom SLAS client, platform delegate)
 * implement this interface; the SDK's `clients.auth.*` namespace
 * forwards every call to the matching method here.
 *
 * The 11 methods cover the full SLAS contract used by the SDK auth
 * helpers — `loginGuestUser`, `refreshToken`, `loginRegisteredUser`,
 * `logout`, the social/passwordless/password sub-flows. Unused methods
 * still need to exist (the SDK's helper namespace exposes them all);
 * implementations that don't support a given flow can throw a clear
 * "not supported" error.
 */
export interface AuthAdapter {
    /**
     * @param options.siteId Resolved site id, sent to the platform as the
     *   SLAS `channel_id` for this call. The SDK always forwards the
     *   per-request resolved site — there is no platform-side default.
     */
    loginGuestUser(options: { siteId: string; usid?: string }): Promise<AuthResponse | null>;
    /**
     * @param options.siteId Resolved site id, sent to the platform as the
     *   SLAS `channel_id` for this call. The SDK always forwards the
     *   per-request resolved site — there is no platform-side default.
     */
    refreshToken(refreshToken: string, options: { siteId: string; dnt?: boolean }): Promise<AuthResponse>;
    /**
     * @param params.siteId Resolved site id, sent to the platform as the
     *   SLAS `channel_id` for this call. The SDK always forwards the
     *   per-request resolved site — there is no platform-side default.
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
     * @param params.siteId Resolved site id, sent to the platform as the
     *   SLAS `channel_id` for this call. The SDK always forwards the
     *   per-request resolved site — there is no platform-side default.
     */
    logout(params: { accessToken: string; refreshToken: string; siteId: string }): Promise<unknown>;
    /**
     * @param params.siteId Resolved site id, sent to the platform as the
     *   SLAS `channel_id` for this call. The SDK always forwards the
     *   per-request resolved site — there is no platform-side default.
     */
    getSocialAuthorizationUrl(params: {
        hint: string;
        redirectUri: string;
        siteId: string;
        usid?: string;
    }): Promise<{ url: string; codeVerifier: string }>;
    /**
     * @param params.siteId Resolved site id, sent to the platform as the
     *   SLAS `channel_id` for this call. The SDK always forwards the
     *   per-request resolved site — there is no platform-side default.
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
     * @param params.siteId Resolved site id, sent to the platform as the
     *   SLAS `channel_id` for this call. The SDK always forwards the
     *   per-request resolved site — there is no platform-side default.
     */
    authorizePasswordless(params: {
        userId: string;
        mode: 'email' | 'sms' | 'callback';
        callbackUri?: string;
        siteId: string;
        usid?: string;
        locale?: string;
    }): Promise<unknown>;
    // No siteId — the underlying SLAS `getPasswordLessAccessToken` call
    // doesn't take `channel_id` (MRT's `auth/index.ts` sends none either).
    exchangePasswordlessToken(params: {
        pwdlessLoginToken: string;
        /** Same user ID passed to `authorizePasswordless`; SLAS rejects the exchange on mismatch. */
        loginId: string;
        usid?: string;
        dnt?: boolean;
    }): Promise<AuthResponse>;
    /**
     * @param params.siteId Resolved site id, sent to the platform as the
     *   SLAS `channel_id` for this call. The SDK always forwards the
     *   per-request resolved site — there is no platform-side default.
     */
    requestPasswordReset(params: {
        userId: string;
        mode: 'email' | 'sms' | 'callback';
        callbackUri?: string;
        siteId: string;
        locale?: string;
    }): Promise<unknown>;
    /**
     * @param params.siteId Resolved site id, sent to the platform as the
     *   SLAS `channel_id` for this call. The SDK always forwards the
     *   per-request resolved site — there is no platform-side default.
     */
    resetPassword(params: { userId: string; token: string; newPassword: string; siteId: string }): Promise<unknown>;
}

/**
 * Build an `AuthNamespace`-shaped object that delegates to an
 * `CloudflarePlatformContext`. `redirectUri` is the SLAS-registered callback the
 * template configured (`config.commerce.api.callback` resolved against
 * the app origin) — same value the SDK auth client derives from its
 * own config. `siteId` is the per-request resolved site — kept in
 * closure and sent as the SLAS `channel_id` on every call that needs
 * it, mirroring what `createAuthHelpers` does on MRT.
 *
 * Cast to `AuthNamespace` at the return because the platform's
 * passwordless/password methods return `Promise<unknown>` while the
 * SDK's typed response is `ReturnType<ShopperLoginClient['X']>`. Both
 * shapes round-trip through the SLAS API — the cast just papers over
 * the SDK's private inferred type so consumers see the public shape.
 */
export function createAdapterAuthHelpers(
    Cloudflare: AuthAdapter,
    options: { redirectUri: string; siteId: string; webAuthn?: AuthNamespace['webAuthn'] }
): Omit<
    AuthNamespace,
    | 'migrateLegacyGuest'
    | 'normalizeUUID'
    | 'createSessionKey'
    | 'usid'
    | 'resolveClientContextToken'
    | 'resolveSCAPIRequestAuth'
> {
    const { redirectUri, siteId } = options;
    return {
        async loginAsGuest(opts) {
            const tokens = await Cloudflare.loginGuestUser({ siteId, ...(opts?.usid && { usid: opts.usid }) });
            if (!tokens) throw new Error('Cloudflare.loginGuestUser returned null');
            return tokens;
        },
        async refreshToken({ refreshToken, dnt }) {
            return Cloudflare.refreshToken(refreshToken, { siteId, ...(dnt !== undefined && { dnt }) });
        },
        async loginWithCredentials({ username, password, usid, dnt }) {
            return Cloudflare.loginRegisteredUser({
                username,
                password,
                redirectUri,
                siteId,
                ...(usid && { usid }),
                ...(dnt !== undefined && { dnt }),
            });
        },
        // SDK's `logout` returns `TokenResponse`; platform returns the same
        // upstream payload typed as `unknown`. Cast at the boundary.
        logout: ((params) => Cloudflare.logout({ ...params, siteId })) as AuthNamespace['logout'],
        social: {
            getAuthorizationUrl: (opts) =>
                Cloudflare.getSocialAuthorizationUrl({
                    hint: opts.hint,
                    redirectUri: opts.redirectUri ?? redirectUri,
                    siteId,
                    ...(opts.usid && { usid: opts.usid }),
                }),
            exchangeCode: (opts) =>
                Cloudflare.exchangeSocialCode({
                    code: opts.code,
                    codeVerifier: opts.codeVerifier,
                    redirectUri: opts.redirectUri,
                    siteId,
                    ...(opts.usid && { usid: opts.usid }),
                    ...(opts.dnt !== undefined && { dnt: opts.dnt }),
                }),
        },
        passwordless: {
            authorize: ((opts: Parameters<AuthNamespace['passwordless']['authorize']>[0]) =>
                Cloudflare.authorizePasswordless({ ...opts, siteId })) as AuthNamespace['passwordless']['authorize'],
            exchangeToken: (opts) =>
                Cloudflare.exchangePasswordlessToken({
                    pwdlessLoginToken: opts.pwdlessLoginToken,
                    loginId: opts.loginId,
                    ...(opts.dnt !== undefined && { dnt: opts.dnt }),
                }),
        },
        password: {
            requestReset: ((opts: Parameters<AuthNamespace['password']['requestReset']>[0]) =>
                Cloudflare.requestPasswordReset({ ...opts, siteId })) as AuthNamespace['password']['requestReset'],
            reset: ((opts: Parameters<AuthNamespace['password']['reset']>[0]) =>
                Cloudflare.resetPassword({
                    userId: opts.userId,
                    token: opts.token,
                    newPassword: opts.newPassword,
                    siteId,
                })) as AuthNamespace['password']['reset'],
        },
        // OTP namespace landed in upstream after this branch was cut. The
        // platform's `EdgeRpcTarget` doesn't expose OTP methods yet — when
        // it does, mirror the pattern used by `password`/`passwordless` and
        // delegate. Until then, surface a clear error rather than silently
        // routing through the SDK's HTTP path (which would hit the
        // Bearer-pool-token bug we built this adapter to avoid).
        otp: {
            request: (() => {
                throw new Error('OTP request not yet supported on Cloudflare — platform RPC method pending.');
            }) as AuthNamespace['otp']['request'],
            verify: (() => {
                throw new Error('OTP verify not yet supported on Cloudflare — platform RPC method pending.');
            }) as AuthNamespace['otp']['verify'],
        },
        webAuthn: options.webAuthn ?? ({} as AuthNamespace['webAuthn']),
    };
}
