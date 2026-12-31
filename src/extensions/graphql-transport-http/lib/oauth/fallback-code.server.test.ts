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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { oauthContext, REDIRECT_URI, CHALLENGE } from '@/extensions/graphql-transport-http/test-utils/oauth';
import {
    isFallbackCode,
    markFallbackCodeUsed,
    openFallbackCode,
    resetUsedFallbackCodes,
    sealFallbackCode,
    openGuestOAuthContext,
    sealGuestOAuthContext,
} from './fallback-code.server';
import type { OAuthAuthorizationRequest } from './request.server';

// The test environment is jsdom, where the real helper (server-only) always answers `undefined`.
vi.mock('@/lib/api-clients.server', () => ({
    getSlasClientSecret: () => process.env.COMMERCE_API_SLAS_SECRET || undefined,
}));
vi.mock('@/lib/origin', () => ({ getAppOrigin: () => 'https://shop.example' }));

const request: OAuthAuthorizationRequest = {
    client: { clientId: 'app', name: 'Acme', redirectUris: [REDIRECT_URI], kind: 'app' },
    redirectUri: REDIRECT_URI,
    codeChallenge: CHALLENGE,
};

function contextFor(siteId: string): RouterContextProvider {
    const context = oauthContext();
    context.set(siteContext, { site: { id: siteId } } as never);
    return context;
}

describe('fallback code', () => {
    beforeEach(() => {
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', 'slas-secret');
        resetUsedFallbackCodes();
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.useRealTimers();
    });

    it('round-trips the refresh token and every claim the token endpoint re-checks', async () => {
        const code = await sealFallbackCode(contextFor('RefArch'), request, 'refresh-1');

        expect(isFallbackCode(code)).toBe(true);
        expect(await openFallbackCode(contextFor('RefArch'), code)).toMatchObject({
            refreshToken: 'refresh-1',
            clientId: 'app',
            redirectUri: REDIRECT_URI,
            codeChallenge: CHALLENGE,
        });
    });

    it('does not expose the refresh token in the code', async () => {
        const code = await sealFallbackCode(contextFor('RefArch'), request, 'refresh-1');
        expect(code).not.toContain('refresh-1');
        expect(Buffer.from(code.split('.')[0], 'base64url').toString()).not.toContain('refresh-1');
    });

    it('refuses to seal without a SLAS secret (public client)', async () => {
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', '');
        await expect(sealFallbackCode(contextFor('RefArch'), request, 'r')).rejects.toThrow(/private SLAS client/);
    });

    it('rejects a tampered code', async () => {
        const code = await sealFallbackCode(contextFor('RefArch'), request, 'r');
        const parts = code.split('.');
        parts[3] = `${parts[3].slice(0, -2)}${parts[3].endsWith('AA') ? 'BB' : 'AA'}`;
        expect(await openFallbackCode(contextFor('RefArch'), parts.join('.'))).toBeNull();
    });

    it('rejects a code sealed for another site', async () => {
        const code = await sealFallbackCode(contextFor('RefArch'), request, 'r');
        expect(await openFallbackCode(contextFor('Other'), code)).toBeNull();
    });

    it('rejects a code sealed with another secret', async () => {
        const code = await sealFallbackCode(contextFor('RefArch'), request, 'r');
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', 'rotated');
        expect(await openFallbackCode(contextFor('RefArch'), code)).toBeNull();
    });

    it('rejects an expired code', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const code = await sealFallbackCode(contextFor('RefArch'), request, 'r');
        vi.setSystemTime(Date.now() + 61_000);
        expect(await openFallbackCode(contextFor('RefArch'), code)).toBeNull();
    });

    it('rejects a SLAS code and garbage', async () => {
        expect(isFallbackCode('slas-opaque-code')).toBe(false);
        expect(await openFallbackCode(contextFor('RefArch'), 'a.b.c.d.e')).toBeNull();
    });

    it('marks a code used once per instance', () => {
        const exp = Math.floor(Date.now() / 1000) + 60;
        expect(markFallbackCodeUsed('x'.repeat(60), exp)).toBe(true);
        expect(markFallbackCodeUsed('x'.repeat(60), exp)).toBe(false);
    });
});

describe('protected guest OAuth context', () => {
    const guest = {
        usid: 'guest-usid',
        clientId: 'app',
        redirectUri: REDIRECT_URI,
        codeChallenge: CHALLENGE,
        state: 'state',
    };

    beforeEach(() => vi.stubEnv('SFNEXT_OAUTH_CODE_SECRET', 'test-only-secret-at-least-32-bytes-long'));
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.useRealTimers();
    });

    it('binds the context to its deployment and site and keeps guest identity encrypted', async () => {
        const value = await sealGuestOAuthContext(contextFor('RefArch'), guest);
        expect(value).not.toContain('guest-usid');
        expect(await openGuestOAuthContext(contextFor('RefArch'), value)).toMatchObject(guest);
        expect(await openGuestOAuthContext(contextFor('Other'), value)).toBeNull();
        vi.stubEnv('SFNEXT_OAUTH_CODE_SECRET', 'rotated-secret-at-least-32-bytes-long');
        expect(await openGuestOAuthContext(contextFor('RefArch'), value)).toBeNull();
    });

    it('does not extend the verified guest credential expiry', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const expiry = Date.now() + 30_000;
        const value = await sealGuestOAuthContext(contextFor('RefArch'), guest, expiry);
        vi.setSystemTime(expiry + 1_000);
        expect(await openGuestOAuthContext(contextFor('RefArch'), value)).toBeNull();
    });

    it('allows slow password entry and retries before rejecting expired context', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const value = await sealGuestOAuthContext(contextFor('RefArch'), guest);
        vi.setSystemTime(Date.now() + 120_000);
        expect(await openGuestOAuthContext(contextFor('RefArch'), value)).toMatchObject(guest);
        expect(await openGuestOAuthContext(contextFor('RefArch'), value)).toMatchObject(guest);
        vi.setSystemTime(Date.now() + 481_000);
        expect(await openGuestOAuthContext(contextFor('RefArch'), value)).toBeNull();
    });
});
