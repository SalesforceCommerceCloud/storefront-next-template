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
import type { ActionFunctionArgs } from 'react-router';
import { ApiError, AuthTokenInvalidError, type AuthResponse } from '@/scapi';
import { createActionError, httpStatusForErrorCode } from '@/lib/action-error-helpers.server';
import { ErrorCode } from '@/lib/error-codes';
import { getLogger } from '@/lib/logger.server';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
import { createApiClients } from '@/lib/api-clients.server';
import { mergeBasket } from '@/lib/api/basket.server';
import { publishRequestAuth } from '@/middlewares/auth.utils';
import {
    auditDenied,
    authDataFromAccessToken,
    getBearerAccessToken,
} from '@/extensions/graphql-transport-http/lib/bearer-auth.server';
import { bffRoutes } from '@/route-paths';

/**
 * Wire shape returned by every `/api/v1/sessions*` route that mints or refreshes a SLAS session
 * (see docs/README-GRAPHQL-AUTH.md in this extension). Values are copied verbatim from the SLAS token response.
 */
export interface SessionTokenResponse {
    accessToken: string;
    refreshToken: string;
    idToken: string;
    expiresIn: number;
    refreshTokenExpiresIn: number;
    usid: string;
    customerId: string;
}

/** Maps a SLAS token response onto the camelCase wire shape sent to headless clients. */
export function toSessionTokenResponse(tokenResponse: AuthResponse): SessionTokenResponse {
    return {
        accessToken: tokenResponse.access_token,
        refreshToken: tokenResponse.refresh_token,
        idToken: tokenResponse.id_token,
        expiresIn: tokenResponse.expires_in,
        refreshTokenExpiresIn: tokenResponse.refresh_token_expires_in,
        usid: tokenResponse.usid,
        customerId: tokenResponse.customer_id,
    };
}

/** Session responses carry credentials or reflect credential state: never cacheable. */
function noStore(response: Response): Response {
    response.headers.set('Cache-Control', 'no-store');
    return response;
}

/** JSON success response. */
export function sessionJson(body: unknown): Response {
    return noStore(Response.json(body));
}

/** Body-less success response. */
export function sessionEmpty(status: 202 | 204): Response {
    return noStore(new Response(null, { status }));
}

/** JSON error response with the `{ error: { code, message } }` shape used by the action routes. */
export function sessionError(code: string, message: string, status = httpStatusForErrorCode(code)): Response {
    return noStore(Response.json({ error: createActionError({ code, message }) }, { status }));
}

/**
 * Builds the JSON error response for a thrown error, mapping the underlying SLAS `ApiError` (when present) onto a
 * real HTTP status code: headless clients branch on status. A `CommerceContextError` carries its own status.
 * A SLAS `400` is a rejected request, so it answers `400 INVALID_INPUT` with a fixed message instead of the upstream
 * text.
 */
export function sessionErrorResponse(error: unknown): Response {
    if (error instanceof ApiError && error.status === 400) {
        return sessionError(ErrorCode.INVALID_INPUT, 'The request was rejected');
    }
    const actionError = createActionError({ error });
    const status = error instanceof CommerceContextError ? error.status : httpStatusForErrorCode(actionError.code);
    return noStore(Response.json({ error: actionError }, { status }));
}

/**
 * Log-safe description of an error. An `ApiError` carries the upstream URL, which for SLAS logout includes the
 * refresh token in its query string, so only the status is kept.
 */
function describeError(error: unknown): Record<string, unknown> {
    if (error instanceof ApiError) return { status: error.status };
    return { name: error instanceof Error ? error.name : typeof error };
}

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
} as const;

/**
 * Runs the SLAS step of a headless session route and records its outcome in the repo's audit
 * format (as the cookie flow does after `completeRegisteredLogin`). The actor is a role, never an identifier: request
 * values (credentials, codes, email) stay out of the log, and the request logger's bindings (correlation ID, client
 * IP) attribute the entry. A failed step has not proven its caller, so its actor is `anonymous`. `warn` keeps outcomes
 * visible at the default production log level. A failure carries the upstream status, when there is one, and is
 * rethrown.
 */
export async function auditAuthOutcome<T>(
    context: ActionFunctionArgs['context'],
    action: keyof typeof AUDITED_STEPS,
    step: () => Promise<T>
): Promise<T> {
    const { target, successActor } = AUDITED_STEPS[action];
    const entry = { category: 'auth-audit', action, target };
    try {
        const result = await step();
        getLogger(context).warn('Auth audit', {
            ...entry,
            actor: successActor,
            timestamp: new Date().toISOString(),
            outcome: 'success',
        });
        return result;
    } catch (error) {
        getLogger(context).warn('Auth audit', {
            ...entry,
            actor: 'anonymous',
            timestamp: new Date().toISOString(),
            outcome: 'failure',
            ...(error instanceof ApiError ? { status: error.status } : {}),
        });
        throw error;
    }
}

