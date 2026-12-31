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
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { matchRoutes, RouterContextProvider, type RouteObject } from 'react-router';
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import sessionGuardMiddleware from './session-guard.server';
import { sessionAction } from './headless-session.server';
import { maintenanceResponseContext, maintenanceContext } from '@/lib/maintenance';
import { maintenanceMiddleware } from '@/middlewares/maintenance.server';
import {
    authCacheContext,
    authContext,
    authRequestPolicyContext,
    authStorageContext,
    scapiAuthenticationContext,
} from '@/middlewares/auth.utils';
import { mockConfig } from '@/test-utils/config';

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => logger),
    loggerContext: {},
}));

const SESSIONS = 'https://example.com/api/v1/sessions';

/** Runs the guard once. `config: null` leaves the app config unset. */
async function run(
    url: string,
    init: RequestInit = {},
    options: {
        allowCookieSessions?: boolean;
        sessions?: { guest?: boolean; credentials?: boolean };
        /** The `url.prefix` of the app config; none unless given. */
        prefix?: string | null;
        /** The `url.excludeRoutes` of the app config. */
        excludeRoutes?: string[];
        config?: null;
        next?: (request: Request, context: RouterContextProvider) => Promise<Response>;
    } = {}
) {
    const request = new Request(url, init);
    const context = new RouterContextProvider();
    if (options.config !== null) {
        const config = structuredClone(mockConfig);
        Object.assign(config, {
            security: { ...config.security, sessions: options.sessions ?? { guest: true, credentials: true } },
        });
        if (options.allowCookieSessions) {
            // Simulate an HTTP transport policy even in a project whose config type omits GraphQL.
            Object.assign(config, { security: { ...config.security, graphql: { allowCookieSessions: true } } });
        }
        config.url = { ...config.url, prefix: options.prefix ?? undefined, excludeRoutes: options.excludeRoutes };
        context.set(appConfigContext, config);
    }
    const next = vi.fn(() => (options.next ? options.next(request, context) : Promise.resolve(new Response('OK'))));
    const response = (await sessionGuardMiddleware(
        { request, context, params: {}, pattern: '/', url: new URL(request.url) },
        next
    )) as Response;
    return { response, next, context, request };
}

const errorOf = async (response: Response) => ({
    status: response.status,
    body: await response.json(),
    contentType: response.headers.get('Content-Type'),
});

/** A downstream chain that sets session cookies the way the site-context and auth middlewares do. */
const settingCookies = () => {
    const response = new Response('OK');
    response.headers.append('Set-Cookie', 'cc-nx-g=refresh; Path=/');
    response.headers.append('Set-Cookie', 'cc-at=access; Path=/');
    return Promise.resolve(response);
};

