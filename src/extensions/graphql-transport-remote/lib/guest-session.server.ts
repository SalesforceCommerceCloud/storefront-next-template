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
import { createContext, type MiddlewareFunction } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { createApiClients } from '@/lib/api-clients.server';
import { getGraphqlLogger } from '@/graphql/logger.server';
import { auditDenied } from '@/lib/auth/bearer-auth.server';
import { errorResponse } from '@/extensions/graphql-schema/lib/endpoint-auth.server';
import { publishRequestAuth } from '@/middlewares/auth.utils';
import { TrackingConsent } from '@/types/tracking-consent';
import routes from '@/extensions/graphql-transport-remote/lib/routes';

/** The signed USID a storefront forwarded in `x-sfnext-graphql-guest-session`; set by the executor guard, verified by the middleware below. */
export const executorGuestSessionContext = createContext<string | null>(null);

/**
 * Authenticates the client-context-token guest an executor request is for. The storefront forwards the signed USID of
 * its `usid` cookie (`v1.<payload>.<signature>`); this middleware verifies the signature with the project's SLAS
 * client and publishes a client-context-token guest session, so the runtime attaches the client context token to the
 * request's SCAPI calls itself. A forged or expired value answers 401. No cookie is read or written.
 *
 * Register it after the site context middleware (the signature is bound to the site) and before the auth middleware.
 * Without a forwarded guest session it does nothing: a bearer request was authenticated by the executor guard.
 *
 * The storefront's tracking consent ('0' accepted, '1' declined) arrives in `sfdc_dw_dnt`.
 *
 * @environment COMMERCE_API_SLAS_SECRET - Required to verify the signature; the same value as the storefront's. Also
 *   requires `auth.clientContextTokenEnabled` in this deployment's configuration.
 */
const executorGuestSessionMiddleware: MiddlewareFunction<Response> = async ({ request, context }, next) => {
    const signedUsid = context.get(executorGuestSessionContext);
    if (!signedUsid) return next();

    const logger = getGraphqlLogger(context);
    if (!getConfig(context).auth?.clientContextTokenEnabled) {
        auditDenied(logger, 'executor-request', routes.executor, 'guest-session-unsupported');
        return errorResponse(401, 'guest_session_unsupported');
    }

    const verified = await createApiClients(context).auth.usid.verify(signedUsid);
    if (!verified.valid) {
        auditDenied(logger, 'executor-request', routes.executor, 'invalid-guest-session');
        return errorResponse(401, 'invalid_guest_session');
    }

    const dnt = request.headers.get('sfdc_dw_dnt');
    const trackingConsent = Object.values<string>(TrackingConsent).includes(dnt ?? '')
        ? (dnt as TrackingConsent)
        : undefined;
    publishRequestAuth(
        context,
        {
            authMode: 'client-context-token',
            userType: 'guest',
            usid: verified.usid,
            usidExpiresAt: verified.expiresAt,
            trackingConsent,
        },
        { type: 'session' }
    );
    logger.debug('Executor: client-context-token guest session accepted');
    return next();
};

export default executorGuestSessionMiddleware;
