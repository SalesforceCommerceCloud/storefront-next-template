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
import type { MiddlewareFunction, RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { isExcludedRoute } from '@salesforce/storefront-next-runtime/site-context';
import { BEARER_CONTEXT_HEADERS, type ScapiAuthentication } from '@/lib/api-clients.server';
import { sessionError } from '@/extensions/graphql-transport-http/lib/headless-session.server';
import { ErrorCode } from '@/lib/error-codes';
import { getLogger } from '@/lib/logger.server';
import { maintenanceResponseContext } from '@/lib/maintenance';
import { getBasePath } from '@/lib/utils';
import { authRequestPolicyContext, publishRequestAuth } from '@/middlewares/auth.utils';
import {
    auditDenied,
    authDataFromAccessToken,
    getBearerAccessToken,
} from '@/extensions/graphql-transport-http/lib/bearer-auth.server';
import routes from '@/extensions/graphql-transport-http/lib/routes';
import type { AppConfig } from '@/types/config';

/**
 * Everything the storefront does for its API endpoints, `routes.graphql` (GraphQL), `routes.graphiql` (the
 * GraphiQL explorer over the same engine) and `routes.sessions` (headless session API), lives in this module. Removing the module and its registration in
 * `root.tsx` removes the endpoints' request handling; the auth middleware only keeps the generic hooks it exposes
 * through `authRequestPolicyContext`.
 *
 * Register it after `appConfigMiddlewareServer` and before the first middleware that reads or writes cookies (sites,
 * site context, auth): it hides the request's `Cookie` header from them and strips their `Set-Cookie` headers. It does
 * not depend on `security.headers`. Per request it:
 * - **Session API**: rejects browser requests (see {@link rejectSessionRequest}), hides the `Cookie` request header,
 *   removes every `Set-Cookie` response header, and skips the auth middleware's cookie flow.
 * - **GraphQL, bearer or preflight**: authenticates `Authorization: Bearer <SLAS access token>` alone, hides the `Cookie`
 *   request header, makes the token (with the request's context headers) the credential source of the request's SCAPI
 *   calls (`scapiAuthenticationContext`), and removes every `Set-Cookie` response header, whether or not cookie sessions
 *   are allowed.
 * - **GraphQL, any other request, cookie sessions not allowed**: refused with 401, with the same cookie handling.
 * - **GraphQL, any other request, cookie sessions allowed**: the auth middleware runs its cookie flow, except that a
 *   request without any session cookie gets 401 instead of a guest session.
 * - **GraphiQL**: answered 404 unless `security.graphql.allowGraphiql` is true (see {@link isGraphiqlAllowed}); then it
 *   is handled like GraphQL, except that cookie sessions are always accepted, whatever `allowCookieSessions` says.
 * - **Every request to these endpoints**: names the 503 response the maintenance middleware gives it when SCAPI reports
 *   maintenance ({@link maintenanceResponseContext}), since these clients cannot follow a redirect to the maintenance page.
 *
 * Routes match the way the router matches them: case-insensitive and percent-decoded, under the configured `url.prefix`
 * (`/us/en/api/graphql` for `/:siteId/:localeId`; with or without `/en` for `/:siteId/:localeId?`), or bare when no
 * prefix is configured or `url.excludeRoutes` keeps the route out of it.
 *
 * `/api/graphql` accepts cookie sessions only when `security.graphql.allowCookieSessions` is true (unset: false).
 * `/api/graphiql` answers only when `security.graphql.allowGraphiql` is true (unset: true only when `NODE_ENV` is
 * `development`). If the config cannot be read, cookie sessions on `/api/graphql` and the explorer count as not allowed.
 *
 * @environment NODE_ENV - Optional; any value but `development` (unset included) keeps the explorer off unless the
 *   config sets `allowGraphiql`. Example: `development`.
 * @environment MRT_ENV_BASE_PATH - Optional deployment basename, e.g. `/site-a`; stripped before the route is matched.
 */
const graphqlGuardMiddleware: MiddlewareFunction<Response> = async ({ request, context }, next) => {
    const { prefixDepthOf, cookieSessionsAllowed, graphiqlAllowed, configReadable } = readSettings(context);
    const route = matchedGraphqlRoute(requestPath(request), prefixDepthOf);
    if (!route) return next();
    context.set(
        maintenanceResponseContext,
        route === 'sessions' ? sessionUnavailableResponse : graphqlUnavailableResponse
    );

    const logger = getLogger(context);
    if (!configReadable) {
        logger.warn('GraphQL guard: app config is unavailable, cookie sessions are treated as not allowed');
    }

    // The explorer is off unless the config says otherwise; its own route answers 404 too, this covers a route that
    // exists but must not be reached by anything, credentials included.
    if (route === 'graphiql' && !graphiqlAllowed) {
        auditDenied(logger, 'graphiql-request', routes.graphiql, 'graphiql-disabled');
        return notFoundResponse();
    }

    if (route === 'sessions') {
        const rejection = rejectSessionRequest(request);
        if (rejection) {
            auditDenied(logger, 'headless-session-request', routes.sessions, rejection.reason);
            return rejection.response;
        }
        request.headers.delete('Cookie');
        publishRequestAuth(context);
        return nextWithoutSetCookie(next);
    }

    const endpoint = routes[route];

    // Only a cookie session needs cookies. A bearer request is authenticated by its token alone and a preflight carries
    // no credentials, so neither reads or writes a cookie, whatever the configuration says.
    const isPreflight = request.method === 'OPTIONS';
    const bearerAccessToken = isPreflight ? null : getBearerAccessToken(request);
    if (isPreflight || bearerAccessToken) request.headers.delete('Cookie');

    // A CORS preflight never executes a resolver; the credential check below would fail every cross-origin client
    // before it could attach its token. It passes through to the GraphQL CORS handling.
    if (isPreflight) {
        publishRequestAuth(context);
        return nextWithoutSetCookie(next);
    }

    if (bearerAccessToken) {
        return authenticateBearer(context, request, bearerAccessToken, logger, endpoint) ?? nextWithoutSetCookie(next);
    }

    // Operators can reserve the HTTP endpoint for bearer clients: a request without a bearer token (a browser calling
    // the endpoint directly with its cookie session) is refused before its cookies are parsed. Pages use in-process
    // `execute` and are not affected. The explorer is the browser's tool and always takes cookie sessions.
    if (route === 'graphql' && !cookieSessionsAllowed) {
        auditDenied(logger, 'graphql-request', endpoint, 'cookie-sessions-disabled');
        return authErrorResponse('authentication_required');
    }

    context.set(authRequestPolicyContext, {
        // A request with neither bearer token nor session cookies does not bootstrap a guest session the way a page
        // route does.
        missingSession: () => {
            auditDenied(logger, 'graphql-request', endpoint, 'no-credentials');
            return authErrorResponse('authentication_required');
        },
        // A GraphQL client cannot follow a redirect that replays a POST: it gets a GraphQL-shaped 401 and retries.
        // The recovered session cookies travel on this response.
        recovered: () => {
            logger.info('GraphQL guard: token invalidation recovery succeeded, asking the GraphQL client to retry');
            return graphqlRetryResponse();
        },
    });
    return next();
};

export default graphqlGuardMiddleware;

type BffRoute = 'graphql' | 'graphiql' | 'sessions';

/**
 * The settings the guard depends on. Unreadable config counts as: any URL prefix, cookie sessions not allowed, so a
 * prefixed route is still guarded.
 */
function readSettings(context: Readonly<RouterContextProvider>): {
    prefixDepthOf: (routePath: string) => PrefixDepth;
    cookieSessionsAllowed: boolean;
    graphiqlAllowed: boolean;
    configReadable: boolean;
} {
    try {
        const config = getConfig<AppConfig>(context);
        return {
            // A route that `url.excludeRoutes` keeps out of the prefix is served bare, like the router serves it.
            prefixDepthOf: (routePath) =>
                config.url?.prefix && !isExcludedRoute(routePath, config.url)
                    ? prefixDepthRange(config.url.prefix)
                    : { min: 0, max: 0 },
            cookieSessionsAllowed: config.security?.graphql?.allowCookieSessions ?? false,
            graphiqlAllowed: config.security?.graphql?.allowGraphiql ?? process.env.NODE_ENV === 'development',
            configReadable: true,
        };
    } catch {
        return {
            prefixDepthOf: () => 'any',
            cookieSessionsAllowed: false,
            graphiqlAllowed: false,
            configReadable: false,
        };
    }
}

function matchedGraphqlRoute(path: string, prefixDepthOf: (routePath: string) => PrefixDepth): BffRoute | null {
    if (matchesPath(path, routes.graphql, prefixDepthOf(routes.graphql))) return 'graphql';
    if (matchesPath(path, routes.graphiql, prefixDepthOf(routes.graphiql))) return 'graphiql';
    if (matchesPath(path, routes.sessions, prefixDepthOf(routes.sessions))) return 'sessions';
    return null;
}

/** How many URL prefix segments a route may sit under, or `'any'` when that is unknown. */
type PrefixDepth = { min: number; max: number } | 'any';

/** An optional segment (`:localeId?`) may be left out of the URL, as the router allows. Any `?` counts as optional. */
function prefixDepthRange(prefix: string): PrefixDepth {
    const segments = prefix.split('/').filter(Boolean);
    return { min: segments.filter((segment) => !segment.includes('?')).length, max: segments.length };
}

const routeMatchers = new Map<string, RegExp>();

/**
 * `routePath` under `depth.min` to `depth.max` prefix segments (any number for `'any'`), optionally with a suffix; with
 * `exact`, only the path itself, with or without a trailing slash.
 */
function routeMatcher(routePath: string, depth: PrefixDepth, exact: boolean): RegExp {
    const depthKey = depth === 'any' ? depth : `${depth.min}-${depth.max}`;
    const key = `${exact ? 'exact:' : ''}${depthKey}:${routePath}`;
    let matcher = routeMatchers.get(key);
    if (!matcher) {
        const escaped = routePath.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const prefix = depth === 'any' ? '(?:/[^/]+)*' : `(?:/[^/]+){${depth.min},${depth.max}}`;
        // Case-insensitive like the router's own route matching, which is also what a browser's casing cannot dodge.
        matcher = new RegExp(`^${prefix}${escaped}${exact ? '/?$' : '(?:/|$)'}`, 'i');
        routeMatchers.set(key, matcher);
    }
    return matcher;
}

/** Decodes each path segment the way the router does before it matches routes. Undecodable input stays as is. */
function decodePath(pathname: string): string {
    try {
        return pathname
            .split('/')
            .map((segment) => decodeURIComponent(segment).replaceAll('/', '%2F'))
            .join('/');
    } catch {
        return pathname;
    }
}

/**
 * The path the router matches routes against: decoded, without the deployment base path. Route matching is
 * case-insensitive, so the base path is compared that way too.
 */
function requestPath(request: Request): string {
    const path = decodePath(new URL(request.url).pathname);
    const basePath = getBasePath();
    return basePath && path.toLowerCase().startsWith(`${basePath.toLowerCase()}/`) ? path.slice(basePath.length) : path;
}

const matchesPath = (path: string, routePath: string, prefixDepth: PrefixDepth, exact = false): boolean =>
    routeMatcher(routePath, prefixDepth, exact).test(path);

/**
 * Whether the request is for the GraphiQL page itself, matched the way the guard matches it: after the optional
 * deployment base path, under the prefix `url.prefix` and `url.excludeRoutes` imply (bare by default,
 * `/us/en/api/graphiql` for a route under `/:siteId/:localeId`, with or without `/en` under `/:siteId/:localeId?`),
 * case-insensitive and percent-decoded as for the router. Paths below it are not the page. It does not say whether the
 * explorer answers; see {@link isGraphiqlAllowed}.
 */
export const isGraphiqlRequest = (request: Request, context: Readonly<RouterContextProvider>): boolean =>
    matchesPath(requestPath(request), routes.graphiql, readSettings(context).prefixDepthOf(routes.graphiql), true);

/**
 * Whether the request asks for the GraphiQL IDE page rather than running an operation: a GET without a `query`
 * parameter. Any other request (POST, or a GET carrying a `query`) runs an operation. It says nothing about the path;
 * combine it with {@link isGraphiqlRequest}.
 */
export const isGraphiqlPageRequest = ({ method, url }: Request): boolean =>
    method === 'GET' && !new URL(url).searchParams.has('query');

/**
 * Whether the explorer answers: `security.graphql.allowGraphiql`, which is true only when `NODE_ENV` is `development`
 * when unset. False when the config cannot be read.
 */
export const isGraphiqlAllowed = (context: Readonly<RouterContextProvider>): boolean =>
    readSettings(context).graphiqlAllowed;

const errorResponse = (status: number, error: string): Response =>
    new Response(JSON.stringify({ error }), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });

