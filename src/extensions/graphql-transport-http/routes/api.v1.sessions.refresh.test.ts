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
    invokeRoute,
    routeArgs,
    slasApiError,
    slasTokens,
    wireTokens,
} from '@/extensions/graphql-transport-http/test-utils/headless-session';
import { refreshAccessToken } from '@/middlewares/auth.server';
import { action } from './api.v1.sessions.refresh';

vi.mock('@/middlewares/auth.server', () => ({ refreshAccessToken: vi.fn() }));

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));

describe('POST /api/v1/sessions/refresh', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(refreshAccessToken).mockResolvedValue(slasTokens);
    });

    it('exchanges the refresh token and returns the rotated pair, no-store', async () => {
        const args = routeArgs({ refreshToken: 'refresh-1' });

        const response = await action(args);

        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.json()).resolves.toEqual(wireTokens);
        expect(refreshAccessToken).toHaveBeenCalledWith((args as unknown as { context: unknown }).context, 'refresh-1');
    });

    it('audits a successful refresh without the tokens', async () => {
        await invokeRoute(action, { refreshToken: 'refresh-1' });

        expect(logger.warn).toHaveBeenCalledExactlyOnceWith('[GraphQL] Auth audit', {
            category: 'auth-audit',
            action: 'refresh',
            target: 'authenticated-session',
            actor: 'anonymous',
            timestamp: expect.any(String),
            outcome: 'success',
        });
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/refresh-1|refresh_token/);
    });

    it('keeps the refresh token verbatim', async () => {
        await invokeRoute(action, { refreshToken: ' refresh ' });

        expect(refreshAccessToken).toHaveBeenCalledWith(expect.anything(), ' refresh ');
    });

    it('rejects non-POST methods with 405', async () => {
        const response = await invokeRoute(action, undefined, 'GET');

        expect(response.status).toBe(405);
        expect(refreshAccessToken).not.toHaveBeenCalled();
    });

    it.each([
        ['no body', undefined],
        ['an unparseable body', 'not json'],
        ['no refresh token', {}],
        ['an empty refresh token', { refreshToken: '' }],
        ['a non-string refresh token', { refreshToken: 5 }],
    ])('answers 400 REQUIRED_FIELD for %s', async (_name, body) => {
        const response = await invokeRoute(action, body);

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'REQUIRED_FIELD' } });
        expect(refreshAccessToken).not.toHaveBeenCalled();
    });

    describe('SLAS rejections', () => {
        it.each([400, 401])('maps a SLAS %s to 401 NOT_AUTHENTICATED and audits the failure', async (status) => {
            vi.mocked(refreshAccessToken).mockRejectedValue(slasApiError(status, 'Invalid refresh token'));

            const response = await invokeRoute(action, { refreshToken: 'refresh-1' });

            expect(response.status).toBe(401);
            expect(response.headers.get('Cache-Control')).toBe('no-store');
            await expect(response.json()).resolves.toEqual({
                error: { code: 'NOT_AUTHENTICATED', message: 'The refresh token is invalid or expired' },
            });
            expect(logger.warn).toHaveBeenCalledExactlyOnceWith('[GraphQL] Auth audit', {
                category: 'auth-audit',
                action: 'refresh',
                target: 'authenticated-session',
                actor: 'anonymous',
                timestamp: expect.any(String),
                outcome: 'failure',
                status,
            });
            expect(logger.error).not.toHaveBeenCalled();
            expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/SECRET|refresh_token/);
        });
    });

    it('passes a SLAS throttle through as 429 RATE_LIMITED, not as a session-ending 401', async () => {
        vi.mocked(refreshAccessToken).mockRejectedValue(slasApiError(429, 'Too many requests'));

        const response = await invokeRoute(action, { refreshToken: 'refresh-1' });

        expect(response.status).toBe(429);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'RATE_LIMITED' } });
    });

    it('leaves other failures to the generic mapping, logged by status only', async () => {
        vi.mocked(refreshAccessToken).mockRejectedValue(slasApiError(503));

        const response = await invokeRoute(action, { refreshToken: 'refresh-1' });

        expect(response.status).toBeGreaterThanOrEqual(500);
        expect(logger.error).toHaveBeenCalledWith('[GraphQL] Headless sessions: refresh failed', { status: 503 });
    });

    it('answers 500 for a network failure and logs it by name only', async () => {
        vi.mocked(refreshAccessToken).mockRejectedValue(new TypeError('fetch failed'));

        const response = await invokeRoute(action, { refreshToken: 'refresh-1' });

        expect(response.status).toBe(500);
        expect(logger.error).toHaveBeenCalledWith('[GraphQL] Headless sessions: refresh failed', { name: 'TypeError' });
    });
});
