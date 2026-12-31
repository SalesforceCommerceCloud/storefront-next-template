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
import { createApiClients } from '@/lib/api-clients.server';
import { refreshAccessToken } from '@/middlewares/auth.server';
import { slasApiError, slasTokens } from '@/test-utils/headless-session';
import {
    CHALLENGE,
    REDIRECT_URI,
    VERIFIER,
    authorizeParams,
    formRequest,
    oauthContext,
} from '@/extensions/graphql-transport-http/test-utils/oauth';
import {
    sealFallbackCode,
    sealSlasCode,
    resetUsedFallbackCodes,
} from '@/extensions/graphql-transport-http/lib/oauth/fallback-code.server';
import type { OAuthAuthorizationRequest } from '@/extensions/graphql-transport-http/lib/oauth/request.server';
import { loader as authorize } from './api.v1.oauth.authorize';
import { loader as cont } from './api.v1.oauth.continue';
import { action as token } from './api.v1.oauth.token';
import { action as revoke } from './api.v1.oauth.revoke';
import { loader as authServerMetadata } from './[.]well-known.oauth-authorization-server';

vi.mock('@/lib/api-clients.server', () => ({
    createApiClients: vi.fn(),
    getSlasClientSecret: () => process.env.COMMERCE_API_SLAS_SECRET || undefined,
}));
vi.mock('@/middlewares/auth.server', () => ({ refreshAccessToken: vi.fn() }));
vi.mock('@/lib/url.server', () => ({ buildUrlFromContext: (path: string) => `/us/en${path}` }));
vi.mock('@/lib/origin', () => ({ getAppOrigin: () => 'https://shop.example' }));
const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));

const BASE = 'https://shop.example/api/v1/oauth';
const loaderArgs = (path: string, params: URLSearchParams, context = oauthContext()) =>
    ({ request: new Request(`${BASE}/${path}?${params}`), context, params: {} }) as never;
const actionArgs = (path: string, fields: Record<string, string>, context = oauthContext()) =>
    ({ request: formRequest(`${BASE}/${path}`, fields), context, params: {} }) as never;

