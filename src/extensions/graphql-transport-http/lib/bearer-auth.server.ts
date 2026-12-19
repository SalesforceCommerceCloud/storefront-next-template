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
import type { Logger } from '@/lib/logger';
import {
    type AuthStorageData,
    deriveUserTypeFromClaims,
    getCustomerIdFromClaims,
    getSLASAccessTokenClaims,
} from '@/middlewares/auth.utils';

/** Extracts a token only from the exact `Authorization: Bearer <token>` form. */
export const getBearerAccessToken = (request: Request): string | null => {
    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) return null;
    return authorization.slice('Bearer '.length).trim() || null;
};

/**
 * Auth data of a request that carries its own SLAS access token, derived from the token's claims. The claims are
 * decoded, not signature-verified: this only rejects malformed or expired tokens early. SCAPI verifies the token on
 * every call, so nothing may authorize an action from these claims without a SCAPI round trip.
 */
export function authDataFromAccessToken(
    accessToken: string
):
    | { authData: Partial<AuthStorageData> & { usid: string; customerId: string; userType: 'guest' | 'registered' } }
    | { error: 'invalid_token' | 'token_expired' } {
    const claims = getSLASAccessTokenClaims(accessToken);
    const customerId = getCustomerIdFromClaims(claims);
    // SLAS always issues usid (sub) and gcid/rcid (isb) claims, for guest and registered tokens alike.
    if (claims.expiry === null || !claims.usid || !customerId) return { error: 'invalid_token' };
    if (claims.expiry <= Date.now()) return { error: 'token_expired' };
    return {
        authData: {
            accessToken,
            accessTokenExpiry: claims.expiry,
            usid: claims.usid,
            userType: deriveUserTypeFromClaims(claims),
            customerId,
        },
    };
}

/**
 * Records a request the BFF endpoints (`/api/graphql`, `/api/graphiql`, `/api/v1/sessions`) denied, in the repo's audit format. The
 * caller is unauthenticated at this point and token claims are not signature-verified, so the actor is always
 * `anonymous` and nothing from the request is logged; the request's client IP and correlation ID come from the
 * request logger's bindings. `warn` keeps denials visible at the default production log level. Callers do not audit
 * expired tokens: they expire routinely and every client refreshes them.
 */
export function auditDenied(
    logger: Logger,
    action: 'headless-session-request' | 'graphql-request' | 'graphiql-request',
    target: string,
    reason:
        | 'browser-request'
        | 'non-json-content-type'
        | 'invalid-token'
        | 'guest-token-rejected'
        | 'cookie-sessions-disabled'
        | 'no-credentials'
        | 'graphiql-disabled'
): void {
    logger.warn('Auth audit', {
        category: 'auth-audit',
        actor: 'anonymous',
        action,
        target,
        timestamp: new Date().toISOString(),
        outcome: 'denied',
        reason,
    });
}
