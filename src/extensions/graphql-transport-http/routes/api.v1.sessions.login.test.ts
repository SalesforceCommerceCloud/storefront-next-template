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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    adoptGuestSession,
    sessionJson,
    sessionJsonWithBasket,
    sessionError,
} from '@/extensions/graphql-transport-http/lib/headless-session.server';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
import { ErrorCode } from '@/lib/error-codes';
import {
    invokeRoute,
    routeArgs,
    slasApiError,
    slasTokens,
} from '@/extensions/graphql-transport-http/test-utils/headless-session';
import { loginRegisteredUser } from '@/middlewares/auth.server';
import { action } from './api.v1.sessions.login';

vi.mock('@/middlewares/auth.server', () => ({ loginRegisteredUser: vi.fn() }));
vi.mock('@/extensions/graphql-transport-http/lib/headless-session.server', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/extensions/graphql-transport-http/lib/headless-session.server')>()),
    adoptGuestSession: vi.fn(),
    sessionJsonWithBasket: vi.fn(),
}));

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));

const credentials = { email: 'a@b.c', password: 'pw' };

describe('POST /api/v1/sessions/login', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(adoptGuestSession).mockResolvedValue(false);
        vi.mocked(loginRegisteredUser).mockResolvedValue(slasTokens);
        vi.mocked(sessionJsonWithBasket).mockResolvedValue(sessionJson({ signedIn: true }));
    });

    it('rejects non-POST methods with 405 and no-store', async () => {
        const response = await invokeRoute(action, undefined, 'GET');

        expect(response.status).toBe(405);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'METHOD_NOT_ALLOWED' } });
        expect(loginRegisteredUser).not.toHaveBeenCalled();
    });

    it.each([
        ['an unparseable body', 'not json'],
        ['no email', { password: 'pw' }],
        ['no password', { email: 'a@b.c' }],
        ['a blank email', { email: '  ', password: 'pw' }],
        ['a non-string email', { email: 5, password: 'pw' }],
        ['a non-string password', { email: 'a@b.c', password: 5 }],
    ])('answers 400 REQUIRED_FIELD for %s, before any sign-in work', async (_name, body) => {
        const response = await invokeRoute(action, body);

        expect(response.status).toBe(400);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'REQUIRED_FIELD' } });
        expect(adoptGuestSession).not.toHaveBeenCalled();
        expect(loginRegisteredUser).not.toHaveBeenCalled();
    });

    it('trims the email and keeps the password verbatim', async () => {
        await invokeRoute(action, { email: ' a@b.c ', password: ' pw ' });

        expect(loginRegisteredUser).toHaveBeenCalledWith(expect.anything(), 'a@b.c', ' pw ');
    });

    it('adopts the guest session from the body before it signs in', async () => {
        const args = routeArgs({ ...credentials, guestAccessToken: 'guest-token' });

        await action(args);

        const { context } = args as unknown as { context: unknown };
        expect(adoptGuestSession).toHaveBeenCalledWith(context, { ...credentials, guestAccessToken: 'guest-token' });
        expect(vi.mocked(adoptGuestSession).mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(loginRegisteredUser).mock.invocationCallOrder[0]
        );
    });

    it('answers with the adoption error and does not sign in', async () => {
        vi.mocked(adoptGuestSession).mockResolvedValue(sessionError(ErrorCode.INVALID_INPUT, 'bad guest token'));

        const response = await invokeRoute(action, credentials);

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ error: { message: 'bad guest token' } });
        expect(loginRegisteredUser).not.toHaveBeenCalled();
        expect(sessionJsonWithBasket).not.toHaveBeenCalled();
    });

    it.each([
        true,
        false,
    ])('answers with the sign-in result, merging the basket only when a guest was adopted (%s)', async (adopted) => {
        vi.mocked(adoptGuestSession).mockResolvedValue(adopted);
        const args = routeArgs(credentials);

        const response = await action(args);

        expect(sessionJsonWithBasket).toHaveBeenCalledWith(
            (args as unknown as { context: unknown }).context,
            slasTokens,
            adopted
        );
        await expect(response.json()).resolves.toEqual({ signedIn: true });
    });

    it('audits the sign-in outcome without request values', async () => {
        await invokeRoute(action, credentials);
        vi.mocked(loginRegisteredUser).mockRejectedValueOnce(slasApiError(401));
        await invokeRoute(action, credentials);

        expect(logger.warn).toHaveBeenNthCalledWith(
            1,
            '[GraphQL] Auth audit',
            expect.objectContaining({
                action: 'login',
                actor: 'registered-shopper',
                outcome: 'success',
            })
        );
        expect(logger.warn).toHaveBeenNthCalledWith(
            2,
            '[GraphQL] Auth audit',
            expect.objectContaining({
                action: 'login',
                actor: 'anonymous',
                outcome: 'failure',
                status: 401,
            })
        );
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/a@b\.c|pw/);
    });

    describe('failures', () => {
        it('maps a SLAS 401 to 401 NOT_AUTHENTICATED without logging the URL or the inputs', async () => {
            vi.mocked(loginRegisteredUser).mockRejectedValue(slasApiError(401));

            const response = await invokeRoute(action, credentials);

            expect(response.status).toBe(401);
            expect(response.headers.get('Cache-Control')).toBe('no-store');
            await expect(response.json()).resolves.toMatchObject({ error: { code: 'NOT_AUTHENTICATED' } });
            expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/SECRET|refresh_token|a@b\.c|pw/);
        });

        it('maps a SLAS 400 to 400 INVALID_INPUT', async () => {
            vi.mocked(loginRegisteredUser).mockRejectedValue(slasApiError(400, 'bad request'));

            const response = await invokeRoute(action, credentials);

            expect(response.status).toBe(400);
            await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_INPUT' } });
        });

        it('answers a CommerceContextError with its own status and no tokens', async () => {
            vi.mocked(sessionJsonWithBasket).mockRejectedValue(
                new CommerceContextError('BASKET_QUALIFICATION_UNAVAILABLE', 503)
            );

            const response = await invokeRoute(action, credentials);

            expect(response.status).toBe(503);
            const body = await response.json();
            expect(body).toMatchObject({ error: { code: 'BASKET_QUALIFICATION_UNAVAILABLE' } });
            expect(JSON.stringify(body)).not.toContain('access');
        });

        it('answers 500 and logs a failed merge by name only, so the client signs in again', async () => {
            vi.mocked(sessionJsonWithBasket).mockRejectedValue(new TypeError('fetch failed'));

            const response = await invokeRoute(action, credentials);

            expect(response.status).toBe(500);
            expect(logger.error).toHaveBeenCalledWith('[GraphQL] Headless sessions: login failed', {
                name: 'TypeError',
            });
        });

        it('does not treat an adoption failure as a SLAS failure', async () => {
            vi.mocked(adoptGuestSession).mockRejectedValue(new TypeError('fetch failed'));

            const response = await invokeRoute(action, credentials);

            expect(response.status).toBe(500);
            expect(loginRegisteredUser).not.toHaveBeenCalled();
        });
    });
});
