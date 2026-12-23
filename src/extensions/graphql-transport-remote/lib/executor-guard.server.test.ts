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
import { maintenanceResponseContext } from '@/lib/maintenance';
import { authContext, scapiAuthenticationContext } from '@/middlewares/auth.utils';
import { EXECUTOR_GUEST_SESSION_HEADER } from '@/graphql/execute/headers.server';
import { mockConfig } from '@/test-utils/config';
import { buildMockAccessToken } from '@/test-utils/auth';
import executorGuardMiddleware from './executor-guard.server';
import { executorGuestSessionContext } from './guest-session.server';

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => logger),
    loggerContext: {},
}));

const EXECUTOR = 'https://example.com/api/graphql-remote';

async function run(
    url: string,
    headers: Record<string, string> = {},
    options: { prefix?: string; excludeRoutes?: string[]; next?: () => Promise<Response> } = {}
) {
    const request = new Request(url, { method: 'POST', headers });
    const context = new RouterContextProvider();
    const config = structuredClone(mockConfig);
    config.url = { ...config.url, prefix: options.prefix, excludeRoutes: options.excludeRoutes };
    context.set(appConfigContext, config);
    const next = vi.fn(options.next ?? (() => Promise.resolve(new Response('OK'))));
    const response = (await executorGuardMiddleware(
        { request, context, params: {}, pattern: '/', url: new URL(request.url) },
        next
    )) as Response;
    return { response, next, context, request };
}

const bearer = () => ({ Authorization: `Bearer ${buildMockAccessToken({ rcid: 'rcid-1' })}` });

afterEach(() => {
    logger.warn.mockClear();
});

describe('executor guard', () => {
    // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    test('passes guest credentials through the HTTP guard to the executor alone', async () => {
        const { default: httpGuard } = await import('@/extensions/graphql-transport-http/lib/graphql-guard.server');
        const context = new RouterContextProvider();
        context.set(appConfigContext, { ...mockConfig, url: { ...mockConfig.url, prefix: '' } });
        const request = new Request(EXECUTOR, {
            method: 'POST',
            headers: { Cookie: 'sid=x', [EXECUTOR_GUEST_SESSION_HEADER]: 'signed' },
        });
        const args = { request, context, params: {}, pattern: '/', url: new URL(request.url) };
        const response = (await httpGuard(args, async () => {
            expect(context.get(maintenanceResponseContext)).toBeNull();
            expect(request.headers.get('Cookie')).toBe('sid=x');
            return (await executorGuardMiddleware(args, () =>
                Promise.resolve(
                    new Response('OK', {
                        headers: { 'Set-Cookie': 'sid=y' },
                    })
                )
            )) as Response;
        })) as Response;

        expect(await response.text()).toBe('OK');
        expect(context.get(executorGuestSessionContext)).toBe('signed');
        expect(context.get(maintenanceResponseContext)?.().status).toBe(503);
        expect(request.headers.has('Cookie')).toBe(false);
        expect(response.headers.has('Set-Cookie')).toBe(false);
    });
    // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP

    test('leaves other routes alone', async () => {
        const { response, next } = await run('https://example.com/api/graphql');

        expect(await response.text()).toBe('OK');
        expect(next).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['upper-case', 'https://example.com/API/GraphQL-Remote'],
        ['percent-encoded', 'https://example.com/api/graphql-rem%6Fte'],
        ['with a trailing path', 'https://example.com/api/graphql-remote/x'],
    ])('guards the route %s', async (_name, url) => {
        const { response, next } = await run(url);

        expect(response.status).toBe(401);
        expect(next).not.toHaveBeenCalled();
    });

    test('guards the route under the URL prefix unless it is excluded from it', async () => {
        const prefixed = await run(
            'https://example.com/us/en/api/graphql-remote',
            {},
            { prefix: '/:siteId/:localeId' }
        );
        const bare = await run(
            'https://example.com/api/graphql-remote',
            {},
            {
                prefix: '/:siteId/:localeId',
                excludeRoutes: ['/api/graphql-remote'],
            }
        );

        expect(prefixed.response.status).toBe(401);
        expect(bare.response.status).toBe(401);
    });

    test('answers 401 without a bearer token or a guest session', async () => {
        const { response, next } = await run(EXECUTOR);

        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'authentication_required' });
        expect(logger.warn).toHaveBeenCalledWith(
            '[GraphQL] Auth audit',
            expect.objectContaining({ action: 'executor-request', reason: 'no-credentials' })
        );
        expect(next).not.toHaveBeenCalled();
    });

    test('hands a forwarded guest session to the guest session middleware and hides the cookie', async () => {
        const { response, next, context, request } = await run(
            EXECUTOR,
            {
                [EXECUTOR_GUEST_SESSION_HEADER]: 'v1.payload.signature',
                Cookie: 'usid=other',
            },
            { next: () => Promise.resolve(new Response('OK', { headers: { 'Set-Cookie': 'a=b' } })) }
        );

        expect(response.status).toBe(200);
        expect(response.headers.has('Set-Cookie')).toBe(false);
        expect(next).toHaveBeenCalledTimes(1);
        expect(request.headers.has('Cookie')).toBe(false);
        expect(context.get(executorGuestSessionContext)).toBe('v1.payload.signature');
        expect(context.get(scapiAuthenticationContext)).toEqual({ type: 'session' });
    });

    test('prefers a bearer token over a forwarded guest session', async () => {
        const { context } = await run(EXECUTOR, { ...bearer(), [EXECUTOR_GUEST_SESSION_HEADER]: 'v1.x.y' });

        expect(context.get(executorGuestSessionContext)).toBeNull();
        expect(context.get(scapiAuthenticationContext)).toMatchObject({ type: 'bearer' });
    });

    test('answers 401 for an unusable token', async () => {
        const { response, next } = await run(EXECUTOR, {
            Authorization: 'Bearer nonsense',
        });

        expect(response.status).toBe(401);
        expect(next).not.toHaveBeenCalled();
    });

    test('publishes the token as the request credentials, hides the cookie and removes Set-Cookie', async () => {
        let seenCookie: string | null = 'unset';

        const { response, context, request } = await run(
            EXECUTOR,
            { ...bearer(), Cookie: 'cc-nx=secret', sfdc_usid: 'usid-1' },
            {
                next: () => {
                    seenCookie = 'seen';
                    return Promise.resolve(new Response('OK', { headers: { 'Set-Cookie': 'a=b' } }));
                },
            }
        );

        expect(seenCookie).toBe('seen');
        expect(request.headers.has('Cookie')).toBe(false);
        expect(response.headers.has('Set-Cookie')).toBe(false);
        expect(context.get(scapiAuthenticationContext)).toMatchObject({
            type: 'bearer',
            contextHeaders: { sfdc_usid: 'usid-1' },
        });
        expect((await context.get(authContext).ref)?.userType).toBe('registered');
    });

    test('names the 503 response for maintenance', async () => {
        const { context } = await run(EXECUTOR, bearer());

        const unavailable = context.get(maintenanceResponseContext)?.();
        expect(unavailable?.status).toBe(503);
    });
});
