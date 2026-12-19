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
import { adoptGuestSession, sessionError } from '@/extensions/graphql-transport-http/lib/headless-session.server';
import { ErrorCode } from '@/lib/error-codes';
import { invokeRoute, routeArgs, slasApiError } from '@/extensions/graphql-transport-http/test-utils/headless-session';
import { authorizePasswordless } from '@/middlewares/auth.server';
import { action } from './api.v1.sessions.passwordless.authorize';

vi.mock('@/middlewares/auth.server', () => ({ authorizePasswordless: vi.fn() }));
vi.mock('@/extensions/graphql-transport-http/lib/headless-session.server', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/extensions/graphql-transport-http/lib/headless-session.server')>()),
    adoptGuestSession: vi.fn(),
}));

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));

describe('POST /api/v1/sessions/passwordless/authorize', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(adoptGuestSession).mockResolvedValue(false);
        vi.mocked(authorizePasswordless).mockResolvedValue(undefined as never);
    });

    it('sends the login code to the trimmed user ID and answers 202 with no body, no-store', async () => {
        const args = routeArgs({ userid: ' a@b.c ' });

        const response = await action(args);

        expect(response.status).toBe(202);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.text()).resolves.toBe('');
        expect(authorizePasswordless).toHaveBeenCalledWith((args as unknown as { context: unknown }).context, {
            userid: 'a@b.c',
        });
    });

    it('audits the outcome of the code request without request values', async () => {
        await invokeRoute(action, { userid: 'a@b.c' });
        vi.mocked(authorizePasswordless).mockRejectedValueOnce(slasApiError(404));
        await invokeRoute(action, { userid: 'a@b.c' });

        expect(logger.warn).toHaveBeenNthCalledWith(
            1,
            '[GraphQL] Auth audit',
            expect.objectContaining({
                action: 'passwordless-authorize',
                actor: 'anonymous',
                outcome: 'success',
            })
        );
        expect(logger.warn).toHaveBeenNthCalledWith(
            2,
            '[GraphQL] Auth audit',
            expect.objectContaining({
                action: 'passwordless-authorize',
                outcome: 'failure',
                status: 404,
            })
        );
        expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('a@b.c');
    });

    it('rejects non-POST methods with 405', async () => {
        const response = await invokeRoute(action, undefined, 'GET');

        expect(response.status).toBe(405);
        expect(authorizePasswordless).not.toHaveBeenCalled();
    });

    it.each([
        ['no body', undefined],
        ['an unparseable body', 'not json'],
        ['no user ID', {}],
        ['a blank user ID', { userid: '  ' }],
        ['a non-string user ID', { userid: 5 }],
    ])('answers 400 REQUIRED_FIELD for %s, before adopting any guest session', async (_name, body) => {
        const response = await invokeRoute(action, body);

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'REQUIRED_FIELD' } });
        expect(adoptGuestSession).not.toHaveBeenCalled();
        expect(authorizePasswordless).not.toHaveBeenCalled();
    });

    it('adopts the guest session from the body before it asks SLAS for the code', async () => {
        const body = { userid: 'a@b.c', guestAccessToken: 'guest-token' };
        const args = routeArgs(body);

        await action(args);

        expect(adoptGuestSession).toHaveBeenCalledWith((args as unknown as { context: unknown }).context, body);
        expect(vi.mocked(adoptGuestSession).mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(authorizePasswordless).mock.invocationCallOrder[0]
        );
    });

    it('answers with the adoption error and sends no code', async () => {
        vi.mocked(adoptGuestSession).mockResolvedValue(sessionError(ErrorCode.NOT_AUTHENTICATED, 'rejected'));

        const response = await invokeRoute(action, { userid: 'a@b.c', guestAccessToken: 'guest-token' });

        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toMatchObject({ error: { message: 'rejected' } });
        expect(authorizePasswordless).not.toHaveBeenCalled();
    });

    it('maps an upstream failure to its status and logs the status only', async () => {
        vi.mocked(authorizePasswordless).mockRejectedValue(slasApiError(404, 'User not found'));

        const response = await invokeRoute(action, { userid: 'a@b.c' });

        expect(response.status).toBe(404);
        expect(logger.error).toHaveBeenCalledWith('[GraphQL] Headless sessions: passwordless authorize failed', {
            status: 404,
        });
        expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/SECRET|a@b\.c/);
    });
});