export type SessionRequestBody = Record<string, unknown>;

/** Reads a string field, or `''` when absent. `trim` suits identifiers (email, user ID), not secrets. */
export function stringField(body: SessionRequestBody, key: string, trim = false): string {
    const value = body[key];
    if (typeof value !== 'string') return '';
    return trim ? value.trim() : value;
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
        auditDenied(getLogger(context), 'headless-session-request', bffRoutes.sessions, 'invalid-token');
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
            auditDenied(getLogger(context), 'headless-session-request', bffRoutes.sessions, 'guest-token-rejected');
            return sessionError(ErrorCode.NOT_AUTHENTICATED, 'guestAccessToken was rejected');
        }
        throw error;
    }
    return true;
}

/**
 * Adopts the shopper named by the request's `Authorization: Bearer <access token>` header as the request's session,
 * for routes that call SLAS endpoints which require the shopper's token (`otp/request`, `otp/verify`). The token's
 * claims are not signature-verified; SLAS verifies the token on the call that follows.
 *
 * @returns `undefined` when the token was adopted, or the 401 `Response` for a missing, malformed or expired token
 */
export function adoptRequestBearer(context: ActionFunctionArgs['context'], request: Request): Response | undefined {
    const token = getBearerAccessToken(request);
    if (!token) {
        auditDenied(getLogger(context), 'headless-session-request', bffRoutes.sessions, 'no-credentials');
        return sessionError(ErrorCode.NOT_AUTHENTICATED, 'Authorization: Bearer <access token> is required');
    }
    const result = authDataFromAccessToken(token);
    if ('error' in result) {
        if (result.error !== 'token_expired') {
            auditDenied(getLogger(context), 'headless-session-request', bffRoutes.sessions, 'invalid-token');
        }
        return sessionError(
            ErrorCode.NOT_AUTHENTICATED,
            result.error === 'token_expired'
                ? 'The access token has expired; refresh it and retry'
                : 'The access token is not valid'
        );
    }
    publishRequestAuth(context, result.authData);
    return undefined;
}

/**
 * Success response of a sign-in step. With `mergeGuestBasket`, the guest basket is merged into the registered
 * shopper's with the new access token and the response adds `basketId` (null when neither had one). A merge failure
 * fails the request without returning the tokens, so the client repeats the sign-in.
 */
export async function sessionJsonWithBasket(
    context: ActionFunctionArgs['context'],
    tokenResponse: AuthResponse,
    mergeGuestBasket: boolean
): Promise<Response> {
    const session = toSessionTokenResponse(tokenResponse);
    if (!mergeGuestBasket) return sessionJson(session);
    // The new identity belongs to the client, not to a storefront session: its SCAPI calls carry the new token alone.
    publishRequestAuth(context, undefined, { type: 'bearer', token: tokenResponse.access_token });
    const basket = await mergeBasket(context);
    return sessionJson({ ...session, basketId: basket?.basketId ?? null });
}

/**
 * Builds the `action` of a `/api/v1/sessions*` route: POST only, JSON body, `no-store` responses, and failure logs
 * that never contain request values or the upstream URL. `handle` returns the success or validation-error response.
 * `mapError` may turn a thrown error into a specific response before the generic status mapping applies.
 */
export function sessionAction({
    name,
    handle,
    mapError,
    logLevel = 'error',
}: {
    name: string;
    handle: (body: SessionRequestBody, context: ActionFunctionArgs['context'], request: Request) => Promise<Response>;
    mapError?: (error: unknown, context: ActionFunctionArgs['context']) => Response | undefined;
    logLevel?: 'error' | 'warn';
}) {
    return async ({ request, context }: ActionFunctionArgs): Promise<Response> => {
        if (request.method !== 'POST') {
            return sessionError(ErrorCode.METHOD_NOT_ALLOWED, 'Method not allowed');
        }

        const parsed: unknown = await request.json().catch(() => null);
        const body = (parsed !== null && typeof parsed === 'object' ? parsed : {}) as SessionRequestBody;

        try {
            return await handle(body, context, request);
        } catch (error) {
            const mapped = mapError?.(error, context);
            if (mapped) return mapped;
            getLogger(context)[logLevel](`Headless sessions: ${name} failed`, describeError(error));
            return sessionErrorResponse(error);
        }
    };
}
