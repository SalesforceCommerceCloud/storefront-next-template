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
    bearerHeaders,
    invokeRoute,
    routeArgs,
    slasApiError,
} from '@/extensions/graphql-transport-http/test-utils/headless-session';
import { authContext } from '@/middlewares/auth.utils';
import { verifyOtp } from '@/middlewares/auth.server';
import { action } from './api.v1.sessions.otp.verify';

vi.mock('@/middlewares/auth.server', () => ({ verifyOtp: vi.fn() }));

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));

describe('POST /api/v1/sessions/otp/verify', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(verifyOtp).mockResolvedValue(undefined as never);
    });

    it('verifies the code for the trimmed email and answers { verified: true }, no-store', async () => {
        const args = routeArgs({ email: ' a@b.c ', code: '12345678' }, 'POST', bearerHeaders());

        const response = await action(args);

        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.json()).resolves.toEqual({ verified: true });
        expect(verifyOtp).toHaveBeenCalledWith((args as unknown as { context: unknown }).context, {
            pwdActionToken: '12345678',
            email: 'a@b.c',
        });
    });

    it('keeps the code verbatim', async () => {
        await invokeRoute(action, { email: 'a@b.c', code: ' 1234 ' }, 'POST', bearerHeaders());

        expect(verifyOtp).toHaveBeenCalledWith(expect.anything(), { pwdActionToken: ' 1234 ', email: 'a@b.c' });
    });

    it('rejects non-POST methods with 405', async () => {
        const response = await invokeRoute(action, undefined, 'GET', bearerHeaders());

        expect(response.status).toBe(405);
        expect(verifyOtp).not.toHaveBeenCalled();
    });

    it.each([
        ['no body', undefined],
        ['an unparseable body', 'not json'],
        ['no email', { code: '1234' }],
        ['no code', { email: 'a@b.c' }],
        ['a blank email', { email: ' ', code: '1234' }],
        ['an empty code', { email: 'a@b.c', code: '' }],
        ['a non-string code', { email: 'a@b.c', code: 1234 }],
    ])('answers 400 REQUIRED_FIELD for %s', async (_name, body) => {
        const response = await invokeRoute(action, body, 'POST', bearerHeaders());

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'REQUIRED_FIELD' } });
        expect(verifyOtp).not.toHaveBeenCalled();
    });

    it('publishes the bearer token as the request session for the SLAS call', async () => {
        vi.mocked(verifyOtp).mockImplementation(async (ctx) => {
            await expect(ctx.get(authContext).ref).resolves.toMatchObject({
                userType: 'registered',
                customerId: 'registered-customer',
            });
        });

        const response = await invokeRoute(action, { email: 'a@b.c', code: '1234' }, 'POST', bearerHeaders());

        expect(response.status).toBe(200);
        expect(verifyOtp).toHaveBeenCalledOnce();
    });

    it.each([
        ['no Authorization header', {}],
        ['a bearer that is not a JWT', { Authorization: 'Bearer not-a-jwt' }],
    ])('answers 401 NOT_AUTHENTICATED for %s, without calling SLAS', async (_name, headers) => {
        const response = await invokeRoute(action, { email: 'a@b.c', code: '1234' }, 'POST', headers);

        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'NOT_AUTHENTICATED' } });
        expect(verifyOtp).not.toHaveBeenCalled();
    });

    it('maps a SLAS 401 for a wrong code to 401 and logs the status only', async () => {
        vi.mocked(verifyOtp).mockRejectedValue(slasApiError(401, 'Invalid OTP or token'));

        const response = await invokeRoute(action, { email: 'a@b.c', code: '1234' }, 'POST', bearerHeaders());

        expect(response.status).toBe(401);
        expect(logger.error).toHaveBeenCalledWith('[GraphQL] Headless sessions: OTP verify failed', { status: 401 });
        expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/SECRET|a@b\.c|1234/);
    });

    it('maps a SLAS 400 to 400 INVALID_INPUT', async () => {
        vi.mocked(verifyOtp).mockRejectedValue(slasApiError(400, 'invalid code'));

        const response = await invokeRoute(action, { email: 'a@b.c', code: '1234' }, 'POST', bearerHeaders());

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toEqual({
            error: { code: 'INVALID_INPUT', message: 'The request was rejected' },
        });
    });

    it('audits the outcome with a role as actor and no request values', async () => {
        await invokeRoute(action, { email: 'a@b.c', code: '12345678' }, 'POST', bearerHeaders());
        vi.mocked(verifyOtp).mockRejectedValue(slasApiError(401, 'Invalid OTP or token'));
        await invokeRoute(action, { email: 'a@b.c', code: '87654321' }, 'POST', bearerHeaders());

        expect(logger.warn).toHaveBeenNthCalledWith(
            1,
            '[GraphQL] Auth audit',
            expect.objectContaining({
                category: 'auth-audit',
                action: 'otp-verify',
                target: 'email-ownership',
                actor: 'registered-shopper',
                outcome: 'success',
            })
        );
        expect(logger.warn).toHaveBeenNthCalledWith(
            2,
            '[GraphQL] Auth audit',
            expect.objectContaining({ action: 'otp-verify', actor: 'anonymous', outcome: 'failure', status: 401 })
        );
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/12345678|87654321|a@b\.c/);
    });
});
