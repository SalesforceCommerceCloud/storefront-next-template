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

import { noStore } from '@/lib/response/headers.server';

/** Error codes of RFC 6749 §5.2 and §4.1.2.1 the OAuth routes answer with. */
export type OAuthErrorCode =
    | 'invalid_request'
    | 'invalid_client'
    | 'invalid_grant'
    | 'unauthorized_client'
    | 'unsupported_grant_type'
    | 'unsupported_token_type'
    | 'unsupported_response_type'
    | 'invalid_scope'
    | 'access_denied'
    | 'server_error'
    | 'temporarily_unavailable';

/** Headers every OAuth response carries: never cached, and no Referer leaks a code or state to the next page. */
export function oauthHeaders(init?: HeadersInit): Headers {
    const headers = new Headers(init);
    headers.set('Cache-Control', 'no-store');
    headers.set('Pragma', 'no-cache');
    headers.set('Referrer-Policy', 'no-referrer');
    return headers;
}

/** JSON success response of the token and revoke endpoints. */
export function oauthJson(body: unknown, status = 200): Response {
    return noStore(Response.json(body, { status, headers: oauthHeaders() }));
}

/** RFC 6749 JSON error response. The description is fixed text, never an upstream message. */
export function oauthError(error: OAuthErrorCode, description: string, status = 400): Response {
    const headers = oauthHeaders();
    if (status === 401) headers.set('WWW-Authenticate', 'Basic realm="oauth"');
    return noStore(Response.json({ error, error_description: description }, { status, headers }));
}

/** A browser redirect (302) that carries no cache or referrer side effects. */
export function oauthRedirect(location: string): Response {
    return new Response(null, { status: 302, headers: oauthHeaders({ Location: location }) });
}

/**
 * Plain-text error page for a request that cannot be redirected back to its client (unknown client or redirect URI):
 * redirecting would send an attacker's URL a response.
 */
export function oauthErrorPage(description: string, status = 400): Response {
    return new Response(description, {
        status,
        headers: oauthHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
    });
}
