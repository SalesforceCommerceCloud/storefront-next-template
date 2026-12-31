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
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { getLogger } from '@/lib/logger.server';
import {
    oauthError,
    oauthErrorPage,
    oauthHeaders,
} from '@/extensions/graphql-transport-http/lib/oauth/responses.server';
import { guestContextCookie } from '@/extensions/graphql-transport-http/lib/oauth/guest-cookie.server';
import { getGraphqlLogger } from '@/graphql/logger.server';
import { maintenanceResponseContext } from '@/lib/maintenance';
import { authRequestPolicyContext, publishRequestAuth } from '@/middlewares/auth.utils';
import { auditDenied, getBearerAccessToken } from '@/lib/auth/bearer-auth.server';
import {
    authenticateBearer,
    authErrorResponse,
    errorResponse,
    notFoundResponse,
} from '@/extensions/graphql-schema/lib/endpoint-auth.server';
import { nextWithoutSetCookie } from '@/lib/response/headers.server';
import { matchesPath, readPrefixDepthOf, requestPath, type RoutePrefixDepth } from '@/lib/routes/route-match.server';
import routes, { wellKnownRoutes } from '@/extensions/graphql-transport-http/lib/routes';
import type { AppConfig } from '@/types/config';

/**
 * Register it after `appConfigMiddlewareServer` and before the first middleware that reads or writes cookies (sites,
 * site context, auth): it hides the request's `Cookie` header from them and strips their `Set-Cookie` headers. It does
 * not depend on `security.headers`. Per request it:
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
    const path = requestPath(request);
    const oauthRoute = matchedOAuthRoute(path, prefixDepthOf);
    if (oauthRoute) {
        context.set(
            maintenanceResponseContext,
            oauthRoute === 'api' || oauthRoute === 'metadata'
                ? () => oauthError('temporarily_unavailable', 'Service unavailable', 503)
                : () => oauthErrorPage('Service unavailable', 503)
        );
        if (oauthRoute === 'api') {
            const rejection = rejectOAuthApiRequest(request);
            if (rejection) {
                auditDenied(getLogger(context), 'oauth-request', routes.oauth, rejection.reason);
                return rejection.response;
            }
        }
        request.headers.delete('Cookie');
        publishRequestAuth(context);
        if (oauthRoute === 'metadata') return nextWithoutSetCookie(next);
        if (oauthRoute === 'bootstrap' && request.method === 'POST') {
            const response = await next();
            const headers = oauthHeaders(response.headers);
            const params = new URL(request.url).searchParams;
            const state = params.get('state');
            const challenge = params.get('code_challenge');
            const expectedCookie =
                state && challenge && context.get(siteContext)?.site?.id
                    ? await guestContextCookie(context, state, challenge, false)
                    : null;
            const guestCookies = expectedCookie
                ? headers.getSetCookie().filter((cookie) => cookie.startsWith(`${expectedCookie.name}=`))
                : [];
            headers.delete('Set-Cookie');
            for (const cookie of guestCookies) headers.append('Set-Cookie', cookie);
            return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
        }
        const response = await nextWithoutSetCookie(next);
        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: oauthHeaders(response.headers),
        });
    }
    const route = matchedGraphqlRoute(path, prefixDepthOf);
    if (!route) return next();
    context.set(maintenanceResponseContext, graphqlUnavailableResponse);
    const logger = getGraphqlLogger(context);
    if (!configReadable) {
        logger.warn('guard: app config is unavailable, cookie sessions are treated as not allowed');
    }

    // The explorer is off unless the config says otherwise; its own route answers 404 too, this covers a route that
    // exists but must not be reached by anything, credentials included.
    if (route === 'graphiql' && !graphiqlAllowed) {
        auditDenied(logger, 'graphiql-request', routes.graphiql, 'graphiql-disabled');
        return notFoundResponse();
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
        return (
            authenticateBearer(context, request, bearerAccessToken, logger, {
                action: 'graphql-request',
                target: endpoint,
            }) ?? nextWithoutSetCookie(next)
        );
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
            logger.info('guard: token invalidation recovery succeeded, asking the GraphQL client to retry');
            return graphqlRetryResponse();
        },
    });
    return next();
};

export default graphqlGuardMiddleware;

type OAuthRoute = 'metadata' | 'bootstrap' | 'browser' | 'api';

function matchedOAuthRoute(path: string, prefixDepthOf: (routePath: string) => RoutePrefixDepth): OAuthRoute | null {
    if (Object.values(wellKnownRoutes).some((route) => matchesPath(path, route, prefixDepthOf(route), true)))
        return 'metadata';
    if (!matchesPath(path, routes.oauth, prefixDepthOf(routes.oauth))) return null;
    if (matchesPath(path, `${routes.oauth}/bootstrap`, prefixDepthOf(routes.oauth), true)) return 'bootstrap';
    return ['/authorize', '/continue', '/bootstrap-script'].some((suffix) =>
        matchesPath(path, `${routes.oauth}${suffix}`, prefixDepthOf(routes.oauth), true)
    )
        ? 'browser'
        : 'api';
}

const OAUTH_BROWSER_HEADERS = ['Origin', 'Sec-Fetch-Site', 'Sec-Fetch-Dest', 'Sec-Fetch-User'];
function rejectOAuthApiRequest(
    request: Request
): { response: Response; reason: 'browser-request' | 'non-form-content-type' } | null {
    if (OAUTH_BROWSER_HEADERS.some((name) => request.headers.has(name))) {
        return {
            response: oauthError('invalid_request', 'Browser requests are not allowed on this endpoint', 403),
            reason: 'browser-request',
        };
    }
    if (
        request.method === 'POST' &&
        !/^application\/x-www-form-urlencoded\s*(?:;|$)/i.test(request.headers.get('Content-Type') ?? '')
    ) {
        return {
            response: oauthError('invalid_request', 'Content-Type must be application/x-www-form-urlencoded', 415),
            reason: 'non-form-content-type',
        };
    }
    return null;
}

type BffRoute = 'graphql' | 'graphiql';

/**
 * The settings the guard depends on. Unreadable config counts as: any URL prefix, cookie sessions not allowed, so a
 * prefixed route is still guarded.
 */
function readSettings(context: Readonly<RouterContextProvider>): {
    prefixDepthOf: (routePath: string) => RoutePrefixDepth;
    cookieSessionsAllowed: boolean;
    graphiqlAllowed: boolean;
    configReadable: boolean;
} {
    try {
        const config = getConfig<AppConfig>(context);
        return {
            prefixDepthOf: readPrefixDepthOf(context),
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

function matchedGraphqlRoute(path: string, prefixDepthOf: (routePath: string) => RoutePrefixDepth): BffRoute | null {
    if (matchesPath(path, routes.graphql, prefixDepthOf(routes.graphql))) return 'graphql';
    if (matchesPath(path, routes.graphiql, prefixDepthOf(routes.graphiql))) return 'graphiql';
    return null;
}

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

/** The response for a GraphQL client whose request met maintenance; see `maintenanceResponseContext`. */
const graphqlUnavailableResponse = (): Response => errorResponse(503, 'service_unavailable');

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