describe('GET /api/v1/oauth/authorize', () => {
    beforeEach(() => vi.stubEnv('SFNEXT_OAUTH_CODE_SECRET', 'test-only-oauth-code-secret-at-least-32-characters'));
    afterEach(() => vi.unstubAllEnvs());

    it('rejects an undersized OAuth code secret before showing the login page', async () => {
        vi.stubEnv('SFNEXT_OAUTH_CODE_SECRET', 'short');
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', '');
        const response = await authorize(loaderArgs('authorize', authorizeParams()));
        expect(response.status).toBe(500);
        expect(await response.text()).toContain('SFNEXT_OAUTH_CODE_SECRET');
    });

    it('reports missing code-sealing configuration before showing the login page', async () => {
        vi.stubEnv('SFNEXT_OAUTH_CODE_SECRET', '');
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', '');
        const response = await authorize(loaderArgs('authorize', authorizeParams()));
        expect(response.status).toBe(500);
        expect(await response.text()).toContain('SFNEXT_OAUTH_CODE_SECRET');
    });

    it('sends a valid request to the login page with the request as returnUrl', async () => {
        const response = await authorize(loaderArgs('authorize', authorizeParams()));

        expect(response.status).toBe(302);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
        const location = new URL(response.headers.get('Location') as string, 'https://shop.example');
        expect(location.pathname).toBe('/us/en/login');
        const returnUrl = new URL(location.searchParams.get('returnUrl') as string, 'https://shop.example');
        expect(returnUrl.pathname).toBe('/api/v1/oauth/authorize');
        expect(returnUrl.searchParams.get('code_challenge')).toBe(CHALLENGE);
        expect(returnUrl.searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
        expect(returnUrl.searchParams.get('state')).toBe('xyz');
    });

    it('shows an error page for an unregistered redirect URI instead of redirecting', async () => {
        const response = await authorize(
            loaderArgs('authorize', authorizeParams({ redirect_uri: 'https://evil.example/cb' }))
        );
        expect(response.status).toBe(400);
        expect(response.headers.get('Location')).toBeNull();
    });

    it('redirects a protocol error back to the app with state and iss', async () => {
        const response = await authorize(loaderArgs('authorize', authorizeParams({ code_challenge_method: 'plain' })));
        const location = new URL(response.headers.get('Location') as string);
        expect(location.searchParams.get('error')).toBe('invalid_request');
        expect(location.searchParams.get('state')).toBe('xyz');
        expect(location.searchParams.get('iss')).toBe('https://shop.example');
    });

    it.each([
        'client_id',
        'redirect_uri',
        'code_challenge',
        'state',
    ])('refuses repeated authorization parameter %s without choosing a redirect', async (name) => {
        const params = authorizeParams();
        params.append(name, params.get(name) as string);
        const response = await authorize(loaderArgs('authorize', params));
        expect(response.status).toBe(400);
        expect(response.headers.get('Location')).toBeNull();
    });

    it('is 404 when OAuth is off', async () => {
        const response = await authorize(loaderArgs('authorize', authorizeParams(), oauthContext(null)));
        expect(response.status).toBe(404);
    });
});

describe('GET /api/v1/oauth/continue', () => {
    it('answers the app with access_denied, state and iss', async () => {
        const response = await cont(loaderArgs('continue', authorizeParams()));
        const location = new URL(response.headers.get('Location') as string);
        expect(`${location.protocol}//${location.host}`).toBe(REDIRECT_URI);
        expect(location.searchParams.get('error')).toBe('access_denied');
        expect(location.searchParams.get('state')).toBe('xyz');
        expect(location.searchParams.get('iss')).toBe('https://shop.example');
    });

    it('does not redirect to an unregistered URI', async () => {
        const response = await cont(
            loaderArgs('continue', authorizeParams({ redirect_uri: 'https://evil.example/cb' }))
        );
        expect(response.headers.get('Location')).toBeNull();
    });
});

describe('POST /api/v1/oauth/token', () => {
    const exchangeAuthorizationCode = vi.fn();
    const grant = {
        grant_type: 'authorization_code',
        client_id: 'app',
        code: 'slas-code',
        code_verifier: VERIFIER,
        redirect_uri: REDIRECT_URI,
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        vi.stubEnv('SFNEXT_OAUTH_CODE_SECRET', 'test-only-oauth-code-secret-at-least-32-characters');
        grant.code = await sealSlasCode(
            oauthContext(),
            {
                client: { clientId: 'app', name: 'Acme', kind: 'app', redirectUris: [REDIRECT_URI] },
                redirectUri: REDIRECT_URI,
                codeChallenge: CHALLENGE,
            },
            'slas-code',
            'u1'
        );
        exchangeAuthorizationCode.mockResolvedValue(slasTokens);
        vi.mocked(createApiClients).mockReturnValue({ auth: { exchangeAuthorizationCode } } as never);
    });

    afterEach(() => vi.unstubAllEnvs());

    it('redeems the SLAS code with the app verifier and answers an RFC 6749 token response', async () => {
        const response = await token(actionArgs('token', { ...grant, usid: 'u1' }));

        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(await response.json()).toEqual({
            access_token: 'access',
            token_type: 'Bearer',
            expires_in: 1800,
            refresh_token: 'refresh-2',
            refresh_token_expires_in: 7776000,
            id_token: 'id',
            usid: 'usid',
            customer_id: 'customer',
        });
        expect(exchangeAuthorizationCode).toHaveBeenCalledWith({
            code: 'slas-code',
            codeVerifier: VERIFIER,
            redirectUri: undefined,
            usid: 'u1',
        });
    });

    it('retries with the social callback when SLAS refuses the default redirect URI', async () => {
        exchangeAuthorizationCode.mockRejectedValueOnce(slasApiError(400)).mockResolvedValueOnce(slasTokens);
        const response = await token(actionArgs('token', grant));
        expect(response.status).toBe(200);
        expect(exchangeAuthorizationCode).toHaveBeenCalledTimes(2);
        expect(exchangeAuthorizationCode.mock.calls[1][0].redirectUri).toMatch(/social-callback$/);
    });

    it('maps a SLAS refusal to invalid_grant without leaking the upstream message', async () => {
        exchangeAuthorizationCode.mockRejectedValue(slasApiError(400, 'secret detail'));
        const response = await token(actionArgs('token', grant));
        expect(response.status).toBe(400);
        const body = await response.json();
        expect(body.error).toBe('invalid_grant');
        expect(JSON.stringify(body)).not.toContain('secret detail');
    });

    it('maps an upstream fault to server_error and does not retry it', async () => {
        exchangeAuthorizationCode.mockRejectedValue(slasApiError(500));
        const response = await token(actionArgs('token', grant));
        expect(response.status).toBe(500);
        expect((await response.json()).error).toBe('server_error');
        expect(exchangeAuthorizationCode).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['unknown client', { client_id: 'other' }, 401, 'invalid_client'],
        ['unregistered redirect_uri', { redirect_uri: 'com.acme.app://other' }, 400, 'invalid_grant'],
        ['missing code', { code: '' }, 400, 'invalid_request'],
        ['short verifier', { code_verifier: 'short' }, 400, 'invalid_request'],
        ['missing verifier', { code_verifier: '' }, 400, 'invalid_request'],
        ['wrong verifier', { code_verifier: 'x'.repeat(43) }, 400, 'invalid_grant'],
        ['malformed code', { code: 'sfcc1.invalid' }, 400, 'invalid_grant'],
        ['unwrapped upstream code', { code: 'slas-code' }, 400, 'invalid_grant'],
    ])('refuses %s before calling SLAS', async (_name, override, status, error) => {
        const response = await token(actionArgs('token', { ...grant, ...override }));
        expect(response.status).toBe(status);
        expect((await response.json()).error).toBe(error);
        expect(exchangeAuthorizationCode).not.toHaveBeenCalled();
    });

    it('audits a rejected redirect without logging its contents', async () => {
        const response = await token(actionArgs('token', { ...grant, redirect_uri: 'com.acme.app://unexpected' }));
        expect(response.status).toBe(400);
        expect(logger.warn).toHaveBeenCalledWith(
            'Auth audit',
            expect.objectContaining({
                action: 'oauth-token',
                outcome: 'denied',
                reason: 'invalid-grant',
            })
        );
        expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('com.acme.app://unexpected');
    });

    it('audits a rejected authorization code without logging credentials', async () => {
        const response = await token(actionArgs('token', { ...grant, code: 'sfcc1.invalid' }));
        expect(response.status).toBe(400);
        expect(logger.warn).toHaveBeenCalledWith(
            'Auth audit',
            expect.objectContaining({
                actor: 'anonymous',
                action: 'oauth-token',
                target: 'authenticated-session',
                outcome: 'denied',
            })
        );
        expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('sfcc1.invalid');
    });

    it('refuses an expired password code before calling SLAS', async () => {
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 600_000);
        try {
            const response = await token(actionArgs('token', grant));
            expect(response.status).toBe(400);
            expect((await response.json()).error).toBe('invalid_grant');
            expect(exchangeAuthorizationCode).not.toHaveBeenCalled();
        } finally {
            clock.mockRestore();
        }
    });

    it('rejects an unknown grant type and a repeated parameter', async () => {
        expect((await (await token(actionArgs('token', { grant_type: 'password' }))).json()).error).toBe(
            'unsupported_grant_type'
        );
        const repeated = new Request(`${BASE}/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'grant_type=refresh_token&grant_type=refresh_token',
        });
        const response = await token({ request: repeated, context: oauthContext(), params: {} } as never);
        expect((await response.json()).error).toBe('invalid_request');
    });

    it('refreshes and returns the rotated pair', async () => {
        vi.mocked(refreshAccessToken).mockResolvedValue(slasTokens);
        const response = await token(
            actionArgs('token', { grant_type: 'refresh_token', client_id: 'app', refresh_token: 'r1' })
        );
        expect(response.status).toBe(200);
        expect((await response.json()).refresh_token).toBe('refresh-2');
        expect(vi.mocked(refreshAccessToken).mock.calls[0][1]).toBe('r1');
    });

    it('maps a refused refresh token to invalid_grant', async () => {
        vi.mocked(refreshAccessToken).mockRejectedValue(slasApiError(401));
        const response = await token(
            actionArgs('token', { grant_type: 'refresh_token', client_id: 'app', refresh_token: 'r1' })
        );
        expect(response.status).toBe(400);
        expect((await response.json()).error).toBe('invalid_grant');
    });

    it('is 404 when OAuth is off', async () => {
        expect((await token(actionArgs('token', grant, oauthContext(null)))).status).toBe(404);
    });
});

describe('POST /api/v1/oauth/token with a fallback code', () => {
    const request: OAuthAuthorizationRequest = {
        client: { clientId: 'app', name: 'Acme', redirectUris: [REDIRECT_URI], kind: 'app' },
        redirectUri: REDIRECT_URI,
        codeChallenge: CHALLENGE,
    };
    const grant = (code: string, override: Record<string, string> = {}) => ({
        grant_type: 'authorization_code',
        client_id: 'app',
        code,
        code_verifier: VERIFIER,
        redirect_uri: REDIRECT_URI,
        ...override,
    });
    const exchangeAuthorizationCode = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', 'slas-secret');
        resetUsedFallbackCodes();
        vi.mocked(refreshAccessToken).mockResolvedValue(slasTokens);
        vi.mocked(createApiClients).mockReturnValue({ auth: { exchangeAuthorizationCode } } as never);
    });
    afterEach(() => vi.unstubAllEnvs());

    it('rotates the sealed refresh token and answers the token response without calling the code endpoint', async () => {
        const code = await sealFallbackCode(oauthContext(), request, 'refresh-1');
        const response = await token(actionArgs('token', grant(code)));

        expect(response.status).toBe(200);
        expect((await response.json()).access_token).toBe('access');
        expect(vi.mocked(refreshAccessToken).mock.calls[0][1]).toBe('refresh-1');
        expect(exchangeAuthorizationCode).not.toHaveBeenCalled();
    });

    it('reports a failed basket merge when a token-only login requested guest continuity', async () => {
        const code = await sealFallbackCode(oauthContext(), { ...request, guest: true }, 'refresh-1');
        const response = await token(actionArgs('token', grant(code)));
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            access_token: 'access',
            basket_id: null,
            basket_merge_status: 'failed',
        });
    });

    it.each([
        ['another verifier', { code_verifier: 'x'.repeat(43) }],
        ['another client', { client_id: 'other' }],
        ['another redirect URI', { redirect_uri: 'com.acme.app://other' }],
    ])('refuses a code redeemed with %s', async (_name, override) => {
        const code = await sealFallbackCode(oauthContext(), request, 'refresh-1');
        const response = await token(actionArgs('token', grant(code, override)));
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(refreshAccessToken).not.toHaveBeenCalled();
    });

    it('refuses a malformed fallback code before forwarding a refresh token', async () => {
        const response = await token(actionArgs('token', grant('not.a.valid.sealed.code')));
        expect(response.status).toBe(400);
        expect((await response.json()).error).toBe('invalid_grant');
        expect(refreshAccessToken).not.toHaveBeenCalled();
    });

    it('refuses a fallback code at its exact expiry before forwarding the refresh token', async () => {
        const now = Math.floor(Date.now() / 1000) * 1000;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            const context = oauthContext({ fallbackCodeTtlSeconds: 60 });
            const code = await sealFallbackCode(context, request, 'refresh-1');
            clock.mockReturnValue(now + 60_000);
            const response = await token(actionArgs('token', grant(code), context));
            expect(response.status).toBe(400);
            expect((await response.json()).error).toBe('invalid_grant');
            expect(refreshAccessToken).not.toHaveBeenCalled();
        } finally {
            clock.mockRestore();
        }
    });

    it('refuses a replay on the same instance', async () => {
        const code = await sealFallbackCode(oauthContext(), request, 'refresh-1');
        expect((await token(actionArgs('token', grant(code)))).status).toBe(200);
        const replay = await token(actionArgs('token', grant(code)));
        expect(replay.status).toBe(400);
        expect((await replay.json()).error).toBe('invalid_grant');
        expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    });

    it('refuses a fallback code when the deployment has no SLAS secret', async () => {
        const code = await sealFallbackCode(oauthContext(), request, 'refresh-1');
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', '');
        const response = await token(actionArgs('token', grant(code)));
        expect((await response.json()).error).toBe('invalid_grant');
        expect(refreshAccessToken).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/oauth/revoke', () => {
    const logout = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        logout.mockResolvedValue(undefined);
        vi.mocked(createApiClients).mockReturnValue({ auth: { logout } } as never);
        vi.mocked(refreshAccessToken).mockResolvedValue(slasTokens);
    });

    it('rotates the refresh token and revokes the fresh pair', async () => {
        const response = await revoke(actionArgs('revoke', { client_id: 'app', token: 'r1' }));
        expect(response.status).toBe(200);
        expect(logout).toHaveBeenCalledWith({ accessToken: 'access', refreshToken: 'refresh-2' });
    });

    it('answers 200 for a token SLAS no longer knows (RFC 7009 §2.2)', async () => {
        vi.mocked(refreshAccessToken).mockRejectedValue(slasApiError(400));
        expect((await revoke(actionArgs('revoke', { client_id: 'app', token: 'gone' }))).status).toBe(200);
        expect(logout).not.toHaveBeenCalled();
    });

    it('does not pretend to revoke an access token', async () => {
        const response = await revoke(
            actionArgs('revoke', { client_id: 'app', token: 'a', token_type_hint: 'access_token' })
        );
        expect((await response.json()).error).toBe('unsupported_token_type');
    });

    it('surfaces an upstream fault', async () => {
        vi.mocked(refreshAccessToken).mockRejectedValue(slasApiError(500));
        expect((await revoke(actionArgs('revoke', { client_id: 'app', token: 'r1' }))).status).toBe(500);
    });
});

describe('discovery documents', () => {
    const args = (context = oauthContext()) =>
        ({ context, request: new Request('https://shop.example/'), params: {} }) as never;

    it('describes the authorization server: public clients, S256, iss', async () => {
        const response = authServerMetadata(args());
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(await response.json()).toMatchObject({
            issuer: 'https://shop.example',
            authorization_endpoint: `${BASE}/authorize`,
            token_endpoint: `${BASE}/token`,
            revocation_endpoint: `${BASE}/revoke`,
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            authorization_response_iss_parameter_supported: true,
            scopes_supported: ['offline_access'],
        });
    });

    it('publishes the same path-based issuer as the authorization callback and includes it in endpoint URLs', async () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/store');
        try {
            const metadata = await authServerMetadata(args()).json();
            const callback = await cont(loaderArgs('continue', authorizeParams()));
            const issuer = 'https://shop.example/store';

            expect(metadata).toMatchObject({
                issuer,
                authorization_endpoint: `${issuer}/api/v1/oauth/authorize`,
                token_endpoint: `${issuer}/api/v1/oauth/token`,
                revocation_endpoint: `${issuer}/api/v1/oauth/revoke`,
            });
            expect(new URL(callback.headers.get('Location') as string).searchParams.get('iss')).toBe(issuer);
        } finally {
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();
        }
    });

    it('advertises client ID metadata documents only when CIMD is on', async () => {
        expect(await authServerMetadata(args()).json()).not.toHaveProperty('client_id_metadata_document_supported');
        const on = oauthContext({ cimd: { enabled: true } });
        expect(await authServerMetadata(args(on)).json()).toMatchObject({
            client_id_metadata_document_supported: true,
        });
    });

    it('is 404 while OAuth is off', () => {
        expect(authServerMetadata(args(oauthContext(null))).status).toBe(404);
    });
});

describe('client ID metadata documents', () => {
    const CIMD_ID = 'https://claude.ai/oauth/client.json';
    const context = () => oauthContext({ cimd: { enabled: true } });

    it('refuses an unknown URL client when CIMD is off', async () => {
        const response = await authorize(
            loaderArgs('authorize', authorizeParams({ client_id: CIMD_ID }), oauthContext())
        );
        expect(response.status).toBe(400);
    });

    it('does not contact a host that is not on the allowlist', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        const response = await authorize(
            loaderArgs('authorize', authorizeParams({ client_id: 'https://evil.example/c.json' }), context())
        );
        vi.unstubAllGlobals();
        expect(response.status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
