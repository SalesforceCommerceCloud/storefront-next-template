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
import { createApiClients } from '@/lib/api-clients.server';
import { invokeRoute, routeArgs, slasApiError } from '@/extensions/graphql-transport-http/test-utils/headless-session';
import { action } from './api.v1.sessions.logout';

vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));

const tokens = { accessToken: 'access', refreshToken: 'refresh' };

describe('POST /api/v1/sessions/logout', () => {
    const logout = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        logout.mockResolvedValue(undefined);
        vi.mocked(createApiClients).mockReturnValue({ auth: { logout } } as never);
    });

    it('revokes the token pair at SLAS and answers 204 with no body, no-store', async () => {
        const args = routeArgs(tokens);

        const response = await action(args);

        expect(response.status).toBe(204);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.text()).resolves.toBe('');
        expect(createApiClients).toHaveBeenCalledWith((args as unknown as { context: unknown }).context);
        expect(logout).toHaveBeenCalledWith(tokens);
    });

    it('audits the revocation and a SLAS failure without the tokens', async () => {
        await invokeRoute(action, tokens);
        logout.mockRejectedValue(slasApiError(401));
        await invokeRoute(action, tokens);

        const entry = { category: 'auth-audit', action: 'logout', target: 'authenticated-session' };
        expect(logger.warn).toHaveBeenNthCalledWith(1, '[GraphQL] Auth audit', {
            ...entry,
            actor: 'anonymous',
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
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/"access"|"refresh"/);
    });

    it('rejects non-POST methods with 405', async () => {
        const response = await invokeRoute(action, undefined, 'GET');

        expect(response.status).toBe(405);
        expect(logout).not.toHaveBeenCalled();
    });

    it.each([
        ['no body', undefined],
        ['an unparseable body', 'not json'],
        ['no access token', { refreshToken: 'refresh' }],
        ['no refresh token', { accessToken: 'access' }],
        ['empty tokens', { accessToken: '', refreshToken: '' }],
        ['non-string tokens', { accessToken: 1, refreshToken: 2 }],
    ])('answers 400 REQUIRED_FIELD for %s, without calling SLAS', async (_name, body) => {
        const response = await invokeRoute(action, body);

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'REQUIRED_FIELD' } });
        expect(logout).not.toHaveBeenCalled();
    });

    it('logs a SLAS failure as a warning without the URL that carries the refresh token', async () => {
        logout.mockRejectedValue(slasApiError(401));

        const response = await invokeRoute(action, tokens);

        expect(response.status).toBe(401);
        expect(logger.warn).toHaveBeenCalledWith('[GraphQL] Headless sessions: logout failed', { status: 401 });
        expect(logger.error).not.toHaveBeenCalled();
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/SECRET|refresh_token/);
    });
});
