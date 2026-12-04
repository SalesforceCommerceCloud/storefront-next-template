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
import { getSafeReturnUrl } from '@/lib/utils';
import { type MiddlewareFunction, redirect } from 'react-router';
import { createMaintenance, maintenanceResponseContext, maintenanceContext } from '@/lib/maintenance';
import { getLogger } from '@/lib/logger.server';
import { buildUrlFromContext } from '@/lib/url.server';
import { routes } from '@/route-paths';

/**
 * Middleware that initializes the API ready signal in the context.
 * This signal will be resolved by the maintenanceMiddleware when the first
 * successful API call completes.
 */
export const maintenanceMiddleware: MiddlewareFunction<Response> = async ({ context, request, pattern }, next) => {
    const logger = getLogger(context);
    logger.debug('Maintenance: middleware starting');
    const maintenance = createMaintenance();
    context.set(maintenanceContext, maintenance);
    const response = await next();
    const respond = context.get(maintenanceResponseContext);
    let redirectHome = false;

    try {
        const handledCriticalData = await maintenance.promise;
        redirectHome = handledCriticalData && pattern === 'maintenance';
    } catch (e) {
        // 503 Error -> Redirect to maintenance page. API clients cannot follow a redirect to a page; they are
        // given a response below.
        if (e instanceof Response && e.status === 503 && pattern !== 'maintenance' && !respond) {
            logger.info('Maintenance: redirecting to maintenance page');
            // Preserve the `returnPath` and filter out internal/PII parameters
            const url = new URL(request.url);
            url.searchParams.delete('_routes');
            url.searchParams.delete('email');
            const returnPath = `${url.pathname}${url.search}`;
            // oxlint-disable-next-line @typescript-eslint/only-throw-error
            throw redirect(getSafeReturnUrl(`${routes.maintenance}?returnTo=${encodeURIComponent(returnPath)}`));
        }
    }

    // `maintenance.promise` only carries the signal until the first SCAPI response arrives, which a route that awaits
    // its upstream calls has long seen. The request's flag stays.
    if (respond && maintenance.detected) {
        logger.info('Maintenance: responding to API request with 503');
        const unavailable = respond();
        // The replaced response may be an open stream (`@defer`/`@stream`); nothing reads it from here on. A body that
        // is already locked or closed rejects the cancel, which leaves nothing to release.
        response.body?.cancel().catch(() => undefined);
        // Cookies the inner middlewares set (token refresh, consent) are session state: they outlive the replaced response.
        for (const cookie of response.headers.getSetCookie()) unavailable.headers.append('Set-Cookie', cookie);
        return unavailable;
    }

    // Redirect to the initial page, or home, when the maintenance page is refreshed
    // and maintenance mode is not active
    // Only do that when returnTo is set, and not when the page is accessed directly
    if (redirectHome) {
        const url = new URL(request.url);
        const returnTo = url.searchParams.get('returnTo');
        if (returnTo) {
            logger.info('Maintenance: redirecting back from maintenance page', { returnTo });
            // oxlint-disable-next-line @typescript-eslint/only-throw-error -- React Router expects a thrown redirect Response.
            throw redirect(getSafeReturnUrl(returnTo, buildUrlFromContext(routes.home, context)));
        }
    }

    return response;
};
