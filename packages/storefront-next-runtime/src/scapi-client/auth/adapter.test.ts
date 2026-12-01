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

import { describe, it, expect, vi } from 'vitest';
import { createAdapterAuthHelpers, type AuthAdapter } from './adapter';
import type { AuthResponse } from './types';

const TOKENS: AuthResponse = {
    access_token: 'at',
    refresh_token: 'rt',
    expires_in: 1800,
    refresh_token_expires_in: 2592000,
    token_type: 'Bearer',
    usid: 'u-1',
    customer_id: 'c-1',
    enc_user_id: 'e-1',
    idp_access_token: '',
    dwsid: 'dw',
} as unknown as AuthResponse;

type MockedAdapter = { [K in keyof AuthAdapter]: ReturnType<typeof vi.fn> };

function makeAdapter(): MockedAdapter {
    return {
        loginGuestUser: vi.fn(),
        refreshToken: vi.fn(),
        loginRegisteredUser: vi.fn(),
        logout: vi.fn(),
        getSocialAuthorizationUrl: vi.fn(),
        exchangeSocialCode: vi.fn(),
        authorizePasswordless: vi.fn(),
        exchangePasswordlessToken: vi.fn(),
        requestPasswordReset: vi.fn(),
        resetPassword: vi.fn(),
    };
}

/**
 * Cast the `vi.fn()` bag into the structural `AuthAdapter` the adapter
 * expects. Direct intersection types generate a TS contradiction in
 * vitest 4 (the mock signature widens to `Procedure | Constructable`).
 * The cast is local to tests; production code never crosses this boundary.
 */
const asAdapter = (m: MockedAdapter): AuthAdapter => m as unknown as AuthAdapter;

const REDIRECT = 'https://example.test/callback';
const SITE_ID = 'RefArch';

