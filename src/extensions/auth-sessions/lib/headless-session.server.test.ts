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
import { RouterContextProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthTokenInvalidError } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { mergeBasket } from '@/lib/api/basket.server';
import { ErrorCode } from '@/lib/error-codes';
import { slasApiError, slasTokens, wireTokens } from '@/extensions/auth-sessions/test-utils/headless-session';
import { authContext, scapiAuthenticationContext } from '@/middlewares/auth.utils';
import {
    adoptGuestSession,
    adoptRequestBearer,
    auditAuthOutcome,
    sessionAction,
    sessionGuardContext,
    sessionEmpty,
    sessionError,
    sessionErrorResponse,
    sessionJson,
    sessionJsonWithBasket,
    stringField,
    toSessionTokenResponse,
} from './headless-session.server';

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));
const denied = (reason: string) => [
    'Auth audit',
    {
        category: 'auth-audit',
        actor: 'anonymous',
        action: 'headless-session-request',
        target: '/api/v1/sessions',
        timestamp: expect.any(String),
        outcome: 'denied',
        reason,
    },
];
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@/lib/api/basket.server', () => ({ mergeBasket: vi.fn() }));

function actionArgs(init: RequestInit & { method: string }) {
    const context = new RouterContextProvider();
    context.set(sessionGuardContext, true);
    return {
        request: new Request('https://example.com/api/v1/sessions/x', init),
        context,
        params: {},
    } as never;
}

const post = (body?: string) => actionArgs({ method: 'POST', body, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
    vi.clearAllMocks();
});

describe('toSessionTokenResponse', () => {
    it('maps the snake_case SLAS fields onto the camelCase wire shape', () => {
        expect(
            toSessionTokenResponse({
                access_token: 'a',
                refresh_token: 'r',
                id_token: 'i',
                expires_in: 1800,
                refresh_token_expires_in: 7776000,
                usid: 'u',
                customer_id: 'c',
                token_type: 'Bearer',
                enc_user_id: 'enc',
            } as never)
        ).toEqual({
            accessToken: 'a',
            refreshToken: 'r',
            idToken: 'i',
            expiresIn: 1800,
            refreshTokenExpiresIn: 7776000,
            usid: 'u',
            customerId: 'c',
        });
    });
});

describe('response helpers', () => {
    it('sessionJson returns the body as JSON with no-store', async () => {
        const response = sessionJson({ verified: true });

        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.json()).resolves.toEqual({ verified: true });
    });

    it.each([202, 204] as const)('sessionEmpty(%i) has no body and no-store', async (status) => {
        const response = sessionEmpty(status);

        expect(response.status).toBe(status);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.text()).resolves.toBe('');
    });

    it('sessionError derives the status from the code', async () => {
        const response = sessionError(ErrorCode.REQUIRED_FIELD, 'email is required');

        expect(response.status).toBe(400);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.json()).resolves.toEqual({
            error: { code: ErrorCode.REQUIRED_FIELD, message: 'email is required' },
        });
    });

    it('sessionError honors an explicit status', () => {
        const response = sessionError(ErrorCode.OPERATION_FAILED, 'Token refresh failed', 502);

        expect(response.status).toBe(502);
    });

    it('sessionErrorResponse maps an upstream 401 to 401 with no-store', async () => {
        const response = sessionErrorResponse(slasApiError(401));

        expect(response.status).toBe(401);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.json()).resolves.toMatchObject({ error: { code: ErrorCode.NOT_AUTHENTICATED } });
    });

    it('sessionErrorResponse maps a SLAS 400 to 400 INVALID_INPUT with a fixed message, not the upstream text', async () => {
        const response = sessionErrorResponse(slasApiError(400, 'Invalid code SECRET-DETAIL'));

        expect(response.status).toBe(400);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        const text = await response.text();
        expect(JSON.parse(text)).toEqual({ error: { code: 'INVALID_INPUT', message: 'The request was rejected' } });
        expect(text).not.toContain('SECRET-DETAIL');
    });

    it('sessionErrorResponse maps an unknown error to 500', () => {
        const response = sessionErrorResponse(new Error('boom'));

        expect(response.status).toBe(500);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
    });
});

describe('stringField', () => {
    it('returns the string value as is by default', () => {
        expect(stringField({ password: '  pw  ' }, 'password')).toBe('  pw  ');
    });

    it('trims when asked to', () => {
        expect(stringField({ email: '  a@b.c ' }, 'email', true)).toBe('a@b.c');
    });

    it.each([
        ['missing', {}],
        ['a number', { key: 1 }],
        ['null', { key: null }],
        ['an object', { key: {} }],
    ])('returns an empty string when the value is %s', (_name, body) => {
        expect(stringField(body, 'key')).toBe('');
    });
});

