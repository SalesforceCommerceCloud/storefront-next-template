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
/** Shared headless authentication operations for session and OAuth endpoints. */
import type { ActionFunctionArgs } from 'react-router';
import { ApiError, AuthTokenInvalidError } from '@/scapi';
import { createActionError, httpStatusForErrorCode } from '@/lib/action-error-helpers.server';
import { ErrorCode } from '@/lib/error-codes';
import { getLogger } from '@/lib/logger.server';
import { logAuthAudit } from '@/lib/auth/audit.server';
import { createApiClients } from '@/lib/api-clients.server';
import { publishRequestAuth } from '@/middlewares/auth.utils';
import { auditDenied, authDataFromAccessToken } from '@/lib/auth/bearer-auth.server';
import { noStore } from '@/lib/response/headers.server';

export function sessionError(code: string, message: string, status = httpStatusForErrorCode(code)): Response {
    return noStore(Response.json({ error: createActionError({ code, message }) }, { status }));
}

type SessionRequestBody = Record<string, unknown>;

/**
 * Every SLAS step of the `/api/v1/sessions*` routes, with the target it acts on and the role it has proven when it
 * succeeds. A route that cannot establish a role itself (it only forwards a token) records `anonymous`.
 */
const AUDITED_STEPS = {
    'guest-session': { target: 'guest-session', successActor: 'guest' },
    login: { target: 'authenticated-session', successActor: 'registered-shopper' },
    refresh: { target: 'authenticated-session', successActor: 'anonymous' },
    logout: { target: 'authenticated-session', successActor: 'anonymous' },
    'passwordless-authorize': { target: 'passwordless-login-code', successActor: 'anonymous' },
    'passwordless-token': { target: 'authenticated-session', successActor: 'registered-shopper' },
    'otp-request': { target: 'email-ownership-code', successActor: 'registered-shopper' },
    'otp-verify': { target: 'email-ownership', successActor: 'registered-shopper' },
    'oauth-login': { target: 'authorization-code', successActor: 'registered-shopper' },
    'oauth-token': { target: 'authenticated-session', successActor: 'registered-shopper' },
    'oauth-refresh': { target: 'authenticated-session', successActor: 'anonymous' },
    'oauth-revoke': { target: 'authenticated-session', successActor: 'anonymous' },
} as const;

/**
 * Runs the SLAS step of a headless session route and records its outcome in the repo's audit
 * format (as the cookie flow does after `completeRegisteredLogin`). The actor is a role, never an identifier: request
 * values (credentials, codes, email) stay out of the log, and the request logger's bindings (correlation ID, client
 * IP) attribute the entry. A failed step has not proven its caller, so its actor is `anonymous`. A failure carries the
 * upstream status, when there is one, and is rethrown.
 */
export async function auditAuthOutcome<T>(
    context: ActionFunctionArgs['context'],
    action: keyof typeof AUDITED_STEPS,
    step: () => Promise<T>
): Promise<T> {
    const { target, successActor } = AUDITED_STEPS[action];
    const logger = getLogger(context);
    let result: T;
    try {
        result = await step();
    } catch (error) {
        logAuthAudit(logger, {
            action,
            target,
            actor: 'anonymous',
            outcome: 'failure',
            ...(error instanceof ApiError ? { status: error.status } : {}),
        });
        throw error;
    }
    logAuthAudit(logger, { action, target, actor: successActor, outcome: 'success' });
    return result;
}

/**
 * Adopts the guest session named by the optional `guestAccessToken` of a sign-in request as the request's session, so
 * the sign-in carries the guest's USID exactly as the cookie flow does. Absent, `null` or empty means "no guest
 * session". The token's claims are not signature-verified, so SCAPI must accept the token before it is adopted: the
 * caller has to hold a genuine, current guest token, which grants access to that guest's basket anyway.
 *
 * @returns whether a guest session was adopted, or the error `Response` for an unusable or rejected token
 */
export async function adoptGuestSession(
    context: ActionFunctionArgs['context'],
    body: SessionRequestBody
): Promise<boolean | Response> {
    const token = body.guestAccessToken;
    if (token === undefined || token === null || token === '') return false;
    const invalid = () => {
        auditDenied(getLogger(context), 'headless-session-request', '/api/v1/sessions', 'invalid-token');
        return sessionError(ErrorCode.INVALID_INPUT, 'guestAccessToken must be the access token of a guest session');
    };
    if (typeof token !== 'string') return invalid();

    const result = authDataFromAccessToken(token);
    if ('error' in result) {
        return result.error === 'token_expired'
            ? sessionError(ErrorCode.NOT_AUTHENTICATED, 'guestAccessToken has expired; refresh it and retry')
            : invalid();
    }
    const { authData } = result;
    if (authData.userType !== 'guest') return invalid();

    publishRequestAuth(context, authData);
    try {
        await createApiClients(context).shopperCustomers.getCustomerBaskets({
            params: { path: { customerId: authData.customerId } },
        });
    } catch (error) {
        // The SCAPI client reports a 401 as AuthTokenInvalidError.
        if (error instanceof AuthTokenInvalidError || (error instanceof ApiError && error.status === 403)) {
            auditDenied(getLogger(context), 'headless-session-request', '/api/v1/sessions', 'guest-token-rejected');
            return sessionError(ErrorCode.NOT_AUTHENTICATED, 'guestAccessToken was rejected');
        }
        throw error;
    }
    return true;
}