const notFoundResponse = (): Response => errorResponse(404, 'not_found');

const authErrorResponse = (error: 'invalid_token' | 'token_expired' | 'authentication_required'): Response =>
    errorResponse(401, error);

/** The response for a GraphQL client whose request met maintenance; see `maintenanceResponseContext`. */
const graphqlUnavailableResponse = (): Response => errorResponse(503, 'service_unavailable');

/** The response for a session API client whose request met maintenance; see `maintenanceResponseContext`. */
const sessionUnavailableResponse = (): Response => sessionError(ErrorCode.SERVICE_UNAVAILABLE, 'Service unavailable');

const graphqlRetryResponse = (): Response =>
    new Response(
        JSON.stringify({
            errors: [
                {
                    message: 'Authentication expired. Retry the request.',
                    extensions: { code: 'UNAUTHENTICATED', retryable: true },
                },
            ],
        }),
        {
            status: 401,
            headers: {
                'Content-Type': 'application/json',
                'Cache-Control': 'no-store',
                'x-sfnext-auth-recovery': '1',
            },
        }
    );

const JSON_CONTENT_TYPE = /^application\/(?:[\w.-]+\+)?json\s*(?:;|$)/i;

/**
 * Headers only a browser sets, and a script cannot set. `Sec-Fetch-Mode` is left out on purpose: Node's
 * `fetch` sends it on its own, and a browser request always carries `Sec-Fetch-Site` and `Sec-Fetch-Dest` next to it.
 */