describe('createAdapterAuthHelpers', () => {
    it('loginAsGuest delegates to Cloudflare.loginGuestUser with siteId and returns tokens', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.loginGuestUser.mockResolvedValue(TOKENS);
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await expect(auth.loginAsGuest({ usid: 'u-1' })).resolves.toBe(TOKENS);
        expect(Cloudflare.loginGuestUser).toHaveBeenCalledWith({ siteId: SITE_ID, usid: 'u-1' });
    });

    it('loginAsGuest sends only siteId when no usid (matches platform RPC contract)', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.loginGuestUser.mockResolvedValue(TOKENS);
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await auth.loginAsGuest();
        expect(Cloudflare.loginGuestUser).toHaveBeenCalledWith({ siteId: SITE_ID });
    });

    it('loginAsGuest throws when Cloudflare returns null (pool refused)', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.loginGuestUser.mockResolvedValue(null);
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await expect(auth.loginAsGuest()).rejects.toThrow('Cloudflare.loginGuestUser returned null');
    });

    it('refreshToken passes positional refreshToken + options (siteId + dnt) to Cloudflare', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.refreshToken.mockResolvedValue(TOKENS);
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await auth.refreshToken({ refreshToken: 'rt-1', dnt: true });
        expect(Cloudflare.refreshToken).toHaveBeenCalledWith('rt-1', { siteId: SITE_ID, dnt: true });
    });

    it('refreshToken sends only siteId when no dnt set', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.refreshToken.mockResolvedValue(TOKENS);
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await auth.refreshToken({ refreshToken: 'rt-1' });
        expect(Cloudflare.refreshToken).toHaveBeenCalledWith('rt-1', { siteId: SITE_ID });
    });

    it('loginWithCredentials injects the constructor redirectUri and siteId', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.loginRegisteredUser.mockResolvedValue(TOKENS);
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await auth.loginWithCredentials({ username: 'u', password: 'p', usid: 'u-1', dnt: false });
        expect(Cloudflare.loginRegisteredUser).toHaveBeenCalledWith({
            username: 'u',
            password: 'p',
            redirectUri: REDIRECT,
            siteId: SITE_ID,
            usid: 'u-1',
            dnt: false,
        });
    });

    it('logout delegates to Cloudflare.logout with siteId', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.logout.mockResolvedValue({});
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await auth.logout({ accessToken: 'at-1', refreshToken: 'rt-1' });
        expect(Cloudflare.logout).toHaveBeenCalledWith({ accessToken: 'at-1', refreshToken: 'rt-1', siteId: SITE_ID });
    });

    it('social.getAuthorizationUrl falls back to constructor redirectUri when caller omits, and sends siteId', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.getSocialAuthorizationUrl.mockResolvedValue({ url: 'u', codeVerifier: 'cv' });
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await auth.social.getAuthorizationUrl({ hint: 'google' });
        expect(Cloudflare.getSocialAuthorizationUrl).toHaveBeenCalledWith({
            hint: 'google',
            redirectUri: REDIRECT,
            siteId: SITE_ID,
        });
    });

    it('social.getAuthorizationUrl honors caller-supplied redirectUri', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.getSocialAuthorizationUrl.mockResolvedValue({ url: 'u', codeVerifier: 'cv' });
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await auth.social.getAuthorizationUrl({
            hint: 'google',
            redirectUri: 'https://override.test/cb',
            usid: 'u-1',
        });
        expect(Cloudflare.getSocialAuthorizationUrl).toHaveBeenCalledWith({
            hint: 'google',
            redirectUri: 'https://override.test/cb',
            siteId: SITE_ID,
            usid: 'u-1',
        });
    });

    it('social.exchangeCode passes through every field, including siteId', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.exchangeSocialCode.mockResolvedValue(TOKENS);
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await auth.social.exchangeCode({
            code: 'c',
            codeVerifier: 'cv',
            redirectUri: 'https://override.test/cb',
            usid: 'u-1',
            dnt: true,
        });
        expect(Cloudflare.exchangeSocialCode).toHaveBeenCalledWith({
            code: 'c',
            codeVerifier: 'cv',
            redirectUri: 'https://override.test/cb',
            siteId: SITE_ID,
            usid: 'u-1',
            dnt: true,
        });
    });

    it('passwordless.authorize delegates straight through with siteId merged in', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.authorizePasswordless.mockResolvedValue({ ok: true });
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await auth.passwordless.authorize({
            userId: 'u@x',
            mode: 'email',
            callbackUri: 'https://x.test/cb',
            locale: 'en-US',
        });
        expect(Cloudflare.authorizePasswordless).toHaveBeenCalledWith({
            userId: 'u@x',
            mode: 'email',
            callbackUri: 'https://x.test/cb',
            locale: 'en-US',
            siteId: SITE_ID,
        });
    });

    it('passwordless.exchangeToken delegates with optional usid + dnt, and no siteId (SLAS call has no channel_id)', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.exchangePasswordlessToken.mockResolvedValue(TOKENS);
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await auth.passwordless.exchangeToken({ pwdlessLoginToken: 'plt', loginId: 'u@x' });
        expect(Cloudflare.exchangePasswordlessToken).toHaveBeenCalledWith({
            pwdlessLoginToken: 'plt',
            loginId: 'u@x',
        });
    });

    it('password.requestReset delegates straight through with siteId merged in', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.requestPasswordReset.mockResolvedValue({ ok: true });
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await auth.password.requestReset({ userId: 'u@x', mode: 'email', callbackUri: 'https://x.test/cb' });
        expect(Cloudflare.requestPasswordReset).toHaveBeenCalledWith({
            userId: 'u@x',
            mode: 'email',
            callbackUri: 'https://x.test/cb',
            siteId: SITE_ID,
        });
    });

    it('password.reset delegates with the trimmed shape plus siteId', async () => {
        const Cloudflare = makeAdapter();
        Cloudflare.resetPassword.mockResolvedValue({ ok: true });
        const auth = createAdapterAuthHelpers(asAdapter(Cloudflare), { redirectUri: REDIRECT, siteId: SITE_ID });

        await auth.password.reset({ userId: 'u@x', token: 'tok', newPassword: 'newpw' });
        expect(Cloudflare.resetPassword).toHaveBeenCalledWith({
            userId: 'u@x',
            token: 'tok',
            newPassword: 'newpw',
            siteId: SITE_ID,
        });
    });
});
