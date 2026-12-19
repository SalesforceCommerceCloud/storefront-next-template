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
import { describe, expect, it, vi } from 'vitest';
import { auditDenied, authDataFromAccessToken, getBearerAccessToken } from './bearer-auth.server';

describe('getBearerAccessToken', () => {
    const request = (authorization?: string) =>
        new Request('https://x.test/api/v1/sessions', {
            headers: authorization === undefined ? {} : { Authorization: authorization },
        });

    it.each([
        ['a Bearer token', 'Bearer abc.def', 'abc.def'],
        ['a Bearer token with surrounding spaces', 'Bearer   abc ', 'abc'],
        ['an empty Bearer token', 'Bearer ', null],
        ['another scheme', 'Basic abc', null],
        ['a lowercase scheme', 'bearer abc', null],
        ['a scheme without the separating space', 'Bearerabc', null],
    ])('returns the right value for %s', (_name, header, expected) => {
        expect(getBearerAccessToken(request(header))).toBe(expected);
    });

    it('returns null without an Authorization header', () => {
        expect(getBearerAccessToken(request())).toBeNull();
    });
});

describe('authDataFromAccessToken', () => {
    const token = (claims: Record<string, unknown>) =>
        `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
    const exp = Math.floor(Date.now() / 1000) + 600;
    const sub = 'cc-slas::zzrf_001::scid:client::usid:the-usid';
    const guestIsb = 'uido:slas::upn:Guest::uidn:Guest User::gcid:guest-id::chid:site';

    it('derives guest auth data from the claims', () => {
        expect(authDataFromAccessToken(token({ exp, sub, isb: guestIsb }))).toEqual({
            authData: {
                accessToken: token({ exp, sub, isb: guestIsb }),
                accessTokenExpiry: exp * 1000,
                usid: 'the-usid',
                userType: 'guest',
                customerId: 'guest-id',
            },
        });
    });

    it('uses the registered customer for a registered token', () => {
        const result = authDataFromAccessToken(token({ exp, sub, isb: `${guestIsb}::rcid:registered-id` }));

        expect(result).toMatchObject({ authData: { userType: 'registered', customerId: 'registered-id' } });
    });

    it.each([
        ['no expiry', { sub, isb: guestIsb }],
        ['no usid', { exp, isb: guestIsb }],
        ['no customer', { exp, sub }],
    ])('rejects a token with %s as invalid', (_name, claims) => {
        expect(authDataFromAccessToken(token(claims))).toEqual({ error: 'invalid_token' });
    });

    it('rejects something that is not a JWT as invalid', () => {
        expect(authDataFromAccessToken('nope')).toEqual({ error: 'invalid_token' });
    });

    it('rejects an expired token as expired', () => {
        expect(authDataFromAccessToken(token({ exp: exp - 1200, sub, isb: guestIsb }))).toEqual({
            error: 'token_expired',
        });
    });
});

describe('auditDenied', () => {
    it('warns in the audit format with an anonymous actor, the denial reason and no request data', () => {
        const logger = { warn: vi.fn() };

        auditDenied(logger as never, 'headless-session-request', '/api/v1/sessions', 'guest-token-rejected');

        expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Auth audit', {
            category: 'auth-audit',
            actor: 'anonymous',
            action: 'headless-session-request',
            target: '/api/v1/sessions',
            timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
            outcome: 'denied',
            reason: 'guest-token-rejected',
        });
    });
});