const BROWSER_HEADERS = ['Origin', 'Sec-Fetch-Site', 'Sec-Fetch-Dest', 'Sec-Fetch-User'];

/**
 * The headless session API serves clients without a browser. A request that carries `Origin`, `Sec-Fetch-Site`,
 * `Sec-Fetch-Dest` or `Sec-Fetch-User` (preflights included) comes from a browser, which has no business minting
 * tokens here: 403. A `POST` with a `Content-Type` other than JSON is refused with 415, which also rules out
 * cross-site form posts; a `POST` without any `Content-Type` is served, since the guest session takes no body. A
 * `Cookie` header alone is no reason to reject; it is ignored. The `reason` names the rule for the audit log.
 */
function rejectSessionRequest(
    request: Request
): { response: Response; reason: 'browser-request' | 'non-json-content-type' } | null {
    if (BROWSER_HEADERS.some((name) => request.headers.has(name))) {
        return {
            response: sessionError(ErrorCode.NOT_AUTHORIZED, 'Browser requests are not allowed on this endpoint'),
            reason: 'browser-request',
        };
    }
    const contentType = request.headers.get('Content-Type');
    if (request.method === 'POST' && contentType !== null && !JSON_CONTENT_TYPE.test(contentType)) {
        return {
            response: sessionError(ErrorCode.INVALID_INPUT, 'Content-Type must be application/json', 415),
            reason: 'non-json-content-type',
        };
    }
    return null;
}

