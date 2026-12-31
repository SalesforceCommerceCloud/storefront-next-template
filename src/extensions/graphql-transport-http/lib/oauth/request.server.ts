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
import routes from '@/extensions/graphql-transport-http/lib/routes';
import {
    findClient,
    isRegisteredRedirectUri,
    type OAuthClient,
} from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';
import { isValidCodeChallenge } from '@/extensions/graphql-transport-http/lib/oauth/pkce.server';
import type { OAuthErrorCode } from '@/extensions/graphql-transport-http/lib/oauth/responses.server';

/** An authorization request that passed every check. Carried in the clear, as a re-validated `returnUrl`. */
export interface OAuthAuthorizationRequest {
    client: OAuthClient;
    redirectUri: string;
    codeChallenge: string;
    state?: string;
    guest?: boolean;
}

/**
 * A rejected request. `page` means the client or redirect URI cannot be trusted, so nothing may redirect to it and an
 * error page is shown. `redirect` means they are trusted: the error goes back to the client's redirect URI.
 */
export type OAuthRequestRejection =
    | { kind: 'page'; description: string }
    | { kind: 'redirect'; redirectUri: string; state?: string; error: OAuthErrorCode; description: string };

/** The registered clients, or a function that resolves a `client_id` (registry first, then a metadata document). */
export type ClientLookup = readonly OAuthClient[] | ((clientId: string) => Promise<OAuthClient | undefined>);

const MAX_STATE_LENGTH = 512;

/**
 * Validates the authorization parameters (RFC 6749 §4.1.1, OAuth 2.1): `client_id` and `redirect_uri` against the
 * registry (exact match), `response_type=code`, a well-formed S256 `code_challenge` (`plain` is refused) and an
 * optional bounded `state`.
 */
export async function parseAuthorizationRequest(
    params: URLSearchParams,
    clients: ClientLookup
): Promise<{ request: OAuthAuthorizationRequest } | { rejection: OAuthRequestRejection }> {
    const names = [...params.keys()];
    if (new Set(names).size !== names.length) {
        return { rejection: { kind: 'page', description: 'The authorization request repeats a parameter' } };
    }
    const clientId = params.get('client_id') ?? '';
    const client = typeof clients === 'function' ? await clients(clientId) : findClient(clients, clientId);
    if (!client) return { rejection: { kind: 'page', description: 'Unknown client' } };
    const redirectUri = params.get('redirect_uri') ?? '';
    if (!isRegisteredRedirectUri(client, redirectUri)) {
        return { rejection: { kind: 'page', description: 'The redirect URI is not registered for this client' } };
    }

    const state = params.get('state') ?? undefined;
    const reject = (error: OAuthErrorCode, description: string) => ({
        rejection: { kind: 'redirect', redirectUri, state, error, description } as const,
    });
    if (state !== undefined && state.length > MAX_STATE_LENGTH) return reject('invalid_request', 'state is too long');
    const guest = params.get('guest');
    if (guest !== null && (guest !== '1' || !state)) return reject('invalid_request', 'Invalid guest context');
    if (params.get('response_type') !== 'code') {
        return reject('unsupported_response_type', 'response_type must be code');
    }
    if (params.get('code_challenge_method') !== 'S256') {
        return reject('invalid_request', 'code_challenge_method must be S256');
    }
    const codeChallenge = params.get('code_challenge') ?? '';
    if (!isValidCodeChallenge(codeChallenge)) return reject('invalid_request', 'code_challenge is missing or invalid');
    return { request: { client, redirectUri, codeChallenge, state, ...(guest ? { guest: true } : {}) } };
}

/** The URL (path and query) that asks the login page to finish an OAuth request: the validated request, in the clear. */
export function toPendingReturnUrl(request: OAuthAuthorizationRequest, extra?: Record<string, string>): string {
    const params = new URLSearchParams({
        response_type: 'code',
        client_id: request.client.clientId,
        redirect_uri: request.redirectUri,
        code_challenge: request.codeChallenge,
        code_challenge_method: 'S256',
        ...extra,
    });
    if (request.state !== undefined) params.set('state', request.state);
    if (request.guest) params.set('guest', '1');
    return `${routes.oauth}/authorize?${params.toString()}`;
}

/**
 * Reads the pending OAuth request out of a login `returnUrl`, or `null` when the URL is not the OAuth authorize path.
 * The request is validated again against the registry: a `returnUrl` is user-controlled.
 */
export async function parsePendingReturnUrl(
    returnUrl: string | null | undefined,
    clients: ClientLookup
): Promise<Awaited<ReturnType<typeof parseAuthorizationRequest>> | null> {
    if (!returnUrl) return null;
    let url: URL;
    try {
        url = new URL(returnUrl, 'http://placeholder.invalid');
    } catch {
        return null;
    }
    if (url.origin !== 'http://placeholder.invalid') return null;
    if (url.pathname.replace(/\/+$/, '') !== `${routes.oauth}/authorize`) return null;
    return parseAuthorizationRequest(url.searchParams, clients);
}

/** Appends parameters to a redirect URI, keeping any query it already has. */
export function withParams(redirectUri: string, params: Record<string, string | undefined>): string {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) url.searchParams.set(key, value);
    }
    return url.toString();
}
