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
import type { MiddlewareFunction } from 'react-router';
import { getGraphqlLogger } from '@/graphql/logger.server';
import { maintenanceResponseContext } from '@/lib/maintenance';
import { EXECUTOR_GUEST_SESSION_HEADER } from '@/graphql/execute/headers.server';
import { auditDenied, getBearerAccessToken } from '@/lib/auth/bearer-auth.server';
import {
    authenticateBearer,
    authErrorResponse,
    errorResponse,
} from '@/extensions/graphql-schema/lib/endpoint-auth.server';
import { nextWithoutSetCookie } from '@/lib/response/headers.server';
import { matchesPath, readPrefixDepthOf, requestPath } from '@/lib/routes/route-match.server';
import { executorGuestSessionContext } from '@/extensions/graphql-transport-remote/lib/guest-session.server';
import routes from '@/extensions/graphql-transport-remote/lib/routes';

/**
 * The platform must restrict the executor endpoint to trusted storefronts. The guard requires
 * shopper credentials, either a bearer token or, for a client-context-token guest, the
 * signed USID of the guest's session. Per request it:
 * - answers 401 unless `Authorization: Bearer <SLAS access token>` carries a usable token, which then is the credential
 *   source of the request's SCAPI calls (`scapiAuthenticationContext`), or `x-sfnext-graphql-guest-session` carries a
 *   signed USID, which `guest-session.server.ts` verifies once the site is known (a bearer token wins if both are sent);
 * - hides the `Cookie` request header and removes every `Set-Cookie` response header: the storefront writes the
 *   cookies, this endpoint writes none;
 * - names the 503 response the maintenance middleware gives it when SCAPI reports maintenance.
 *
 * Register it after `appConfigMiddlewareServer` and before the first middleware that reads or writes cookies (sites,
 * site context, auth). The route is matched the way the router matches it: case-insensitive and percent-decoded, under
 * the configured `url.prefix`, or bare when `url.excludeRoutes` keeps it out of the prefix.
 */
const executorGuardMiddleware: MiddlewareFunction<Response> = async ({ request, context }, next) => {
    const depthOf = readPrefixDepthOf(context);
    if (!matchesPath(requestPath(request), routes.executor, depthOf(routes.executor))) return next();
    context.set(maintenanceResponseContext, () => errorResponse(503, 'service_unavailable'));

    request.headers.delete('Cookie');
    const logger = getGraphqlLogger(context);

    const bearerAccessToken = getBearerAccessToken(request);
    const guestSession = request.headers.get(EXECUTOR_GUEST_SESSION_HEADER);
    if (!bearerAccessToken && guestSession) {
        context.set(executorGuestSessionContext, guestSession);
        return nextWithoutSetCookie(next);
    }
    if (!bearerAccessToken) {
        auditDenied(logger, 'executor-request', routes.executor, 'no-credentials');
        return authErrorResponse('authentication_required');
    }
    return (
        authenticateBearer(context, request, bearerAccessToken, logger, {
            action: 'executor-request',
            target: routes.executor,
        }) ?? nextWithoutSetCookie(next)
    );
};

export default executorGuardMiddleware;
