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
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import type { AppConfig } from '@/types/config';
import { ErrorCode } from '@/lib/error-codes';
import { getLogger } from '@/lib/logger.server';
import { maintenanceResponseContext } from '@/lib/maintenance';
import { publishRequestAuth } from '@/middlewares/auth.utils';
import { auditDenied } from '@/lib/auth/bearer-auth.server';
import { nextWithoutSetCookie } from '@/lib/response/headers.server';
import { matchesPath, readPrefixDepthOf, requestPath } from '@/lib/routes/route-match.server';
import { sessionError, sessionGuardContext } from '@/extensions/auth-sessions/lib/headless-session.server';
import routes from '@/extensions/auth-sessions/lib/routes';

/** Run before any middleware that reads or writes cookies, including site context and shopper auth. */
const sessionGuardMiddleware: MiddlewareFunction<Response> = async ({ request, context }, next) => {
    const path = requestPath(request);
    const depth = readPrefixDepthOf(context)(routes.sessions);
    if (!matchesPath(path, routes.sessions, depth)) return next();
    request.headers.delete('Cookie');
    let guest = false;
    let credentials = false;
    try {
        const settings = getConfig<AppConfig>(context).security?.sessions;
        guest = settings?.guest ?? true;
        credentials = settings?.credentials === true;
    } catch {
        // If the configuration is unavailable, do not expose token-issuing endpoints.
    }
    const isGuest = matchesPath(path, routes.sessions, depth, true);
    const isShared = ['/refresh', '/logout'].some((suffix) =>
        matchesPath(path, `${routes.sessions}${suffix}`, depth, true)
    );
    if (!(isGuest ? guest : isShared ? guest || credentials : credentials)) {
        auditDenied(getLogger(context), 'headless-session-request', routes.sessions, 'sessions-disabled');
        return Response.json({ error: 'not_found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    context.set(maintenanceResponseContext, sessionUnavailableResponse);
    const rejection = rejectSessionRequest(request);
    if (rejection) {
        auditDenied(getLogger(context), 'headless-session-request', routes.sessions, rejection.reason);
        return rejection.response;
    }
    publishRequestAuth(context);
    context.set(sessionGuardContext, true);
    return nextWithoutSetCookie(next);
};

export default sessionGuardMiddleware;

/** The response for a session API client whose request met maintenance; see `maintenanceResponseContext`. */
const sessionUnavailableResponse = (): Response => sessionError(ErrorCode.SERVICE_UNAVAILABLE, 'Service unavailable');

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