describe('sessionAction', () => {
    it('passes the parsed JSON body and the context to handle', async () => {
        const handle = vi.fn().mockResolvedValue(sessionJson({ ok: true }));
        const args = post(JSON.stringify({ a: 1 }));

        const response = await sessionAction({ name: 'x', handle })(args);

        expect(response.status).toBe(200);
        expect(handle).toHaveBeenCalledWith(
            { a: 1 },
            (args as { context: unknown }).context,
            (args as { request: unknown }).request
        );
    });

    it.each([
        ['an unparseable body', 'not json'],
        ['a JSON array-less scalar', '42'],
        ['null', 'null'],
        ['no body', undefined],
    ])('hands handle an empty object for %s', async (_name, raw) => {
        const handle = vi.fn().mockResolvedValue(sessionEmpty(204));

        await sessionAction({ name: 'x', handle })(post(raw));

        expect(handle).toHaveBeenCalledWith({}, expect.anything(), expect.any(Request));
    });

    it.each(['GET', 'PUT', 'DELETE'])('answers %s with 405 and no-store without calling handle', async (method) => {
        const handle = vi.fn();

        const response = await sessionAction({ name: 'x', handle })(actionArgs({ method }));

        expect(response.status).toBe(405);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(handle).not.toHaveBeenCalled();
    });

    it('lets mapError replace the generic response without logging', async () => {
        const handle = vi.fn().mockRejectedValue(slasApiError(400));
        const mapError = vi.fn().mockReturnValue(sessionError(ErrorCode.NOT_AUTHENTICATED, 'gone'));

        const response = await sessionAction({ name: 'x', handle, mapError })(post('{}'));

        expect(response.status).toBe(401);
        expect(mapError).toHaveBeenCalledOnce();
        expect(logger.error).not.toHaveBeenCalled();
    });

    it('falls back to the generic mapping and logs the status only when mapError declines', async () => {
        const handle = vi.fn().mockRejectedValue(slasApiError(401));

        const response = await sessionAction({ name: 'login', handle, mapError: () => undefined })(post('{}'));

        expect(response.status).toBe(401);
        expect(logger.error).toHaveBeenCalledWith('Headless sessions: login failed', { status: 401 });
        expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/SECRET|refresh_token/);
    });

    it('logs at the configured level', async () => {
        const handle = vi.fn().mockRejectedValue(slasApiError(429));

        await sessionAction({ name: 'logout', handle, logLevel: 'warn' })(post('{}'));

        expect(logger.warn).toHaveBeenCalledWith('Headless sessions: logout failed', { status: 429 });
        expect(logger.error).not.toHaveBeenCalled();
    });

    it.each([
        ['an Error', new TypeError('fetch failed'), 'TypeError'],
        ['a non-Error', 'boom', 'string'],
    ])('logs %s by name only', async (_label, thrown, name) => {
        const handle = vi.fn().mockRejectedValue(thrown);

        const response = await sessionAction({ name: 'x', handle })(post('{}'));

        expect(response.status).toBe(500);
        expect(logger.error).toHaveBeenCalledWith('Headless sessions: x failed', { name });
    });
});

