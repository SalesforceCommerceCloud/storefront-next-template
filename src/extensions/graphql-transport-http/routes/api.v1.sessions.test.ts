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
    slasApiError,
    slasTokens,
    wireTokens,
} from '@/extensions/graphql-transport-http/test-utils/headless-session';
import { loginGuestUser } from '@/middlewares/auth.server';
import { action } from './api.v1.sessions';

vi.mock('@/middlewares/auth.server', () => ({ loginGuestUser: vi.fn() }));

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));

describe('POST /api/v1/sessions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(loginGuestUser).mockResolvedValue(slasTokens);
    });

    it('returns the guest session in the camelCase token shape, no-store', async () => {
        const response = await invokeRoute(action, {});

        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.json()).resolves.toEqual(wireTokens);
    });

    it('audits the minted guest session and a SLAS failure', async () => {
        await invokeRoute(action, {});
        vi.mocked(loginGuestUser).mockRejectedValue(slasApiError(503));
        await invokeRoute(action, {});

        const entry = { category: 'auth-audit', action: 'guest-session', target: 'guest-session' };
        expect(logger.warn).toHaveBeenNthCalledWith(1, '[GraphQL] Auth audit', {
            ...entry,
            actor: 'guest',
            timestamp: expect.any(String),
            outcome: 'success',
        });
        expect(logger.warn).toHaveBeenNthCalledWith(2, '[GraphQL] Auth audit', {
            ...entry,
            actor: 'anonymous',
            timestamp: expect.any(String),
            outcome: 'failure',
            status: 503,
        });
    });

    it.each([
        ['no body', undefined],
        ['an unparseable body', 'not json'],
    ])('needs no body (%s)', async (_name, body) => {
        const response = await invokeRoute(action, body);

        expect(response.status).toBe(200);
    });

    it('rejects non-POST methods with 405 and no-store', async () => {
        const response = await invokeRoute(action, undefined, 'GET');

        expect(response.status).toBe(405);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'METHOD_NOT_ALLOWED' } });
        expect(loginGuestUser).not.toHaveBeenCalled();
    });

    it('maps a SLAS 401 to 401 NOT_AUTHENTICATED without logging the URL', async () => {
        vi.mocked(loginGuestUser).mockRejectedValue(slasApiError(401));

        const response = await invokeRoute(action, {});

        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'NOT_AUTHENTICATED' } });
        expect(logger.error).toHaveBeenCalledWith('[GraphQL] Headless sessions: guest login failed', { status: 401 });
        expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/SECRET|refresh_token/);
    });

    it.each([
        ['an Error', new TypeError('fetch failed'), 'TypeError'],
        ['a non-Error', 'boom', 'string'],
    ])('answers 500 and logs %s by name only', async (_label, thrown, name) => {
        vi.mocked(loginGuestUser).mockRejectedValue(thrown);

        const response = await invokeRoute(action, {});

        expect(response.status).toBe(500);
        expect(logger.error).toHaveBeenCalledWith('[GraphQL] Headless sessions: guest login failed', { name });
    });
});
