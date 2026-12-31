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
import { logAuthAudit } from '@/lib/auth/audit.server';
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
 * Records denied BFF requests as anonymous because the caller's role is unverified.
 * The request logger supplies the client IP and correlation ID. Callers skip expired
 * tokens because clients routinely refresh them.
 */
export function auditDenied(
    logger: Logger,
    action:
        | 'headless-session-request'
        | 'graphql-request'
        | 'graphiql-request'
        | 'executor-request'
        | 'oauth-request'
        | 'oauth-token',
    target: string,
    reason:
        | 'browser-request'
        | 'invalid-origin'
        | 'non-json-content-type'
        | 'non-form-content-type'
        | 'invalid-grant'
        | 'invalid-token'
        | 'guest-token-rejected'
        | 'cookie-sessions-disabled'
        | 'no-credentials'
        | 'graphiql-disabled'
        | 'sessions-disabled'
        | 'invalid-guest-session'
        | 'guest-session-unsupported'
): void {
    logAuthAudit(logger, {
        actor: 'anonymous',
        action,
        target,
        outcome: 'denied',
        reason,
    });
}
