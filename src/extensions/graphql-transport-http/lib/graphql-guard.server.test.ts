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
import graphqlGuardMiddleware, {
    isGraphiqlAllowed,
    isGraphiqlPageRequest,
    isGraphiqlRequest,
} from './graphql-guard.server';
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
import { buildMockAccessToken } from '@/test-utils/auth';

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => logger),
    loggerContext: {},
}));

const GRAPHQL = 'https://example.com/api/graphql';
const GRAPHIQL = 'https://example.com/api/graphiql';
const SESSIONS = 'https://example.com/api/v1/sessions';

type Settings = { allowCookieSessions?: boolean; allowGraphiql?: boolean };

/** Runs the guard once. `config: null` leaves the app config unset. */
async function run(
    url: string,
    init: RequestInit = {},
    options: {
        graphql?: Settings;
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
        if (options.graphql) config.security = { ...config.security, graphql: options.graphql };
        config.url = { ...config.url, prefix: options.prefix ?? undefined, excludeRoutes: options.excludeRoutes };
        context.set(appConfigContext, config);
    }
    const next = vi.fn(() => (options.next ? options.next(request, context) : Promise.resolve(new Response('OK'))));
    const response = (await graphqlGuardMiddleware(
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

const bearer = (token: string, extra: Record<string, string> = {}) => ({
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, ...extra },
});

const JSON_POST = { method: 'POST', headers: { 'Content-Type': 'application/json' } };

/** The one audit record a denied GraphQL request leaves, without anything taken from the request. */
const expectGraphqlAudit = (reason: string) => {
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith('[GraphQL] Auth audit', {
        category: 'auth-audit',
        actor: 'anonymous',
        action: 'graphql-request',
        target: '/api/graphql',
        timestamp: expect.any(String),
        outcome: 'denied',
        reason,
    });
};

describe('graphqlGuardMiddleware', () => {
    afterEach(() => {
        logger.warn.mockClear();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    describe('pages and other routes', () => {
        test.each([
            ['https://example.com/cart'],
            ['https://example.com/cart?next=/api/graphql'],
            ['https://example.com/us/en/cart?next=/api/v1/sessions'],
            ['https://example.com/a/b/c/api/graphql/x'],
        ])('%s passes through untouched', async (url) => {
            const { response, next, request, context } = await run(
                url,
                { headers: { Cookie: 'cc-at=x', Authorization: 'Bearer abc', Origin: 'https://evil.test' } },
                { next: settingCookies }
            );

            expect(next).toHaveBeenCalledOnce();
            expect(request.headers.get('Cookie')).toBe('cc-at=x');
            expect(response.headers.getSetCookie()).toHaveLength(2);
            expect(context.get(authRequestPolicyContext)).toEqual({});
            expect(context.get(maintenanceResponseContext)).toBeNull();
        });
    });

    describe('maintenanceResponseContext', () => {
        const unavailableOf = async (path: string, init: RequestInit, options?: Parameters<typeof run>[2]) => {
            const respond = (await run(path, init, options)).context.get(maintenanceResponseContext);
            if (!respond) throw new Error('The guard named no maintenance response');
            return respond();
        };

        test('answers a GraphQL request with a 503 in the GraphQL error shape', async () => {
            const unavailable = await unavailableOf(GRAPHQL, bearer(buildMockAccessToken()));

            expect({ ...(await errorOf(unavailable)), cache: unavailable.headers.get('Cache-Control') }).toEqual({
                status: 503,
                body: { error: 'service_unavailable' },
                contentType: 'application/json',
                cache: 'no-store',
            });
        });

        test('answers a cookie-session GraphQL request the same way', async () => {
            const unavailable = await unavailableOf(GRAPHQL, JSON_POST, { graphql: { allowCookieSessions: true } });

            expect(await errorOf(unavailable)).toMatchObject({ status: 503, body: { error: 'service_unavailable' } });
        });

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

            test('a bearer GraphQL request answers 503 without any Set-Cookie', async () => {
                const { response } = await maintained(GRAPHQL, bearer(buildMockAccessToken()));

                expect(response.status).toBe(503);
                expect(response.headers.getSetCookie()).toEqual([]);
            });

            test('a cookie-session GraphQL request answers 503 and keeps the session cookies', async () => {
                const { response } = await maintained(GRAPHQL, JSON_POST, { graphql: { allowCookieSessions: true } });

                expect(response.status).toBe(503);
                expect(response.headers.getSetCookie()).toEqual(['cc-nx-g=refresh; Path=/', 'cc-at=access; Path=/']);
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
            expect(leaf?.id).toMatch(/^(extensions\/graphql-transport-http\/)?routes\/api\.v1\.sessions/);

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
                /^(extensions\/graphql-transport-http\/)?routes\/api\.v1\.sessions/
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
                    '[GraphQL] Auth audit',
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
                { graphql: { allowCookieSessions: true }, next: settingCookies }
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

        test.each([
            ['https://example.com/API/GRAPHQL'],
            ['https://example.com/api/graph%71l'],
        ])('%s is guarded like the GraphQL endpoint', async (url) => {
            const { response, next } = await run(
                url,
                { method: 'POST', headers: { Cookie: 'cc-nx-g=x' } },
                { graphql: { allowCookieSessions: false }, next: settingCookies }
            );

            expect(response.status).toBe(401);
            expect(next).not.toHaveBeenCalled();
        });
    });

    describe('GraphQL endpoint', () => {
        const allowed = { allowCookieSessions: true };
        const disallowed = { allowCookieSessions: false };

        test('authenticates a guest token alone and publishes the claims', async () => {
            const exp = Math.floor(Date.now() / 1000) + 1800;
            const token = buildMockAccessToken({ customerId: 'guest-1', usid: 'usid-1', exp });

            const { response, next, context } = await run(GRAPHQL, bearer(token), { graphql: allowed });

            expect(response.status).toBe(200);
            expect(next).toHaveBeenCalledOnce();
            expect(await context.get(authContext).ref).toMatchObject({
                accessToken: token,
                usid: 'usid-1',
                userType: 'guest',
                customerId: 'guest-1',
                accessTokenExpiry: exp * 1000,
            });
            expect(context.get(authCacheContext).ref).toBe(await context.get(authContext).ref);
            expect(context.get(authStorageContext).get('accessToken')).toBe(token);
            expect(context.get(authStorageContext).get('accessTokenExpiry')).toBe(exp * 1000);
            expect(context.get(authRequestPolicyContext)).toEqual({ authenticated: true });
        });

        test('makes the token and the context headers the credential source of the request', async () => {
            const token = buildMockAccessToken();

            const { context } = await run(
                GRAPHQL,
                bearer(token, { sfdc_usid: 'usid-1', sfdc_dw_dnt: '1', 'x-other': 'ignored' }),
                { graphql: allowed }
            );

            expect(context.get(scapiAuthenticationContext)).toEqual({
                type: 'bearer',
                token,
                contextHeaders: { sfdc_usid: 'usid-1', sfdc_dw_dnt: '1' },
            });
        });

        test('never takes the session identifier from the client as a context header', async () => {
            const token = buildMockAccessToken();

            const { context } = await run(
                GRAPHQL,
                bearer(token, { sfdc_dwsid: 'must-not-travel', sfdc_shopper_context: 'ctx' }),
                { graphql: allowed }
            );

            expect(context.get(scapiAuthenticationContext)).toEqual({
                type: 'bearer',
                token,
                contextHeaders: { sfdc_shopper_context: 'ctx' },
            });
        });

        test('forwards no context header the client did not send', async () => {
            const { context } = await run(GRAPHQL, bearer(buildMockAccessToken()), { graphql: allowed });

            expect(context.get(scapiAuthenticationContext)).toMatchObject({ type: 'bearer', contextHeaders: {} });
        });

        test('keeps the session as the credential source for a preflight and for a cookie session request', async () => {
            const preflight = await run(GRAPHQL, { method: 'OPTIONS' }, { graphql: allowed });
            const cookies = await run(
                GRAPHQL,
                { method: 'POST', headers: { Cookie: 'cc-nx-g=r' } },
                { graphql: allowed }
            );

            expect(preflight.context.get(scapiAuthenticationContext)).toEqual({ type: 'session' });
            expect(cookies.context.get(scapiAuthenticationContext)).toEqual({ type: 'session' });
        });

        test('a bearer token the guard rejects publishes no credential source', async () => {
            const { context } = await run(GRAPHQL, bearer('garbage'), { graphql: allowed });

            expect(context.get(scapiAuthenticationContext)).toEqual({ type: 'session' });
        });

        test('derives a registered user from the token claims', async () => {
            const token = buildMockAccessToken({ customerId: 'guest-1', rcid: 'registered-1' });

            const { context } = await run(GRAPHQL, bearer(token));

            expect(await context.get(authContext).ref).toMatchObject({
                userType: 'registered',
                customerId: 'registered-1',
            });
        });

        test.each([
            ['not a JWT', 'garbage'],
            ['a token without exp', `h.${btoa(JSON.stringify({ isb: 'gcid:g', sub: 'usid:u' }))}.s`],
            ['a token without usid', buildMockAccessToken({ sub: 'cc-slas::zzrf_001' })],
            ['a token without a customer id', buildMockAccessToken({ isb: 'uido:slas::chid:site' })],
        ])('rejects %s with 401 invalid_token', async (_name, token) => {
            const { response, next } = await run(GRAPHQL, bearer(token));

            expect(await errorOf(response)).toEqual({
                status: 401,
                body: { error: 'invalid_token' },
                contentType: 'application/json',
            });
            expect(next).not.toHaveBeenCalled();
            expect(response.headers.get('Cache-Control')).toBe('no-store');
            expect(response.headers.getSetCookie()).toEqual([]);
            expectGraphqlAudit('invalid-token');
        });

        test('rejects a token that expires at this very moment', async () => {
            vi.useFakeTimers();
            try {
                vi.setSystemTime(1_700_000_000_000);
                const token = buildMockAccessToken({ exp: 1_700_000_000 });

                const { response } = await run(GRAPHQL, bearer(token));

                expect(await response.json()).toEqual({ error: 'token_expired' });
            } finally {
                vi.useRealTimers();
            }
        });

        test('rejects an expired token with 401 token_expired', async () => {
            const token = buildMockAccessToken({ exp: Math.floor(Date.now() / 1000) - 60 });

            const { response, next } = await run(GRAPHQL, bearer(token, { Cookie: 'cc-nx-g=refresh' }));

            expect(await errorOf(response)).toEqual({
                status: 401,
                body: { error: 'token_expired' },
                contentType: 'application/json',
            });
            expect(next).not.toHaveBeenCalled();
            // Tokens expire routinely and every client refreshes them: not an audit event.
            expect(logger.warn).not.toHaveBeenCalled();
        });

        test('a CORS preflight passes through without credentials and with an empty auth state', async () => {
            const { response, next, context } = await run(GRAPHQL, { method: 'OPTIONS' }, { graphql: allowed });

            expect(response.status).toBe(200);
            expect(next).toHaveBeenCalledOnce();
            expect(await context.get(authContext).ref).toBeUndefined();
            expect(context.get(authCacheContext)).toEqual({ ref: undefined });
            expect(context.get(authRequestPolicyContext)).toEqual({ authenticated: true });
        });

        test('ignores a bearer token on a path that only contains the GraphQL path', async () => {
            const { next, context } = await run(
                'https://example.com/a/b/c/api/graphql/x',
                bearer(buildMockAccessToken())
            );

            expect(next).toHaveBeenCalledOnce();
            expect(context.get(authRequestPolicyContext)).toEqual({});
        });

        describe('with cookie sessions allowed', () => {
            test('leaves the Cookie request header and the Set-Cookie response headers alone', async () => {
                const { response, request } = await run(
                    GRAPHQL,
                    { method: 'POST', headers: { Cookie: 'cc-nx-g=refresh' } },
                    { graphql: allowed, next: settingCookies }
                );

                expect(request.headers.get('Cookie')).toBe('cc-nx-g=refresh');
                expect(response.headers.getSetCookie()).toHaveLength(2);
            });

            test('keeps a bearer request cookie-free: no Cookie request header, no Set-Cookie response header', async () => {
                const seen: Array<string | null> = [];
                const { response, request } = await run(
                    GRAPHQL,
                    bearer(buildMockAccessToken(), { Cookie: 'cc-nx-g=refresh' }),
                    {
                        graphql: allowed,
                        next: (req) => {
                            seen.push(req.headers.get('Cookie'));
                            return settingCookies();
                        },
                    }
                );

                expect(seen).toEqual([null]);
                expect(request.headers.has('Cookie')).toBe(false);
                expect(response.headers.getSetCookie()).toEqual([]);
            });

            test('keeps a preflight cookie-free', async () => {
                const { response, request } = await run(
                    GRAPHQL,
                    { method: 'OPTIONS', headers: { Cookie: 'cc-nx-g=refresh' } },
                    { graphql: allowed, next: settingCookies }
                );

                expect(request.headers.has('Cookie')).toBe(false);
                expect(response.headers.getSetCookie()).toEqual([]);
            });

            test('hands cookie requests to the auth middleware with the GraphQL policy', async () => {
                const { next, context } = await run(
                    GRAPHQL,
                    { method: 'POST', headers: { Cookie: 'cc-nx-g=refresh' } },
                    { graphql: allowed }
                );

                expect(next).toHaveBeenCalledOnce();
                const policy = context.get(authRequestPolicyContext);
                expect(policy.authenticated).toBeUndefined();

                const missing = policy.missingSession?.();
                expect(await errorOf(missing as Response)).toEqual({
                    status: 401,
                    body: { error: 'authentication_required' },
                    contentType: 'application/json',
                });
                expectGraphqlAudit('no-credentials');

                const recovered = policy.recovered?.() as Response;
                expect(recovered.status).toBe(401);
                expect(recovered.headers.get('Content-Type')).toBe('application/json');
                expect(recovered.headers.get('x-sfnext-auth-recovery')).toBe('1');
                expect(recovered.headers.get('Cache-Control')).toBe('no-store');
                expect(await recovered.json()).toEqual({
                    errors: [
                        {
                            message: 'Authentication expired. Retry the request.',
                            extensions: { code: 'UNAUTHENTICATED', retryable: true },
                        },
                    ],
                });
            });
        });

        describe('with cookie sessions disallowed', () => {
            const cookieRequest = { method: 'POST', headers: { Cookie: 'cc-at=x; cc-nx-g=refresh' } };

            test.each([
                ['a cookie session', cookieRequest],
                ['no credentials', { method: 'POST' }],
                [
                    'an Authorization header that is not Bearer',
                    { method: 'POST', headers: { Authorization: 'Basic abc' } },
                ],
                ['an empty Bearer token', { method: 'POST', headers: { Authorization: 'Bearer ' } }],
                ['a cookie GET (address bar)', { method: 'GET', headers: { Cookie: 'cc-at=x' } }],
            ])('rejects %s with 401 authentication_required', async (_name, init) => {
                const { response, next } = await run(GRAPHQL, init, { graphql: disallowed });

                expect(await errorOf(response)).toEqual({
                    status: 401,
                    body: { error: 'authentication_required' },
                    contentType: 'application/json',
                });
                expect(response.headers.get('Cache-Control')).toBe('no-store');
                expect(next).not.toHaveBeenCalled();
                expectGraphqlAudit('cookie-sessions-disabled');
            });

            test('rejects a cookie session under the site/locale prefix', async () => {
                const { response } = await run('https://example.com/MarketStreet/en-US/api/graphql', cookieRequest, {
                    graphql: disallowed,
                    prefix: '/:siteId/:localeId',
                });

                expect(response.status).toBe(401);
            });

            test('still authenticates a bearer token, hides the cookies and strips Set-Cookie', async () => {
                const token = buildMockAccessToken({ customerId: 'guest-1', usid: 'usid-1' });
                let seenByDownstream: string | null = 'unset';

                const { response } = await run(GRAPHQL, bearer(token, { Cookie: 'cc-at=x' }), {
                    graphql: disallowed,
                    next: (downstream) => {
                        seenByDownstream = downstream.headers.get('Cookie');
                        return settingCookies();
                    },
                });

                expect(response.status).toBe(200);
                expect(seenByDownstream).toBeNull();
                expect(response.headers.getSetCookie()).toEqual([]);
            });

            test('a CORS preflight passes through, without Set-Cookie', async () => {
                const { response, next, request } = await run(
                    GRAPHQL,
                    { method: 'OPTIONS', headers: { Cookie: 'cc-at=x' } },
                    { graphql: disallowed, next: settingCookies }
                );

                expect(response.status).toBe(200);
                expect(next).toHaveBeenCalledOnce();
                expect(request.headers.get('Cookie')).toBeNull();
                expect(response.headers.getSetCookie()).toEqual([]);
            });

            test('strips Set-Cookie from error responses and from responses the chain throws', async () => {
                const token = buildMockAccessToken();
                const thrown = new Response('boom', { status: 500 });
                thrown.headers.append('Set-Cookie', 'cc-at=x');

                const result = await run(GRAPHQL, bearer(token), {
                    graphql: disallowed,
                    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
                    next: () => Promise.reject(thrown),
                }).catch((error: unknown) => error);

                expect((result as Response).headers.getSetCookie()).toEqual([]);
            });

            test('does not affect page routes: cookies still reach them', async () => {
                const { request, response } = await run(
                    'https://example.com/cart',
                    { headers: { Cookie: 'cc-at=x' } },
                    { graphql: disallowed, next: settingCookies }
                );

                expect(request.headers.get('Cookie')).toBe('cc-at=x');
                expect(response.headers.getSetCookie()).toHaveLength(2);
            });
        });

        describe('cookie session default when security.graphql.allowCookieSessions is unset', () => {
            test.each([
                'production',
                'development',
                'test',
            ])('NODE_ENV=%s answers a cookie session with 401', async (nodeEnv) => {
                vi.stubEnv('NODE_ENV', nodeEnv);

                const { response } = await run(GRAPHQL, { method: 'POST', headers: { Cookie: 'cc-nx-g=x' } });

                expect(response.status).toBe(401);
            });

            test('an explicit true wins over production', async () => {
                vi.stubEnv('NODE_ENV', 'production');

                const { response } = await run(
                    GRAPHQL,
                    { method: 'POST', headers: { Cookie: 'cc-nx-g=x' } },
                    { graphql: allowed }
                );

                expect(response.status).toBe(200);
            });
        });

        describe('when the config is unavailable', () => {
            test('fails closed: cookie sessions are refused', async () => {
                const { response, next } = await run(
                    GRAPHQL,
                    { method: 'POST', headers: { Cookie: 'cc-nx-g=x' } },
                    { config: null, next: settingCookies }
                );

                expect(response.status).toBe(401);
                expect(next).not.toHaveBeenCalled();
            });

            test('still authenticates a bearer token and strips Set-Cookie', async () => {
                const { response } = await run(GRAPHQL, bearer(buildMockAccessToken()), {
                    config: null,
                    next: settingCookies,
                });

                expect(response.status).toBe(200);
                expect(response.headers.getSetCookie()).toEqual([]);
            });

            test.each([
                ['https://example.com/us/en/api/graphql', { method: 'POST', headers: { Cookie: 'cc-nx-g=x' } }, 401],
                [
                    'https://example.com/us/en/api/v1/sessions/login',
                    { method: 'POST', headers: { Origin: 'https://shop.example.com' } },
                    403,
                ],
                ['https://example.com/us/api/graphql', { method: 'POST', headers: { Cookie: 'cc-nx-g=x' } }, 401],
                ['https://example.com/a/b/c/api/graphql', { method: 'POST', headers: { Cookie: 'cc-nx-g=x' } }, 401],
                ['https://example.com/api/graphql', { method: 'POST', headers: { Cookie: 'cc-nx-g=x' } }, 401],
            ])('guards a prefixed path of any depth: %s', async (url, init, status) => {
                const { response, next } = await run(url, init, { config: null, next: settingCookies });

                expect(response.status).toBe(status);
                expect(next).not.toHaveBeenCalled();
            });
        });

        describe('with a configured url prefix', () => {
            const cookieRequest = { method: 'POST', headers: { Cookie: 'cc-nx-g=x' } };

            test.each([
                ['/:siteId', 'https://example.com/api/graphql', false],
                ['/:siteId', 'https://example.com/us/api/graphql', true],
                ['/:siteId', 'https://example.com/us/en/api/graphql', false],
                ['/:siteId/:localeId', 'https://example.com/api/graphql', false],
                ['/:siteId/:localeId', 'https://example.com/us/en/api/graphql', true],
                ['/:siteId/:localeId', 'https://example.com/us/en/fr/api/graphql', false],
                ['/', 'https://example.com/api/graphql', true],
                [null, 'https://example.com/api/graphql', true],
                [null, 'https://example.com/us/api/graphql', false],
                [null, 'https://example.com/us/en/api/graphql', false],
            ])('prefix %s: %s is guarded: %s', async (prefix, url, guarded) => {
                const { response, next } = await run(url, cookieRequest, {
                    prefix,
                    graphql: { allowCookieSessions: false },
                });

                if (guarded) {
                    expect(response.status).toBe(401);
                    expect(next).not.toHaveBeenCalled();
                } else {
                    expect(response.status).toBe(200);
                    expect(next).toHaveBeenCalledOnce();
                }
            });

            // The router serves a route under `:param?` segments with or without them, so the guard covers every depth.
            test.each([
                ['/:siteId/:localeId?', 'https://example.com/api/graphql', false],
                ['/:siteId/:localeId?', 'https://example.com/us/api/graphql', true],
                ['/:siteId/:localeId?', 'https://example.com/us/en/api/graphql', true],
                ['/:siteId/:localeId?', 'https://example.com/us/en/fr/api/graphql', false],
                ['/:siteId?/:localeId?', 'https://example.com/api/graphql', true],
                ['/:siteId?/:localeId?', 'https://example.com/us/api/graphql', true],
                ['/:siteId?/:localeId?', 'https://example.com/us/en/api/graphql', true],
                ['/:siteId?/:localeId?', 'https://example.com/us/en/fr/api/graphql', false],
                ['/shop/:siteId?', 'https://example.com/shop/api/graphql', true],
                ['/shop/:siteId?', 'https://example.com/shop/us/api/graphql', true],
                ['/shop/:siteId?', 'https://example.com/api/graphql', false],
            ])('optional prefix %s: %s is guarded: %s', async (prefix, url, guarded) => {
                const { response, next } = await run(url, cookieRequest, {
                    prefix,
                    graphql: { allowCookieSessions: false },
                });

                expect(response.status).toBe(guarded ? 401 : 200);
                expect(next).toHaveBeenCalledTimes(guarded ? 0 : 1);
            });

            // `url.excludeRoutes` keeps a route out of the prefix, so the router serves it bare.
            test.each([
                [['/api/**'], 'https://example.com/api/graphql', true],
                [['/api/**'], 'https://example.com/us/en/api/graphql', false],
                [['/api/graphql'], 'https://example.com/api/graphql', true],
                [['/resource/**'], 'https://example.com/api/graphql', false],
                [['/resource/**'], 'https://example.com/us/en/api/graphql', true],
            ])('prefix /:siteId/:localeId, excludeRoutes %j: %s is guarded: %s', async (excludeRoutes, url, guarded) => {
                const { response, next } = await run(url, cookieRequest, {
                    prefix: '/:siteId/:localeId',
                    excludeRoutes,
                    graphql: { allowCookieSessions: false },
                });

                expect(response.status).toBe(guarded ? 401 : 200);
                expect(next).toHaveBeenCalledTimes(guarded ? 0 : 1);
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
        });
    });
});

describe('graphiql route', () => {
    const enabled = { allowGraphiql: true };
    const disabled = { allowGraphiql: false };
    const COOKIE_POST = { method: 'POST', headers: { Cookie: 'cc-nx-g=refresh' } };

    afterEach(() => {
        logger.warn.mockClear();
        vi.unstubAllEnvs();
    });

    describe('when security.graphql.allowGraphiql is false', () => {
        test('answers a path below the explorer with 404 as well', async () => {
            const { response, next } = await run(`${GRAPHIQL}/x`, COOKIE_POST, {
                graphql: disabled,
                next: settingCookies,
            });

            expect(response.status).toBe(404);
            expect(next).not.toHaveBeenCalled();
        });

        test.each([
            ['a GET', { headers: { Accept: 'text/html', Cookie: 'cc-nx-g=refresh' } }],
            ['a POST with a cookie', COOKIE_POST],
            ['a POST with a bearer token', bearer(buildMockAccessToken())],
            ['a preflight', { method: 'OPTIONS' }],
        ])('answers %s with 404 and no-store, before authentication', async (_name, init) => {
            const { response, next } = await run(GRAPHIQL, init, { graphql: disabled, next: settingCookies });

            expect(await errorOf(response)).toEqual({
                status: 404,
                body: { error: 'not_found' },
                contentType: 'application/json',
            });
            expect(response.headers.get('Cache-Control')).toBe('no-store');
            expect(next).not.toHaveBeenCalled();
        });

        test('leaves one audit record per denied request, with nothing taken from the request', async () => {
            await run(`${GRAPHIQL}/x`, COOKIE_POST, { graphql: disabled });

            expect(logger.warn).toHaveBeenCalledExactlyOnceWith('[GraphQL] Auth audit', {
                category: 'auth-audit',
                actor: 'anonymous',
                action: 'graphiql-request',
                target: '/api/graphiql',
                timestamp: expect.any(String),
                outcome: 'denied',
                reason: 'graphiql-disabled',
            });
        });
    });

    describe('when security.graphql.allowGraphiql is unset', () => {
        test.each([
            ['development', 200],
            ['production', 404],
            ['staging', 404],
            ['test', 404],
            ['develpment', 404],
            [undefined, 404],
        ])('NODE_ENV=%s answers a cookie session with %i', async (nodeEnv, status) => {
            vi.stubEnv('NODE_ENV', nodeEnv);

            const { response } = await run(GRAPHIQL, COOKIE_POST);

            expect(response.status).toBe(status);
        });

        test.each(['production', 'staging', undefined])('an explicit true wins over NODE_ENV=%s', async (nodeEnv) => {
            vi.stubEnv('NODE_ENV', nodeEnv);

            const { response } = await run(GRAPHIQL, COOKIE_POST, { graphql: enabled });

            expect(response.status).toBe(200);
        });
    });

    test('is 404 when the config cannot be read, whatever the environment', async () => {
        vi.stubEnv('NODE_ENV', 'development');

        const { response, next } = await run(GRAPHIQL, COOKIE_POST, { config: null });

        expect(response.status).toBe(404);
        expect(next).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('app config is unavailable'));
    });

    describe('cookie sessions', () => {
        test('are accepted although allowCookieSessions is false', async () => {
            const { next, request, context } = await run(GRAPHIQL, COOKIE_POST, {
                graphql: { allowGraphiql: true, allowCookieSessions: false },
            });

            expect(next).toHaveBeenCalledOnce();
            expect(request.headers.get('Cookie')).toBe('cc-nx-g=refresh');
            expect(context.get(scapiAuthenticationContext)).toEqual({ type: 'session' });
        });

        test('keep the Set-Cookie headers of the auth middleware, so a recovered session travels', async () => {
            const { response } = await run(GRAPHIQL, COOKIE_POST, { graphql: enabled, next: settingCookies });

            expect(response.headers.getSetCookie()).toHaveLength(2);
        });

        test('get the GraphQL policy: no guest session without a cookie, a retry answer after a recovery', async () => {
            const { context } = await run(GRAPHIQL, COOKIE_POST, { graphql: enabled });

            const policy = context.get(authRequestPolicyContext);
            const missing = policy.missingSession?.() as Response;
            const recovered = policy.recovered?.() as Response;

            expect(await errorOf(missing)).toEqual({
                status: 401,
                body: { error: 'authentication_required' },
                contentType: 'application/json',
            });
            expect(logger.warn).toHaveBeenCalledWith(
                '[GraphQL] Auth audit',
                expect.objectContaining({
                    action: 'graphql-request',
                    target: '/api/graphiql',
                    reason: 'no-credentials',
                })
            );
            expect(recovered.status).toBe(401);
            expect(recovered.headers.get('x-sfnext-auth-recovery')).toBe('1');
        });
    });

    describe('bearer tokens', () => {
        test('authenticate alone: the Cookie header is hidden and Set-Cookie is removed', async () => {
            const token = buildMockAccessToken();

            const { response, request, context } = await run(
                GRAPHIQL,
                { ...bearer(token), headers: { Authorization: `Bearer ${token}`, Cookie: 'cc-nx-g=refresh' } },
                { graphql: enabled, next: settingCookies }
            );

            expect(response.status).toBe(200);
            expect(request.headers.has('Cookie')).toBe(false);
            expect(response.headers.getSetCookie()).toEqual([]);
            expect(context.get(scapiAuthenticationContext)).toMatchObject({ type: 'bearer', token });
        });

        test('an invalid token is a 401 audited against the explorer path', async () => {
            const { response, next } = await run(GRAPHIQL, bearer('not-a-token'), { graphql: enabled });

            expect(await errorOf(response)).toMatchObject({ status: 401, body: { error: 'invalid_token' } });
            expect(next).not.toHaveBeenCalled();
            expect(logger.warn).toHaveBeenCalledWith(
                '[GraphQL] Auth audit',
                expect.objectContaining({ target: '/api/graphiql', reason: 'invalid-token' })
            );
        });
    });

    test('lets a CORS preflight through without cookies', async () => {
        const { response, next, request } = await run(
            GRAPHIQL,
            { method: 'OPTIONS', headers: { Cookie: 'cc-nx-g=refresh' } },
            { graphql: enabled, next: settingCookies }
        );

        expect(next).toHaveBeenCalledOnce();
        expect(request.headers.has('Cookie')).toBe(false);
        expect(response.headers.getSetCookie()).toEqual([]);
    });

    test('names the GraphQL-shaped 503 for maintenance', async () => {
        const { context } = await run(GRAPHIQL, COOKIE_POST, { graphql: enabled });

        const unavailable = context.get(maintenanceResponseContext)?.() as Response;

        expect(await errorOf(unavailable)).toMatchObject({ status: 503, body: { error: 'service_unavailable' } });
    });

    test('does not change how /api/graphql treats the same request', async () => {
        const { response } = await run(GRAPHQL, COOKIE_POST, { graphql: enabled });

        expect(response.status).toBe(401);
    });
});

describe('isGraphiqlAllowed', () => {
    const contextWith = (graphql?: Settings, config = true) => {
        const context = new RouterContextProvider();
        if (config) {
            context.set(appConfigContext, {
                ...structuredClone(mockConfig),
                security: { ...mockConfig.security, graphql },
            });
        }
        return context;
    };

    test.each([
        [{ allowGraphiql: true }, true],
        [{ allowGraphiql: false }, false],
    ])('follows the setting %j', (graphql, expected) => {
        vi.stubEnv('NODE_ENV', 'production');
        expect(isGraphiqlAllowed(contextWith(graphql))).toBe(expected === true);
        vi.unstubAllEnvs();
    });

    test.each([
        ['development', true],
        ['production', false],
        ['staging', false],
        ['test', false],
        ['Development', false],
        ['develpment', false],
        ['', false],
        [undefined, false],
    ])('defaults by NODE_ENV=%s to %s', (nodeEnv, expected) => {
        vi.stubEnv('NODE_ENV', nodeEnv);
        expect(isGraphiqlAllowed(contextWith())).toBe(expected);
        vi.unstubAllEnvs();
    });

    test.each(['staging', undefined])('an explicit allowGraphiql: true answers under NODE_ENV=%s', (nodeEnv) => {
        vi.stubEnv('NODE_ENV', nodeEnv);
        expect(isGraphiqlAllowed(contextWith({ allowGraphiql: true }))).toBe(true);
        vi.unstubAllEnvs();
    });

    test.each([
        'development',
        undefined,
    ])('an explicit allowGraphiql: false stays closed under NODE_ENV=%s', (nodeEnv) => {
        vi.stubEnv('NODE_ENV', nodeEnv);
        expect(isGraphiqlAllowed(contextWith({ allowGraphiql: false }))).toBe(false);
        vi.unstubAllEnvs();
    });

    test('is false when the config cannot be read', () => {
        vi.stubEnv('NODE_ENV', 'development');
        expect(isGraphiqlAllowed(contextWith(undefined, false))).toBe(false);
        vi.unstubAllEnvs();
    });
});

describe('route matching', () => {
    const request = (url: string, authorization?: string) =>
        new Request(url, { headers: authorization === undefined ? {} : { Authorization: authorization } });

    describe('isGraphiqlPageRequest', () => {
        test.each([
            ['GET', 'https://x.test/api/graphiql', true],
            ['GET', 'https://x.test/api/graphiql?foo=bar', true],
            ['GET', 'https://x.test/api/graphiql?query=%7B__typename%7D', false],
            ['GET', 'https://x.test/api/graphiql?query=', false],
            ['POST', 'https://x.test/api/graphiql', false],
            ['HEAD', 'https://x.test/api/graphiql', false],
        ])('%s %s: %s', (method, url, expected) => {
            expect(isGraphiqlPageRequest(new Request(url, { method }))).toBe(expected);
        });
    });

    describe('isGraphiqlRequest', () => {
        const PREFIX = '/:siteId/:localeId';
        const isGraphiql = (url: string, urlConfig?: { prefix?: string; excludeRoutes?: string[] } | null) => {
            const context = new RouterContextProvider();
            if (urlConfig !== null) {
                context.set(appConfigContext, { ...structuredClone(mockConfig), url: { ...urlConfig } });
            }
            return isGraphiqlRequest(request(url), context);
        };

        test.each([
            ['https://x.test/api/graphiql', undefined, true],
            ['https://x.test/api/graphiql/', undefined, true],
            ['https://x.test/api/graphiql/x', undefined, false],
            ['https://x.test/us/en/api/graphiql', undefined, false],
            ['https://x.test/api/graphiqlx', undefined, false],
            ['https://x.test/cart?next=/api/graphiql', undefined, false],
            ['https://x.test/', undefined, false],
            ['https://x.test/api/v1/sessions', undefined, false],
            ['https://x.test/api/graphql', undefined, false],
            ['https://x.test/us/en/api/graphql', { prefix: PREFIX }, false],
            ['https://x.test/API/GRAPHIQL', undefined, true],
            ['https://x.test/api/graphi%71l', undefined, true],
            ['https://x.test/api/graphiql%zz', undefined, false],
            ['https://x.test/api/graphiql/%E0%A4%A', undefined, false],
            ['https://x.test/api/graphiql%E0%A4%A', undefined, false],
            ['https://x.test/api/graphiql%2Fx', undefined, false],
            ['https://x.test/api/graphiql', { prefix: PREFIX }, false],
            ['https://x.test/us/en/api/graphiql', { prefix: PREFIX }, true],
            ['https://x.test/us/en/Api/GraphiQL/', { prefix: PREFIX }, true],
            ['https://x.test/us/en/Api/GraphiQL/x', { prefix: PREFIX }, false],
            ['https://x.test/us/api/graphiql', { prefix: PREFIX }, false],
            ['https://x.test/a/b/c/api/graphiql', { prefix: PREFIX }, false],
            ['https://x.test/us/en/api%2Fgraphiql', { prefix: PREFIX }, false],
            ['https://x.test/us/api/graphiql', { prefix: '/:siteId' }, true],
            ['https://x.test/api/graphiql', { prefix: PREFIX, excludeRoutes: ['/api/graphiql/**'] }, true],
            ['https://x.test/us/en/api/graphiql', { prefix: PREFIX, excludeRoutes: ['/api/graphiql/**'] }, false],
            ['https://x.test/us/en/api/graphiql', { prefix: PREFIX, excludeRoutes: ['/resource/**'] }, true],
            ['https://x.test/api/graphiql', { prefix: '/:siteId/:localeId?' }, false],
            ['https://x.test/us/api/graphiql', { prefix: '/:siteId/:localeId?' }, true],
            ['https://x.test/us/en/api/graphiql', { prefix: '/:siteId/:localeId?' }, true],
            ['https://x.test/api/graphiql', { prefix: '/:siteId?/:localeId?' }, true],
            ['https://x.test/us/api/graphiql/x', { prefix: '/:siteId?/:localeId?' }, false],
            ['https://x.test/api/graphiql', null, true],
            ['https://x.test/us/en/api/graphiql', null, true],
            ['https://x.test/a/b/c/api/graphiql', null, true],
            ['https://x.test/cart', null, false],
        ])('%s with url config %j -> %s', (url, urlConfig, expected) => {
            expect(isGraphiql(url, urlConfig)).toBe(expected);
        });
    });

    describe('isGraphiqlRequest with a base path', () => {
        test.each([
            ['https://x.test/shop/api/graphiql', false],
            ['https://x.test/shop/us/en/api/graphiql', true],
            ['https://x.test/shop/api/graphiqlx', false],
            ['https://x.test/shop/cart', false],
            ['https://x.test/SHOP/us/en/API/GraphiQL', true],
        ])('%s -> %s', (url, expected) => {
            // The base path is read from the environment on the server only.
            vi.stubGlobal('window', undefined);
            vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
            const context = new RouterContextProvider();
            context.set(appConfigContext, { ...structuredClone(mockConfig), url: { prefix: '/:siteId/:localeId' } });

            expect(isGraphiqlRequest(request(url), context)).toBe(expected);
        });

        test('guards the session API and GraphQL under the base path', async () => {
            vi.stubGlobal('window', undefined);
            vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');

            const sessions = await run(
                'https://x.test/shop/us/en/api/v1/sessions/login',
                { method: 'POST', headers: { Origin: 'https://shop.example.com' } },
                { prefix: '/:siteId/:localeId' }
            );
            const graphql = await run(
                'https://x.test/shop/us/en/api/graphql',
                { method: 'POST' },
                { prefix: '/:siteId/:localeId', graphql: { allowCookieSessions: false } }
            );

            expect(sessions.response.status).toBe(403);
            expect(graphql.response.status).toBe(401);
        });
    });
});