const JSON_POST = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
describe('sessionGuardMiddleware', () => {
    test.each([
        ['default guest', {}, '', 200],
        ['default credentials', {}, '/login', 404],
        ['enabled credentials', { credentials: true }, '/login', 200],
        ['disabled guest', { guest: false }, '', 404],
        ['shared with both disabled', { guest: false, credentials: false }, '/refresh', 404],
        ['shared with credentials enabled', { guest: false, credentials: true }, '/refresh', 200],
    ])('%s respects the session capability', async (_name, sessions, suffix, status) => {
        const { response } = await run(`${SESSIONS}${suffix}`, JSON_POST, { sessions });
        expect(response.status).toBe(status);
    });

    test('only dispatches a session action after the guard has accepted the request', async () => {
        const handle = vi.fn().mockResolvedValue(new Response('ok'));
        const action = sessionAction({ name: 'guest login', handle });
        const dispatch = (request: Request, context: RouterContextProvider) =>
            action({ request, context, params: {}, pattern: '/', url: new URL(request.url) });
        const unguarded = await dispatch(new Request(SESSIONS, JSON_POST), new RouterContextProvider());
        expect(unguarded.status).toBe(503);
        expect(unguarded.headers.get('Cache-Control')).toBe('no-store');
        expect(handle).not.toHaveBeenCalled();
        const unrelated = await run('https://example.com/cart', JSON_POST, { next: dispatch });
        expect(unrelated.response.status).toBe(503);
        expect(handle).not.toHaveBeenCalled();
        const guarded = await run(SESSIONS, JSON_POST, { next: dispatch });
        expect(guarded.response.status).toBe(200);
        expect(handle).toHaveBeenCalledOnce();
    });

    afterEach(() => {
        logger.warn.mockClear();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    describe('maintenanceResponseContext', () => {
        const unavailableOf = async (path: string, init: RequestInit, options?: Parameters<typeof run>[2]) => {
            const respond = (await run(path, init, options)).context.get(maintenanceResponseContext);
            if (!respond) throw new Error('The guard named no maintenance response');
            return respond();
        };

        test('answers a headless session request with a 503 in the session error shape', async () => {
            const unavailable = await unavailableOf(`${SESSIONS}/login`, JSON_POST);

            expect(unavailable.status).toBe(503);
            expect(unavailable.headers.get('Cache-Control')).toBe('no-store');
            expect(await unavailable.json()).toEqual({
                error: { code: 'SERVICE_UNAVAILABLE', message: expect.any(String) },
            });
        });

        describe('with the maintenance middleware inside the guard, as root.tsx registers them', () => {
            const maintained = (path: string, init: RequestInit, options: Parameters<typeof run>[2] = {}) =>
                run(path, init, {
                    ...options,
                    next: (request, context) =>
                        maintenanceMiddleware(
                            { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                            () => {
                                context.get(maintenanceContext).detect();
                                return settingCookies();
                            }
                        ) as Promise<Response>,
                });

            test('the session API answers 503 without any Set-Cookie', async () => {
                const { response } = await maintained(`${SESSIONS}/login`, JSON_POST);

                expect(response.status).toBe(503);
                expect(response.headers.getSetCookie()).toEqual([]);
            });
        });
    });
    describe('headless session API', () => {
        const SESSION_PATHS = [
            '/api/v1/sessions',
            '/api/v1/sessions/login',
            '/api/v1/sessions/logout',
            '/api/v1/sessions/refresh',
            '/api/v1/sessions/otp/request',
            '/api/v1/sessions/otp/verify',
            '/api/v1/sessions/passwordless/authorize',
            '/api/v1/sessions/passwordless/token',
        ];

        // The route tree the app registers (src/routes.ts), in the shape React Router matches against.
        let routeObjects: RouteObject[];
        let originalAppDirectory: string;

        beforeAll(async () => {
            originalAppDirectory = globalThis.__reactRouterAppDirectory;
            globalThis.__reactRouterAppDirectory = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
            const { default: routes } = await import('@/routes');
            const toRouteObject = (entry: any): RouteObject => ({
                id: entry.id,
                path: entry.path,
                index: entry.index,
                children: entry.children?.map(toRouteObject),
            });
            routeObjects = (await routes).map(toRouteObject);
        });

        afterAll(() => {
            globalThis.__reactRouterAppDirectory = originalAppDirectory;
        });

        // The template's `url` defaults: prefix for pages, none for the BFF routes.
        const APP_URL = {
            prefix: '/:siteId/:localeId',
            excludeRoutes: ['/api/graphql/**', '/api/graphiql/**', '/api/v1/sessions/**'],
        };

        test.each(SESSION_PATHS)('%s resolves to a session route and is guarded', async (path) => {
            const leaf = matchRoutes(routeObjects, path)?.at(-1)?.route;
            expect(leaf?.id).toMatch(/^(extensions\/auth-sessions\/)?routes\/api\.v1\.sessions/);

            const { response, next, context } = await run(`https://example.com${path}`, JSON_POST, {
                ...APP_URL,
                next: settingCookies,
            });

            expect(response.status).toBe(200);
            expect(response.headers.getSetCookie()).toEqual([]);
            expect(next).toHaveBeenCalledOnce();
            expect(context.get(authStorageContext).size).toBe(0);
            expect(await context.get(authContext).ref).toBeUndefined();
            expect(context.get(authCacheContext)).toEqual({ ref: undefined });
            expect(context.get(authRequestPolicyContext)).toEqual({ authenticated: true });
            expect(context.get(scapiAuthenticationContext)).toEqual({ type: 'session' });
        });

        test.each(
            SESSION_PATHS.map((path) => `/us/en${path}`)
        )('%s under the prefix resolves to no session route and is not guarded', async (path) => {
            expect(matchRoutes(routeObjects, path)?.at(-1)?.route.id).not.toMatch(
                /^(extensions\/auth-sessions\/)?routes\/api\.v1\.sessions/
            );

            // A guarded session route answers 415 to a non-JSON POST, so the 200 shows the guard did not engage.
            const { response, next } = await run(
                `https://example.com${path}`,
                { method: 'POST', headers: { 'Content-Type': 'text/plain' } },
                APP_URL
            );

            expect(response.status).toBe(200);
            expect(next).toHaveBeenCalledOnce();
        });

        test('a path that only mentions the session API is not guarded', async () => {
            const path = '/us/en/cart';
            expect(matchRoutes(routeObjects, path)?.at(-1)?.route.id).not.toMatch(/api\.v1\.sessions/);

            const { response, next } = await run(
                `https://example.com${path}?next=/api/v1/sessions`,
                {},
                {
                    next: settingCookies,
                }
            );

            expect(next).toHaveBeenCalledOnce();
            expect(response.headers.getSetCookie()).toHaveLength(2);
        });

        test('removes the Cookie request header before anything downstream can read it', async () => {
            let seenByDownstream: string | null = 'unset';
            await run(
                SESSIONS,
                { ...JSON_POST, headers: { ...JSON_POST.headers, Cookie: 'cc-nx-g=refresh; cc-at=access' } },
                {
                    next: (downstream) => {
                        seenByDownstream = downstream.headers.get('Cookie');
                        return Promise.resolve(new Response('OK'));
                    },
                }
            );

            expect(seenByDownstream).toBeNull();
        });

        test('a Cookie header alone is no reason to reject', async () => {
            const { response, next } = await run(SESSIONS, {
                ...JSON_POST,
                headers: { ...JSON_POST.headers, Cookie: 'cc-at=x' },
            });

            expect(response.status).toBe(200);
            expect(next).toHaveBeenCalledOnce();
        });

        test('removes every Set-Cookie value from an error response', async () => {
            const { response } = await run(SESSIONS, JSON_POST, {
                next: () => {
                    const downstream = new Response('nope', { status: 500 });
                    downstream.headers.append('Set-Cookie', 'cc-at=x');
                    downstream.headers.append('Set-Cookie', 'cc-nx-g=y');
                    return Promise.resolve(downstream);
                },
            });

            expect(response.status).toBe(500);
            expect(response.headers.getSetCookie()).toEqual([]);
        });

        test('returns the very same response when there is nothing to strip', async () => {
            const downstream = Response.redirect('https://example.com/login', 302);

            const { response } = await run(SESSIONS, JSON_POST, { next: () => Promise.resolve(downstream) });

            expect(response).toBe(downstream);
        });

        test('rebuilds a response whose headers are immutable, keeping status, headers and body', async () => {
            const immutable = new Response('body', {
                status: 302,
                statusText: 'Found',
                headers: { Location: '/login', 'Content-Type': 'text/plain' },
            });
            immutable.headers.append('Set-Cookie', 'cc-at=x');
            immutable.headers.append('Set-Cookie', 'cc-nx-g=y');
            vi.spyOn(immutable.headers, 'delete').mockImplementation(() => {
                throw new TypeError('immutable');
            });

            const { response } = await run(SESSIONS, JSON_POST, { next: () => Promise.resolve(immutable) });

            expect(response).not.toBe(immutable);
            expect(response.headers.getSetCookie()).toEqual([]);
            expect(response.status).toBe(302);
            expect(response.statusText).toBe('Found');
            expect(response.headers.get('Location')).toBe('/login');
            expect(response.headers.get('Content-Type')).toBe('text/plain');
            expect(await response.text()).toBe('body');
        });

        test('removes Set-Cookie from a response thrown by the chain and rethrows it', async () => {
            const thrown = new Response('boom', { status: 500 });
            thrown.headers.append('Set-Cookie', 'cc-at=x');

            const result = await run(SESSIONS, JSON_POST, {
                // oxlint-disable-next-line typescript/prefer-promise-reject-errors
                next: () => Promise.reject(thrown),
            }).catch((error: unknown) => error);

            expect(result).toBeInstanceOf(Response);
            expect((result as Response).headers.getSetCookie()).toEqual([]);
        });

        test('rethrows any other error unchanged', async () => {
            const failure = new Error('boom');

            await expect(
                run(SESSIONS, JSON_POST, {
                    next: () => Promise.reject(failure),
                })
            ).rejects.toBe(failure);
        });

        test.each([
            ['strips in place', false],
            ['rebuilds immutable headers', true],
        ])('keeps a streamed body streaming (%s)', async (_name, immutableHeaders) => {
            let closeStream = () => {};
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode('data: 1\n\n'));
                    closeStream = () => controller.close();
                },
            });
            const streamed = new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
            streamed.headers.append('Set-Cookie', 'cc-at=x');
            if (immutableHeaders) {
                vi.spyOn(streamed.headers, 'delete').mockImplementation(() => {
                    throw new TypeError('immutable');
                });
            }

            // The stream is still open here: the guard must hand the response on without reading the body to its end.
            const { response } = await run(SESSIONS, JSON_POST, { next: () => Promise.resolve(streamed) });

            expect(response.headers.getSetCookie()).toEqual([]);
            expect(response.headers.get('Content-Type')).toBe('text/event-stream');
            closeStream();
            expect(await response.text()).toBe('data: 1\n\n');
        });

        describe('rejects browser requests', () => {
            test.each([
                ['Origin', { Origin: 'https://shop.example.com' }],
                ['Sec-Fetch-Site', { 'Sec-Fetch-Site': 'same-origin' }],
                ['Sec-Fetch-Dest', { 'Sec-Fetch-Dest': 'empty' }],
                ['Sec-Fetch-User', { 'Sec-Fetch-User': '?1' }],
            ])('403 for a %s header', async (_name, headers) => {
                const { response, next } = await run(`${SESSIONS}/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', ...headers },
                });

                const { status, body } = await errorOf(response);
                expect(status).toBe(403);
                expect(body).toMatchObject({ error: { code: 'NOT_AUTHORIZED' } });
                expect(response.headers.get('Cache-Control')).toMatch(/no-store/);
                expect(next).not.toHaveBeenCalled();
            });

            test('serves a server client whose runtime sends only Sec-Fetch-Mode (Node fetch)', async () => {
                const { response, next } = await run(`${SESSIONS}/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Mode': 'cors' },
                });

                expect(response.status).toBe(200);
                expect(next).toHaveBeenCalledOnce();
            });

            test('403 for a CORS preflight', async () => {
                const { response, next } = await run(`${SESSIONS}/login`, {
                    method: 'OPTIONS',
                    headers: {
                        Origin: 'https://shop.example.com',
                        'Access-Control-Request-Method': 'POST',
                        'Sec-Fetch-Mode': 'cors',
                        'Sec-Fetch-Site': 'cross-site',
                    },
                });

                expect(response.status).toBe(403);
                expect(next).not.toHaveBeenCalled();
            });

            test('403 under the site/locale prefix', async () => {
                const { response } = await run(
                    'https://example.com/us/en/api/v1/sessions/login',
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', Origin: 'https://shop.example.com' },
                    },
                    { prefix: '/:siteId/:localeId' }
                );

                expect(response.status).toBe(403);
            });

            test('the rejection carries no Set-Cookie', async () => {
                const { response } = await run(SESSIONS, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Origin: 'https://shop.example.com' },
                });

                expect(response.headers.getSetCookie()).toEqual([]);
            });
        });

        describe('audit log', () => {
            test.each([
                [
                    'a browser request',
                    { method: 'POST', headers: { Origin: 'https://shop.example.com' } },
                    403,
                    'browser-request',
                ],
                [
                    'a non-JSON content type',
                    { method: 'POST', headers: { 'Content-Type': 'text/plain' } },
                    415,
                    'non-json-content-type',
                ],
            ])('records a denied request for %s with its own reason', async (_name, init, status, reason) => {
                const { response } = await run(`${SESSIONS}/login`, init);

                expect(response.status).toBe(status);
                expect(logger.warn).toHaveBeenCalledOnce();
                expect(logger.warn).toHaveBeenCalledWith(
                    'Auth audit',
                    expect.objectContaining({
                        category: 'auth-audit',
                        actor: 'anonymous',
                        action: 'headless-session-request',
                        target: '/api/v1/sessions',
                        outcome: 'denied',
                        reason,
                        timestamp: expect.any(String),
                    })
                );
            });

            test('does not log a served request', async () => {
                await run(`${SESSIONS}/login`, JSON_POST);

                expect(logger.warn).not.toHaveBeenCalled();
            });
        });

        describe('requires a JSON content type on POST', () => {
            test.each([
                ['text/plain', { 'Content-Type': 'text/plain' }],
                ['application/x-www-form-urlencoded', { 'Content-Type': 'application/x-www-form-urlencoded' }],
                ['multipart/form-data', { 'Content-Type': 'multipart/form-data; boundary=x' }],
                ['application/jsonx', { 'Content-Type': 'application/jsonx' }],
                ['a JSON type only after a parameter separator', { 'Content-Type': 'text/plain; application/json' }],
                ['a JSON type with a prefix', { 'Content-Type': 'x-application/json' }],
            ])('415 for %s', async (_name, headers) => {
                const { response, next } = await run(`${SESSIONS}/login`, { method: 'POST', headers });

                const { status, body } = await errorOf(response);
                expect(status).toBe(415);
                expect(body).toMatchObject({ error: { code: 'INVALID_INPUT' } });
                expect(next).not.toHaveBeenCalled();
            });

            test('serves a POST without a content type (the guest session takes no body)', async () => {
                const { response, next } = await run(SESSIONS, { method: 'POST' });

                expect(response.status).toBe(200);
                expect(next).toHaveBeenCalledOnce();
            });

            test.each([
                ['application/json'],
                ['application/json; charset=utf-8'],
                ['application/json ; charset=utf-8'],
                ['Application/JSON'],
                ['application/vnd.api+json'],
            ])('accepts %s', async (contentType) => {
                const { response, next } = await run(`${SESSIONS}/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': contentType },
                });

                expect(response.status).toBe(200);
                expect(next).toHaveBeenCalledOnce();
            });

            test.each(['GET', 'DELETE', 'HEAD', 'PUT'])('does not require a content type on %s', async (method) => {
                const { response, next } = await run(`${SESSIONS}/refresh`, { method });

                expect(response.status).toBe(200);
                expect(next).toHaveBeenCalledOnce();
            });

            test.each(['PUT', 'DELETE'])('leaves the content type of a %s request to the route', async (method) => {
                const { response, next } = await run(`${SESSIONS}/refresh`, {
                    method,
                    headers: { 'Content-Type': 'text/plain' },
                });

                expect(response.status).toBe(200);
                expect(next).toHaveBeenCalledOnce();
            });
        });

        test('is not configurable: allowCookieSessions has no effect on the session API', async () => {
            const { response, request } = await run(
                SESSIONS,
                { ...JSON_POST, headers: { ...JSON_POST.headers, Cookie: 'cc-nx-g=x' } },
                { allowCookieSessions: true, next: settingCookies }
            );

            expect(request.headers.has('Cookie')).toBe(false);
            expect(response.headers.getSetCookie()).toEqual([]);
        });

        test('still guards the endpoint when the config is unavailable', async () => {
            const { response, request } = await run(
                SESSIONS,
                { ...JSON_POST, headers: { ...JSON_POST.headers, Cookie: 'cc-at=x' } },
                { config: null, next: settingCookies }
            );

            expect(request.headers.get('Cookie')).toBeNull();
            expect(response.headers.getSetCookie()).toEqual([]);
        });
    });

    describe('path variants the router still routes', () => {
        test.each([
            ['https://example.com/US/EN/API/V1/SESSIONS/LOGIN'],
            ['https://example.com/us/en/api/v1/session%73/login'],
            ['https://example.com/Us/En/Api/V1/Sessions'],
        ])('%s is guarded like the session API', async (url) => {
            const { response, next } = await run(
                url,
                {
                    method: 'POST',
                    headers: { Origin: 'https://shop.example.com', 'Content-Type': 'text/plain' },
                },
                { prefix: '/:siteId/:localeId' }
            );

            expect(response.status).toBe(403);
            expect(next).not.toHaveBeenCalled();
        });
    });
    test.each([
        [['/api/**'], 'https://example.com/api/v1/sessions/login', true],
        [['/api/v1/sessions/**'], 'https://example.com/api/v1/sessions/login', true],
        [['/api/graphql'], 'https://example.com/api/v1/sessions/login', false],
        [['/api/**'], 'https://example.com/us/en/api/v1/sessions/login', false],
        [[], 'https://example.com/us/en/api/v1/sessions/login', true],
    ])('prefix /:siteId/:localeId, excludeRoutes %j: %s is guarded: %s', async (excludeRoutes, url, guarded) => {
        const { response } = await run(
            url,
            { method: 'POST', headers: { Origin: 'https://shop.example.com' } },
            { prefix: '/:siteId/:localeId', excludeRoutes }
        );

        expect(response.status).toBe(guarded ? 403 : 200);
    });
    test('guards the session API under the base path', async () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');

        const sessions = await run(
            'https://x.test/shop/us/en/api/v1/sessions/login',
            { method: 'POST', headers: { Origin: 'https://shop.example.com' } },
            { prefix: '/:siteId/:localeId' }
        );
        expect(sessions.response.status).toBe(403);
    });
});
