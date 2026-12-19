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
import { sessionJson, sessionJsonWithBasket } from '@/extensions/graphql-transport-http/lib/headless-session.server';
import {
    invokeRoute,
    routeArgs,
    slasApiError,
    slasTokens,
} from '@/extensions/graphql-transport-http/test-utils/headless-session';
import { getPasswordLessAccessToken } from '@/middlewares/auth.server';
import { action } from './api.v1.sessions.passwordless.token';

vi.mock('@/middlewares/auth.server', () => ({ getPasswordLessAccessToken: vi.fn() }));
vi.mock('@/extensions/graphql-transport-http/lib/headless-session.server', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/extensions/graphql-transport-http/lib/headless-session.server')>()),
    sessionJsonWithBasket: vi.fn(),
}));

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));

const exchange = { code: '123456', userid: 'a@b.c' };

describe('POST /api/v1/sessions/passwordless/token', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getPasswordLessAccessToken).mockResolvedValue(slasTokens);
        vi.mocked(sessionJsonWithBasket).mockResolvedValue(sessionJson({ signedIn: true }));
    });

    it('exchanges the code for the trimmed user ID and answers with the session', async () => {
        const args = routeArgs({ code: '123456', userid: ' a@b.c ' });
        const { context } = args as unknown as { context: unknown };

        const response = await action(args);

        expect(getPasswordLessAccessToken).toHaveBeenCalledWith(context, '123456', 'a@b.c');
        expect(sessionJsonWithBasket).toHaveBeenCalledWith(context, slasTokens, false);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.json()).resolves.toEqual({ signedIn: true });
    });

    it('audits the exchange outcome without the code or the user ID', async () => {
        await invokeRoute(action, { code: '123456', userid: 'a@b.c' });
        vi.mocked(getPasswordLessAccessToken).mockRejectedValueOnce(slasApiError(401));
        await invokeRoute(action, { code: '123456', userid: 'a@b.c' });

        expect(logger.warn).toHaveBeenNthCalledWith(
            1,
            '[GraphQL] Auth audit',
            expect.objectContaining({
                action: 'passwordless-token',
                actor: 'registered-shopper',
                outcome: 'success',
            })
        );
        expect(logger.warn).toHaveBeenNthCalledWith(
            2,
            '[GraphQL] Auth audit',
            expect.objectContaining({
                action: 'passwordless-token',
                outcome: 'failure',
                status: 401,
            })
        );
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/123456|a@b\.c/);
    });

    it('keeps the code verbatim', async () => {
        await invokeRoute(action, { code: ' 12 34 ', userid: 'a@b.c' });

        expect(getPasswordLessAccessToken).toHaveBeenCalledWith(expect.anything(), ' 12 34 ', 'a@b.c');
    });

    it('merges the guest basket only for mergeGuestBasket: true', async () => {
        await invokeRoute(action, { ...exchange, mergeGuestBasket: true });

        expect(sessionJsonWithBasket).toHaveBeenCalledWith(expect.anything(), slasTokens, true);
    });

    it.each([
        ['"true"', 'true'],
        ['1', 1],
        ['null', null],
        ['false', false],
    ])('does not merge for mergeGuestBasket: %s', async (_label, mergeGuestBasket) => {
        await invokeRoute(action, { ...exchange, mergeGuestBasket });

        expect(sessionJsonWithBasket).toHaveBeenCalledWith(expect.anything(), slasTokens, false);
    });

    it('rejects non-POST methods with 405', async () => {
        const response = await invokeRoute(action, undefined, 'GET');

        expect(response.status).toBe(405);
        expect(getPasswordLessAccessToken).not.toHaveBeenCalled();
    });

    it.each([
        ['no body', undefined],
        ['an unparseable body', 'not json'],
        ['no code', { userid: 'a@b.c' }],
        ['an empty code', { code: '', userid: 'a@b.c' }],
        ['a non-string code', { code: 123456, userid: 'a@b.c' }],
        ['no user ID', { code: '123456' }],
        ['a blank user ID', { code: '123456', userid: '  ' }],
    ])('answers 400 REQUIRED_FIELD for %s, without calling SLAS', async (_name, body) => {
        const response = await invokeRoute(action, body);

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'REQUIRED_FIELD' } });
        expect(getPasswordLessAccessToken).not.toHaveBeenCalled();
    });

    it('maps a rejected code to its status and logs the status only', async () => {
        vi.mocked(getPasswordLessAccessToken).mockRejectedValue(slasApiError(401, 'invalid token'));

        const response = await invokeRoute(action, exchange);

        expect(response.status).toBe(401);
        expect(sessionJsonWithBasket).not.toHaveBeenCalled();
        expect(logger.error).toHaveBeenCalledWith('[GraphQL] Headless sessions: passwordless token exchange failed', {
            status: 401,
        });
        expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/SECRET|a@b\.c|123456/);
    });

    it('maps a SLAS 400 to 400 INVALID_INPUT', async () => {
        vi.mocked(getPasswordLessAccessToken).mockRejectedValue(slasApiError(400, 'invalid code'));

        const response = await invokeRoute(action, exchange);

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_INPUT' } });
        expect(sessionJsonWithBasket).not.toHaveBeenCalled();
    });

    it('answers 500 and logs a failed merge by name only, without tokens', async () => {
        vi.mocked(sessionJsonWithBasket).mockRejectedValue(new TypeError('fetch failed'));

        const response = await invokeRoute(action, { ...exchange, mergeGuestBasket: true });

        expect(response.status).toBe(500);
        expect(logger.error).toHaveBeenCalledWith('[GraphQL] Headless sessions: passwordless token exchange failed', {
            name: 'TypeError',
        });
        expect(JSON.stringify(await response.json())).not.toContain('access');
    });
});
