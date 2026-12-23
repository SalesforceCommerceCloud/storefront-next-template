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
import type { RouterContextProvider } from 'react-router';
import { BEARER_CONTEXT_HEADERS, type ScapiAuthentication } from '@/lib/api-clients.server';
import type { Logger } from '@/lib/logger';
import { publishRequestAuth } from '@/middlewares/auth.utils';
import { auditDenied, authDataFromAccessToken } from '@/lib/auth/bearer-auth.server';

/** JSON error responses shared by the GraphQL HTTP and remote executor guards. */
export const errorResponse = (status: number, error: string): Response =>
    new Response(JSON.stringify({ error }), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });

export const notFoundResponse = (): Response => errorResponse(404, 'not_found');

export const authErrorResponse = (error: 'invalid_token' | 'token_expired' | 'authentication_required'): Response =>
    errorResponse(401, error);

/** The context headers a bearer client sends, forwarded to SCAPI as given. */
export function bearerContextHeaders(
    request: Request
): Extract<ScapiAuthentication, { type: 'bearer' }>['contextHeaders'] {
    return Object.fromEntries(
        BEARER_CONTEXT_HEADERS.flatMap((name) => {
            const value = request.headers.get(name);
            return value === null ? [] : [[name, value]];
        })
    );
}

/**
 * Authenticates a request with `Authorization: Bearer <SLAS access token>` instead of cookies, for clients that manage
 * their own token lifecycle. The token is the sole source of truth for the request: no cookie is read or written, and
 * there is no guest login or refresh, because the server never sees the client's refresh token. An invalid or expired
 * token fails the request; the client refreshes it and retries.
 *
 * The claims are decoded, not signature-verified (see {@link authDataFromAccessToken}): nothing downstream may
 * authorize an action from them without a SCAPI round trip.
 *
 * @returns the 401 response for an unusable token, or `null` once the request's auth data is published
 */
export function authenticateBearer(
    context: Readonly<RouterContextProvider>,
    request: Request,
    bearerAccessToken: string,
    logger: Logger,
    audit: { action: Parameters<typeof auditDenied>[1]; target: string }
): Response | null {
    const result = authDataFromAccessToken(bearerAccessToken);
    if ('error' in result) {
        if (result.error === 'token_expired') logger.debug('guard: bearer token expired');
        else auditDenied(logger, audit.action, audit.target, 'invalid-token');
        return authErrorResponse(result.error);
    }
    const { authData } = result;
    // The request's SCAPI calls carry this token and the context headers its client sent, never the session's.
    publishRequestAuth(context, authData, {
        type: 'bearer',
        token: bearerAccessToken,
        contextHeaders: bearerContextHeaders(request),
    });

    logger.debug('guard: bearer token accepted', { userType: authData.userType });
    return null;
}
