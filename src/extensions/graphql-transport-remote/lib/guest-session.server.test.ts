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
import { afterEach, describe, expect, test, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { authContext, authRequestPolicyContext, scapiAuthenticationContext } from '@/middlewares/auth.utils';
import { mockConfig } from '@/test-utils/config';
import executorGuestSessionMiddleware, { executorGuestSessionContext } from './guest-session.server';

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
const verify = vi.hoisted(() => vi.fn());

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => logger),
    loggerContext: {},
}));
vi.mock('@/lib/api-clients.server', () => ({
    createApiClients: vi.fn(() => ({ auth: { usid: { verify } } })),
}));

const SIGNED = 'v1.payload.signature';

async function run({ signed = SIGNED as string | null, enabled = true, headers = {} as Record<string, string> } = {}) {
    const request = new Request('https://example.com/api/graphql-remote', { method: 'POST', headers });
    const context = new RouterContextProvider();
    const config = structuredClone(mockConfig);
    config.auth.clientContextTokenEnabled = enabled;
    context.set(appConfigContext, config);
    if (signed) context.set(executorGuestSessionContext, signed);
    const next = vi.fn(() => Promise.resolve(new Response('OK')));
    const response = (await executorGuestSessionMiddleware(
        { request, context, params: {}, pattern: '/', url: new URL(request.url) },
        next
    )) as Response;
    return { response, next, context };
}

afterEach(() => {
    verify.mockReset();
    logger.warn.mockClear();
});

describe('executor guest session middleware', () => {
    test('passes a request without a forwarded guest session through', async () => {
        const { response, next, context } = await run({ signed: null });

        expect(await response.text()).toBe('OK');
        expect(next).toHaveBeenCalledTimes(1);
        expect(verify).not.toHaveBeenCalled();
        expect(context.get(authRequestPolicyContext)).toEqual({});
    });

    test('publishes a verified guest as a client-context-token session that the runtime authorizes', async () => {
        verify.mockResolvedValue({ valid: true, usid: 'usid-1', expiresAt: 1_900_000_000_000 });

        const { response, next, context } = await run();

        expect(verify).toHaveBeenCalledWith(SIGNED);
        expect(next).toHaveBeenCalledTimes(1);
        expect(response.status).toBe(200);
        expect(await context.get(authContext).ref).toEqual({
            authMode: 'client-context-token',
            userType: 'guest',
            usid: 'usid-1',
            usidExpiresAt: 1_900_000_000_000,
        });
        expect(context.get(scapiAuthenticationContext)).toEqual({ type: 'session' });
        expect(context.get(authRequestPolicyContext)).toEqual({ authenticated: true });
    });

    test.each([
        ['accepted', '0'],
        ['declined', '1'],
    ])('carries the %s tracking consent of the storefront session', async (_name, dnt) => {
        verify.mockResolvedValue({ valid: true, usid: 'usid-1', expiresAt: 1 });

        const { context } = await run({ headers: { sfdc_dw_dnt: dnt } });

        expect((await context.get(authContext).ref)?.trackingConsent).toBe(dnt);
    });

    test('ignores an unknown tracking consent value', async () => {
        verify.mockResolvedValue({ valid: true, usid: 'usid-1', expiresAt: 1 });

        const { context } = await run({ headers: { sfdc_dw_dnt: 'maybe' } });

        expect((await context.get(authContext).ref)?.trackingConsent).toBeUndefined();
    });

    test.each(['malformed', 'invalid', 'expired'] as const)('answers 401 for a %s signed USID', async (reason) => {
        verify.mockResolvedValue({ valid: false, reason });

        const { response, next } = await run();

        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'invalid_guest_session' });
        expect(next).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(
            '[GraphQL] Auth audit',
            expect.objectContaining({ action: 'executor-request', reason: 'invalid-guest-session' })
        );
    });

    test('answers 401 when client context tokens are off in this deployment', async () => {
        const { response, next } = await run({ enabled: false });

        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'guest_session_unsupported' });
        expect(next).not.toHaveBeenCalled();
        expect(verify).not.toHaveBeenCalled();
    });
});