describe('adoptGuestSession', () => {
    const getCustomerBaskets = vi.fn();
    const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
    const token = ({
        isb = 'uido:slas::upn:Guest::uidn:Guest User::gcid:guest-customer::chid:site',
        exp = 1800,
    } = {}) =>
        jwt({ exp: Math.floor(Date.now() / 1000) + exp, sub: 'cc-slas::zzrf_001::scid:client::usid:guest-usid', isb });

    beforeEach(() => {
        getCustomerBaskets.mockResolvedValue({ data: { baskets: [] } });
        vi.mocked(createApiClients).mockReturnValue({ shopperCustomers: { getCustomerBaskets } } as never);
    });

    it.each([
        ['absent', {}],
        ['undefined', { guestAccessToken: undefined }],
        ['null', { guestAccessToken: null }],
        ['empty', { guestAccessToken: '' }],
    ])('adopts nothing when guestAccessToken is %s, and sends no request', async (_label, body) => {
        const context = new RouterContextProvider();

        await expect(adoptGuestSession(context, body)).resolves.toBe(false);

        expect(createApiClients).not.toHaveBeenCalled();
        expect(() => context.get(authContext)).toThrow();
    });

    it.each([
        ['a number', 42],
        ['an object', {}],
        ['a string that is not a JWT', 'not-a-jwt'],
        ['a registered token', token({ isb: 'uido:ecom::upn:a@b.c::uidn:A B::gcid:g::rcid:registered::chid:site' })],
    ])('answers 400 INVALID_INPUT for %s, without a SCAPI call', async (_label, guestAccessToken) => {
        const result = await adoptGuestSession(new RouterContextProvider(), { guestAccessToken });

        expect(result).toBeInstanceOf(Response);
        const response = result as Response;
        expect(response.status).toBe(400);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_INPUT' } });
        expect(createApiClients).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(...denied('invalid-token'));
    });

    it('answers 401 NOT_AUTHENTICATED for an expired token, without a SCAPI call', async () => {
        const result = await adoptGuestSession(new RouterContextProvider(), {
            guestAccessToken: token({ exp: -10 }),
        });

        const response = result as Response;
        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toMatchObject({
            error: { code: 'NOT_AUTHENTICATED', message: expect.stringContaining('expired') },
        });
        expect(createApiClients).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
    });

    it('publishes the guest session as the request auth and checks it with SCAPI', async () => {
        const context = new RouterContextProvider();
        const guestAccessToken = token();

        await expect(adoptGuestSession(context, { guestAccessToken })).resolves.toBe(true);

        await expect(context.get(authContext).ref).resolves.toMatchObject({
            accessToken: guestAccessToken,
            usid: 'guest-usid',
            userType: 'guest',
            customerId: 'guest-customer',
        });
        expect(createApiClients).toHaveBeenCalledWith(context);
        expect(getCustomerBaskets).toHaveBeenCalledWith({ params: { path: { customerId: 'guest-customer' } } });
    });

    it.each([
        ['an AuthTokenInvalidError (SCAPI 401)', () => new AuthTokenInvalidError('rejected')],
        ['a 403', () => slasApiError(403)],
    ])('answers 401 NOT_AUTHENTICATED when SCAPI rejects the token with %s', async (_label, rejection) => {
        getCustomerBaskets.mockRejectedValue(rejection());

        const result = await adoptGuestSession(new RouterContextProvider(), { guestAccessToken: token() });

        const response = result as Response;
        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toMatchObject({
            error: { code: 'NOT_AUTHENTICATED', message: 'guestAccessToken was rejected' },
        });
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(...denied('guest-token-rejected'));
        expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('guest-customer');
    });

    it.each([
        ['another ApiError', () => slasApiError(500)],
        ['a network failure', () => new TypeError('fetch failed')],
    ])('rethrows %s, since the token was not judged', async (_label, failure) => {
        const error = failure();
        getCustomerBaskets.mockRejectedValue(error);

        await expect(adoptGuestSession(new RouterContextProvider(), { guestAccessToken: token() })).rejects.toBe(error);
        expect(logger.warn).not.toHaveBeenCalled();
    });
});

describe('adoptRequestBearer', () => {
    const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
    const token = (exp = 1800) =>
        jwt({
            exp: Math.floor(Date.now() / 1000) + exp,
            sub: 'cc-slas::zzrf_001::scid:client::usid:shopper-usid',
            isb: 'uido:ecom::upn:a@b.c::uidn:A B::gcid:g::rcid:registered-customer::chid:site',
        });
    const requestWith = (authorization?: string) =>
        new Request('https://example.com/api/v1/sessions/otp/verify', {
            method: 'POST',
            headers: authorization ? { Authorization: authorization } : {},
        });

    it.each([
        ['no Authorization header', undefined],
        ['another scheme', 'Basic abc'],
        ['an empty bearer', 'Bearer '],
    ])('answers 401 NOT_AUTHENTICATED for %s', async (_label, authorization) => {
        const context = new RouterContextProvider();

        const response = adoptRequestBearer(context, requestWith(authorization));

        expect(response?.status).toBe(401);
        expect(response?.headers.get('Cache-Control')).toBe('no-store');
        await expect(response?.json()).resolves.toEqual({
            error: { code: 'NOT_AUTHENTICATED', message: 'Authorization: Bearer <access token> is required' },
        });
        expect(() => context.get(authContext)).toThrow();
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(...denied('no-credentials'));
    });

    it('answers 401 for a token that is not a JWT', async () => {
        const response = adoptRequestBearer(new RouterContextProvider(), requestWith('Bearer not-a-jwt'));

        expect(response?.status).toBe(401);
        await expect(response?.json()).resolves.toMatchObject({
            error: { code: 'NOT_AUTHENTICATED', message: 'The access token is not valid' },
        });
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(...denied('invalid-token'));
    });

    it('answers 401 and asks for a refresh when the token has expired', async () => {
        const response = adoptRequestBearer(new RouterContextProvider(), requestWith(`Bearer ${token(-10)}`));

        expect(response?.status).toBe(401);
        await expect(response?.json()).resolves.toMatchObject({
            error: { code: 'NOT_AUTHENTICATED', message: 'The access token has expired; refresh it and retry' },
        });
        expect(logger.warn).not.toHaveBeenCalled();
    });

    it('publishes the bearer token as the request auth and returns nothing', async () => {
        const context = new RouterContextProvider();
        const accessToken = token();

        expect(adoptRequestBearer(context, requestWith(`Bearer ${accessToken}`))).toBeUndefined();
        expect(logger.warn).not.toHaveBeenCalled();

        await expect(context.get(authContext).ref).resolves.toMatchObject({
            accessToken,
            usid: 'shopper-usid',
            userType: 'registered',
            customerId: 'registered-customer',
        });
    });
});