/**
 * Authenticates a GraphQL request with `Authorization: Bearer <SLAS access token>` instead of cookies, for clients that
 * manage their own token lifecycle. The token is the sole source of truth for the request: no cookie is read or
 * written, and there is no guest login or refresh, because the server never sees the client's refresh token. An invalid
 * or expired token fails the request; the client refreshes it and retries.
 *
 * The claims are decoded, not signature-verified (see {@link authDataFromAccessToken}): nothing downstream may
 * authorize an action from them without a SCAPI round trip.
 *
 * @returns the 401 response for an unusable token, or `null` once the request's auth data is published
 */
function authenticateBearer(
    context: Readonly<RouterContextProvider>,
    request: Request,
    bearerAccessToken: string,
    logger: ReturnType<typeof getLogger>,
    endpoint: string
): Response | null {
    const result = authDataFromAccessToken(bearerAccessToken);
    if ('error' in result) {
        if (result.error === 'token_expired') logger.debug('GraphQL guard: bearer token expired');
        else auditDenied(logger, 'graphql-request', endpoint, 'invalid-token');
        return authErrorResponse(result.error);
    }
    const { authData } = result;
    // The request's SCAPI calls carry this token and the context headers its client sent, never the session's.
    publishRequestAuth(context, authData, {
        type: 'bearer',
        token: bearerAccessToken,
        contextHeaders: bearerContextHeaders(request),
    });

    logger.debug('GraphQL guard: bearer token accepted', { userType: authData.userType });
    return null;
}

/** The context headers a bearer client sends, forwarded to SCAPI as given. */
function bearerContextHeaders(request: Request): Extract<ScapiAuthentication, { type: 'bearer' }>['contextHeaders'] {
    return Object.fromEntries(
        BEARER_CONTEXT_HEADERS.flatMap((name) => {
            const value = request.headers.get(name);
            return value === null ? [] : [[name, value]];
        })
    );
}

/** Runs the rest of the chain and removes `Set-Cookie` from whatever it answers or throws as a response. */
async function nextWithoutSetCookie(next: () => Promise<Response>): Promise<Response> {
    let response: Response;
    try {
        response = await next();
    } catch (error) {
        // oxlint-disable-next-line @typescript-eslint/only-throw-error
        if (error instanceof Response) throw withoutSetCookie(error);
        throw error;
    }
    return withoutSetCookie(response);
}

/**
 * The response without `Set-Cookie` headers. The body is passed through untouched, so event streams keep streaming.
 * `Response.redirect()` and `fetch()` responses have immutable headers: those are rebuilt around the same body.
 */
function withoutSetCookie(response: Response): Response {
    if (!response.headers.has('Set-Cookie')) return response;
    try {
        response.headers.delete('Set-Cookie');
        return response;
    } catch {
        const headers = new Headers(response.headers);
        headers.delete('Set-Cookie');
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
}
