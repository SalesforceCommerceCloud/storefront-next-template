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
/** Shared fixtures for the `/api/v1/sessions*` route and helper tests. */
import { RouterContextProvider } from 'react-router';
import { ApiError, type AuthResponse } from '@/scapi';
import { sessionGuardContext } from '@/extensions/auth-sessions/lib/headless-session.server';
import { publishRequestAuth } from '@/middlewares/auth.utils';

/** A SLAS token response. */
export const slasTokens = {
    access_token: 'access',
    refresh_token: 'refresh-2',
    id_token: 'id',
    expires_in: 1800,
    refresh_token_expires_in: 7776000,
    usid: 'usid',
    customer_id: 'customer',
} as AuthResponse;

/** {@link slasTokens} as the routes send them. */
export const wireTokens = {
    accessToken: 'access',
    refreshToken: 'refresh-2',
    idToken: 'id',
    expiresIn: 1800,
    refreshTokenExpiresIn: 7776000,
    usid: 'usid',
    customerId: 'customer',
};

/**
 * A SLAS error as the SCAPI client throws it: the SLAS body is `{ status_code, message }` (no OAuth `error` field),
 * `body` is the client's normalized `{ type, title, detail }`, and the URL carries a secret, as the logout URL
 * carries the refresh token.
 */
export function slasApiError(status: number, message = 'Invalid Credentials.') {
    return new ApiError({
        status,
        statusText: 'Upstream error',
        headers: new Headers(),
        body: {
            type: 'Unknown Error',
            title: 'Upstream error',
            detail: `The API returned a ${status} error. See rawBody for details.`,
        },
        rawBody: JSON.stringify({ status_code: `${status} UPSTREAM`, message }),
        url: 'https://example.test/oauth2/logout?refresh_token=SECRET',
        method: 'GET',
    });
}

/** An unsigned JWT with the given claims: the routes only decode claims, SLAS and SCAPI verify the signature. */
export const jwt = (claims: Record<string, unknown>) =>
    `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

/** The access token of a registered shopper, as a headless client sends it in `Authorization: Bearer`. */
export const registeredAccessToken = () =>
    jwt({
        exp: Math.floor(Date.now() / 1000) + 1800,
        sub: 'cc-slas::zzrf_001::scid:client::usid:shopper-usid',
        isb: 'uido:ecom::upn:a@b.c::uidn:A B::gcid:g::rcid:registered-customer::chid:site',
    });

/** Request headers carrying {@link registeredAccessToken} as the bearer. */
export const bearerHeaders = () => ({ Authorization: `Bearer ${registeredAccessToken()}` });

/**
 * The arguments of a sessions route action. `body` is sent as is when it is a string, as JSON otherwise. `headers` are
 * added to the JSON content type.
 */
export function routeArgs(body?: unknown, method = 'POST', headers: Record<string, string> = {}) {
    const request = new Request('https://example.com/api/v1/sessions', {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        ...(method !== 'GET' && body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    // The session guard publishes this empty auth state for every sessions request before the route runs.
    const context = new RouterContextProvider();
    publishRequestAuth(context);
    context.set(sessionGuardContext, true);
    return { request, context, params: {} } as never;
}

/** Runs a sessions route action. */
export const invokeRoute = (
    handler: (args: never) => Promise<Response>,
    body?: unknown,
    method = 'POST',
    headers: Record<string, string> = {}
) => handler(routeArgs(body, method, headers));
