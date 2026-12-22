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
import {
    bearerHeaders,
    invokeRoute,
    routeArgs,
    slasApiError,
} from '@/extensions/graphql-transport-http/test-utils/headless-session';
import { authContext } from '@/middlewares/auth.utils';
import { requestOtp } from '@/middlewares/auth.server';
import { action } from './api.v1.sessions.otp.request';

vi.mock('@/middlewares/auth.server', () => ({ requestOtp: vi.fn() }));

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));

describe('POST /api/v1/sessions/otp/request', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(requestOtp).mockResolvedValue(undefined as never);
    });

    it('sends the code to the trimmed email and answers 202 with no body, no-store', async () => {
        const args = routeArgs({ email: ' a@b.c ' }, 'POST', bearerHeaders());

        const response = await action(args);

        expect(response.status).toBe(202);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.text()).resolves.toBe('');
        expect(requestOtp).toHaveBeenCalledWith((args as unknown as { context: unknown }).context, { email: 'a@b.c' });
    });

    it('rejects non-POST methods with 405', async () => {
        const response = await invokeRoute(action, undefined, 'GET', bearerHeaders());

        expect(response.status).toBe(405);
        expect(requestOtp).not.toHaveBeenCalled();
    });

    it.each([
        ['no body', undefined],
        ['an unparseable body', 'not json'],
        ['no email', {}],
        ['a blank email', { email: '   ' }],
        ['a non-string email', { email: 5 }],
    ])('answers 400 REQUIRED_FIELD for %s', async (_name, body) => {
        const response = await invokeRoute(action, body, 'POST', bearerHeaders());

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'REQUIRED_FIELD' } });
        expect(requestOtp).not.toHaveBeenCalled();
    });

    it('publishes the bearer token as the request session for the SLAS call', async () => {
        const args = routeArgs({ email: 'a@b.c' }, 'POST', bearerHeaders());
        const context = (args as unknown as { context: RouterContextProvider }).context;
        vi.mocked(requestOtp).mockImplementation(async (ctx) => {
            await expect(ctx.get(authContext).ref).resolves.toMatchObject({
                userType: 'registered',
                customerId: 'registered-customer',
            });
        });

        const response = await action(args);

        expect(response.status).toBe(202);
        expect(requestOtp).toHaveBeenCalledWith(context, { email: 'a@b.c' });
    });

    it.each([
        ['no Authorization header', {}],
        ['a bearer that is not a JWT', { Authorization: 'Bearer not-a-jwt' }],
    ])('answers 401 NOT_AUTHENTICATED for %s, without calling SLAS', async (_name, headers) => {
        const response = await invokeRoute(action, { email: 'a@b.c' }, 'POST', headers);

        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'NOT_AUTHENTICATED' } });
        expect(requestOtp).not.toHaveBeenCalled();
    });

    it('maps an upstream failure to its status and logs the status only', async () => {
        vi.mocked(requestOtp).mockRejectedValue(slasApiError(401, 'Invalid Shopper JWT'));

        const response = await invokeRoute(action, { email: 'a@b.c' }, 'POST', bearerHeaders());

        expect(response.status).toBe(401);
        expect(logger.error).toHaveBeenCalledWith('[GraphQL] Headless sessions: OTP request failed', { status: 401 });
        expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/SECRET|a@b\.c/);
    });

    it('audits the issuance with a role as actor and no request values', async () => {
        await invokeRoute(action, { email: 'a@b.c' }, 'POST', bearerHeaders());
        vi.mocked(requestOtp).mockRejectedValue(slasApiError(401, 'no sender email defined'));
        await invokeRoute(action, { email: 'a@b.c' }, 'POST', bearerHeaders());

        const entry = { category: 'auth-audit', action: 'otp-request', target: 'email-ownership-code' };
        expect(logger.warn).toHaveBeenNthCalledWith(1, '[GraphQL] Auth audit', {
            ...entry,
            actor: 'registered-shopper',
            timestamp: expect.any(String),
            outcome: 'success',
        });
        expect(logger.warn).toHaveBeenNthCalledWith(2, '[GraphQL] Auth audit', {
            ...entry,
            actor: 'anonymous',
            timestamp: expect.any(String),
            outcome: 'failure',
            status: 401,
        });
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/a@b\.c/);
    });
});