describe('auditAuthOutcome', () => {
    const entry = (action: string, fields: Record<string, unknown>) => [
        'Auth audit',
        {
            category: 'auth-audit',
            action,
            target: 'authenticated-session',
            timestamp: expect.any(String),
            ...fields,
        },
    ];

    it('returns the sign-in result and audits the success with a role as actor', async () => {
        const result = await auditAuthOutcome(new RouterContextProvider(), 'login', () => Promise.resolve(slasTokens));

        expect(result).toBe(slasTokens);
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            ...entry('login', { actor: 'registered-shopper', outcome: 'success' })
        );
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/access_token|refresh_token|SECRET/);
    });

    it('audits a passwordless authorize as an anonymous request for a login code', async () => {
        await auditAuthOutcome(new RouterContextProvider(), 'passwordless-authorize', () => Promise.resolve(undefined));

        expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Auth audit', {
            category: 'auth-audit',
            action: 'passwordless-authorize',
            target: 'passwordless-login-code',
            actor: 'anonymous',
            timestamp: expect.any(String),
            outcome: 'success',
        });
    });

    it('audits a failure with the upstream status and rethrows the error', async () => {
        const error = slasApiError(401);

        await expect(
            auditAuthOutcome(new RouterContextProvider(), 'passwordless-token', () => Promise.reject(error))
        ).rejects.toBe(error);

        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            ...entry('passwordless-token', { actor: 'anonymous', outcome: 'failure', status: 401 })
        );
    });

    it('audits an OTP verification as proof of email ownership', async () => {
        await auditAuthOutcome(new RouterContextProvider(), 'otp-verify', () => Promise.resolve(undefined));
        await expect(
            auditAuthOutcome(new RouterContextProvider(), 'otp-verify', () => Promise.reject(slasApiError(401)))
        ).rejects.toBeDefined();

        expect(logger.warn).toHaveBeenNthCalledWith(
            1,
            ...entry('otp-verify', { target: 'email-ownership', actor: 'registered-shopper', outcome: 'success' })
        );
        expect(logger.warn).toHaveBeenNthCalledWith(
            2,
            ...entry('otp-verify', { target: 'email-ownership', actor: 'anonymous', outcome: 'failure', status: 401 })
        );
    });

    it('audits a failure without a status when the error is not an upstream error', async () => {
        const error = new TypeError('fetch failed');

        await expect(auditAuthOutcome(new RouterContextProvider(), 'login', () => Promise.reject(error))).rejects.toBe(
            error
        );

        const [, fields] = logger.warn.mock.calls[0];
        expect(fields).toMatchObject({ outcome: 'failure' });
        expect(fields).not.toHaveProperty('status');
    });
});

describe('sessionJsonWithBasket', () => {
    const context = new RouterContextProvider();

    it('answers with the session alone, and does not touch the basket, without mergeGuestBasket', async () => {
        const response = await sessionJsonWithBasket(context, slasTokens, false);

        expect(response.headers.get('Cache-Control')).toBe('no-store');
        const body = await response.json();
        expect(body).toEqual(wireTokens);
        expect(body).not.toHaveProperty('basketId');
        expect(mergeBasket).not.toHaveBeenCalled();
    });

    it('merges with the new access token as the request credential source and adds the merged basket ID', async () => {
        let sourceDuringMerge: unknown;
        vi.mocked(mergeBasket).mockImplementation((ctx) => {
            sourceDuringMerge = ctx.get(scapiAuthenticationContext);
            return Promise.resolve({ basketId: 'basket-1' } as never);
        });

        const response = await sessionJsonWithBasket(context, slasTokens, true);

        expect(mergeBasket).toHaveBeenCalledWith(context);
        expect(sourceDuringMerge).toEqual({ type: 'bearer', token: 'access' });
        await expect(response.json()).resolves.toEqual({ ...wireTokens, basketId: 'basket-1' });
    });

    it('adds basketId null when neither shopper had a basket', async () => {
        vi.mocked(mergeBasket).mockResolvedValue(undefined as never);

        const response = await sessionJsonWithBasket(context, slasTokens, true);

        await expect(response.json()).resolves.toEqual({ ...wireTokens, basketId: null });
    });

    it('fails without returning the tokens when the merge fails', async () => {
        vi.mocked(mergeBasket).mockRejectedValue(new TypeError('fetch failed'));

        await expect(sessionJsonWithBasket(context, slasTokens, true)).rejects.toThrow('fetch failed');
    });
});
