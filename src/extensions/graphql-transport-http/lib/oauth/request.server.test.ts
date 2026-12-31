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
import { describe, expect, it } from 'vitest';
import type { OAuthClient } from './client-registry.server';
import { parseAuthorizationRequest, parsePendingReturnUrl, toPendingReturnUrl, withParams } from './request.server';

const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const client: OAuthClient = {
    clientId: 'app',
    name: 'Acme',
    redirectUris: ['com.acme.app://callback', 'https://acme.example/cb'],
    kind: 'app',
};
const valid = {
    response_type: 'code',
    client_id: 'app',
    redirect_uri: 'com.acme.app://callback',
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    state: 'xyz',
};
const parse = async (overrides: Record<string, string | null> = {}) => {
    const params = new URLSearchParams(valid);
    for (const [key, value] of Object.entries(overrides)) {
        if (value === null) params.delete(key);
        else params.set(key, value);
    }
    return parseAuthorizationRequest(params, [client]);
};

describe('parseAuthorizationRequest', () => {
    it('accepts a valid request', async () => {
        expect(await parse()).toEqual({
            request: { client, redirectUri: 'com.acme.app://callback', codeChallenge: CHALLENGE, state: 'xyz' },
        });
    });

    it('treats state as optional', async () => {
        expect(await parse({ state: null })).toMatchObject({ request: { state: undefined } });
    });

    it('shows an error page, never a redirect, for an unknown client', async () => {
        expect(await parse({ client_id: 'other' })).toEqual({
            rejection: { kind: 'page', description: 'Unknown client' },
        });
    });

    it.each([
        ['prefix', 'com.acme.app://callback/extra'],
        ['trailing slash', 'com.acme.app://callback/'],
        ['case', 'COM.ACME.APP://callback'],
        ['wildcard', 'com.acme.app://*'],
        ['other host', 'https://evil.example/cb'],
        ['query added', 'https://acme.example/cb?x=1'],
        ['missing', ''],
    ])('shows an error page for a near-miss redirect URI (%s)', async (_name, redirectUri) => {
        expect(await parse({ redirect_uri: redirectUri })).toMatchObject({ rejection: { kind: 'page' } });
    });

    it.each([
        ['response_type', { response_type: 'token' }, 'unsupported_response_type'],
        ['plain challenge method', { code_challenge_method: 'plain' }, 'invalid_request'],
        ['missing challenge method', { code_challenge_method: null }, 'invalid_request'],
        ['missing challenge', { code_challenge: null }, 'invalid_request'],
        ['short challenge', { code_challenge: 'abc' }, 'invalid_request'],
        ['oversize state', { state: 'a'.repeat(513) }, 'invalid_request'],
    ])('redirects back an error for a bad %s', async (_name, overrides, error) => {
        expect(await parse(overrides)).toMatchObject({
            rejection: { kind: 'redirect', redirectUri: 'com.acme.app://callback', error },
        });
    });
});

describe('pending return URL', () => {
    it('round-trips a request through the login returnUrl', async () => {
        const parsed = await parse();
        if (!('request' in parsed)) throw new Error('expected a request');
        const url = toPendingReturnUrl(parsed.request);
        expect(url.startsWith('/api/v1/oauth/authorize?')).toBe(true);
        expect(await parsePendingReturnUrl(url, [client])).toEqual(parsed);
    });

    it('is null for any other URL, so a normal login is untouched', async () => {
        expect(await parsePendingReturnUrl(null, [client])).toBeNull();
        expect(await parsePendingReturnUrl('/account', [client])).toBeNull();
        expect(await parsePendingReturnUrl('https://evil.example/api/v1/oauth/authorize', [client])).toBeNull();
        expect(await parsePendingReturnUrl('//evil.example/api/v1/oauth/authorize', [client])).toBeNull();
    });

    it('re-validates: a request for a client that is no longer registered is rejected', async () => {
        const parsed = await parse();
        if (!('request' in parsed)) throw new Error('expected a request');
        expect(await parsePendingReturnUrl(toPendingReturnUrl(parsed.request), [])).toMatchObject({
            rejection: { kind: 'page' },
        });
    });
});

describe('withParams', () => {
    it('keeps an existing query and skips undefined values', () => {
        expect(withParams('https://acme.example/cb?a=1', { code: 'c', state: undefined })).toBe(
            'https://acme.example/cb?a=1&code=c'
        );
        expect(withParams('com.acme.app://callback', { code: 'c' })).toBe('com.acme.app://callback?code=c');
    });
});
