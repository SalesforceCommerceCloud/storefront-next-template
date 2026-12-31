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
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { ApiError, type AuthResponse } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { getAppOrigin } from '@/lib/origin';
import { buildUrlFromContext } from '@/lib/url.server';
import { isAbsoluteURL } from '@/lib/utils';
import { refreshAccessToken } from '@/middlewares/auth.server';
import { getLogger } from '@/lib/logger.server';
import { publishRequestAuth } from '@/middlewares/auth.utils';
import { mergeOAuthBasket } from '@/extensions/graphql-transport-http/lib/oauth/basket-merge.server';

import { auditDenied } from '@/lib/auth/bearer-auth.server';
import { auditAuthOutcome } from '@/lib/auth/headless-auth.server';
import {
    resolveClient,
    getOAuthSettings,
    isRegisteredRedirectUri,
} from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';
import {
    isFallbackCode,
    markFallbackCodeUsed,
    openFallbackCode,
    openSlasCode,
} from '@/extensions/graphql-transport-http/lib/oauth/fallback-code.server';
import { isValidCodeVerifier, verifyS256 } from '@/extensions/graphql-transport-http/lib/oauth/pkce.server';
import { oauthError, oauthJson } from '@/extensions/graphql-transport-http/lib/oauth/responses.server';

type Context = ActionFunctionArgs['context'];

/** Form body of an OAuth endpoint (`application/x-www-form-urlencoded`); a repeated parameter is invalid (RFC 6749 §3.2). */
export async function readForm(request: Request): Promise<URLSearchParams | null> {
    const text = await request.text().catch(() => null);
    if (text === null) return null;
    const form = new URLSearchParams(text);
    const names = [...form.keys()];
    return new Set(names).size === names.length ? form : null;
}

/** RFC 6749 §5.1 token response, from a SLAS token response. */
export function toOAuthTokenResponse(tokens: AuthResponse): Record<string, unknown> {
    return {
        access_token: tokens.access_token,
        token_type: 'Bearer',
        expires_in: tokens.expires_in,
        refresh_token: tokens.refresh_token,
        refresh_token_expires_in: tokens.refresh_token_expires_in,
        id_token: tokens.id_token,
        usid: tokens.usid,
        customer_id: tokens.customer_id,
    };
}

/**
 * SLAS refuses a code, verifier or refresh token with 400 or 401 and its body names no OAuth error: both mean the
 * grant is no good. Anything else is ours or SLAS's to fix, so it surfaces as `server_error`.
 */
function mapSlasFailure(error: unknown): Response {
    if (error instanceof ApiError && (error.status === 400 || error.status === 401 || error.status === 403)) {
        return oauthError('invalid_grant', 'The grant is invalid, expired or already used');
    }
    return oauthError('server_error', 'The authorization server could not complete the request', 500);
}

/**
 * The SLAS redirect URIs a code may have been issued for, in the order to try: the default callback (password login) and
 * the social callback. SLAS binds a code to the `redirect_uri` of the request that produced it, and the app only knows
 * its own.
 */
export function slasRedirectUriCandidates(context: Context): Array<string | undefined> {
    const candidates: Array<string | undefined> = [undefined];
    try {
        const callback = getConfig(context).features?.socialLogin?.callbackUri;
        if (callback) {
            candidates.push(
                isAbsoluteURL(callback) ? callback : `${getAppOrigin(context)}${buildUrlFromContext(callback, context)}`
            );
        }
    } catch {
        // No social callback configured: only the default is tried.
    }
    return candidates;
}

/**
 * Redeems a fallback code (a sealed refresh token, issued after a token-only sign-in). Every claim the code carries is
 * re-checked against this request: expiry, client, redirect URI and the PKCE verifier. Then the refresh token is
 * rotated, which gives the app a fresh pair.
 */
async function redeemFallbackCode(
    context: Context,
    clientId: string,
    code: string,
    verifier: string,
    form: URLSearchParams
): Promise<Response> {
    const payload = await openFallbackCode(context, code);
    const invalid = () => {
        auditDenied(getLogger(context), 'oauth-token', 'authenticated-session', 'invalid-grant');
        return oauthError('invalid_grant', 'The grant is invalid, expired or already used');
    };
    if (
        !payload ||
        payload.clientId !== clientId ||
        payload.redirectUri !== (form.get('redirect_uri') ?? '') ||
        !(await verifyS256(verifier, payload.codeChallenge))
    ) {
        return invalid();
    }
    if (!markFallbackCodeUsed(code, payload.exp)) return invalid();
    try {
        const tokens = await auditAuthOutcome(context, 'oauth-token', () =>
            refreshAccessToken(context, payload.refreshToken)
        );
        const response = toOAuthTokenResponse(tokens);
        return oauthJson(
            payload.guestBasket === 'unavailable'
                ? { ...response, basket_id: null, basket_merge_status: 'failed' }
                : response
        );
    } catch (error) {
        getLogger(context).warn('OAuth: fallback code redemption failed', {
            status: error instanceof ApiError ? error.status : undefined,
        });
        return mapSlasFailure(error);
    }
}

/** `grant_type=authorization_code`: redeems the SLAS code the app received, with the app's PKCE verifier. */
export async function handleAuthorizationCodeGrant(context: Context, form: URLSearchParams): Promise<Response> {
    const settings = getOAuthSettings(context);
    const client = await resolveClient(settings, form.get('client_id') ?? '');
    if (!client) return oauthError('invalid_client', 'Unknown client', 401);
    const code = form.get('code') ?? '';
    const verifier = form.get('code_verifier') ?? '';
    if (!code || !isValidCodeVerifier(verifier)) {
        return oauthError('invalid_request', 'code and a valid code_verifier are required');
    }
    if (!isRegisteredRedirectUri(client, form.get('redirect_uri') ?? '')) {
        auditDenied(getLogger(context), 'oauth-token', 'authenticated-session', 'invalid-grant');
        return oauthError('invalid_grant', 'redirect_uri does not match the authorization request');
    }
    if (isFallbackCode(code)) return redeemFallbackCode(context, client.clientId, code, verifier, form);

    const bound = await openSlasCode(context, code);
    if (
        !bound ||
        bound.clientId !== client.clientId ||
        bound.redirectUri !== (form.get('redirect_uri') ?? '') ||
        !(await verifyS256(verifier, bound.codeChallenge))
    ) {
        auditDenied(getLogger(context), 'oauth-token', 'authenticated-session', 'invalid-grant');
        return oauthError('invalid_grant', 'The grant is invalid, expired or already used');
    }
    const clients = createApiClients(context);
    let failure: unknown;
    for (const redirectUri of slasRedirectUriCandidates(context)) {
        try {
            const tokens = await auditAuthOutcome(context, 'oauth-token', () =>
                clients.auth.exchangeAuthorizationCode({
                    code: bound.code,
                    codeVerifier: verifier,
                    redirectUri,
                    usid: bound.usid,
                })
            );
            const response = toOAuthTokenResponse(tokens);
            if (
                bound.guestBasket === 'unavailable' ||
                (bound.guestBasket === 'pending' && tokens.usid !== bound.usid)
            ) {
                return oauthJson({ ...response, basket_id: null, basket_merge_status: 'failed' });
            }
            if (bound.guestBasket === 'pending') {
                try {
                    publishRequestAuth(context, undefined, { type: 'bearer', token: tokens.access_token });
                    const basket = await mergeOAuthBasket(context);
                    return oauthJson({
                        ...response,
                        basket_id: basket?.basketId ?? null,
                        basket_merge_status: basket?.basketId ? 'merged' : 'empty',
                    });
                } catch {
                    getLogger(context).warn('OAuth: basket merge failed after authentication');
                    return oauthJson({ ...response, basket_id: null, basket_merge_status: 'failed' });
                }
            }
            return oauthJson(response);
        } catch (error) {
            failure = error;
            // Only a refusal can mean "wrong redirect URI": try the next candidate for those, stop for anything else.
            if (!(error instanceof ApiError && (error.status === 400 || error.status === 401))) break;
        }
    }
    getLogger(context).warn('OAuth: code redemption failed', {
        status: failure instanceof ApiError ? failure.status : undefined,
    });
    return mapSlasFailure(failure);
}

/** `grant_type=refresh_token`: SLAS rotates the refresh token on every call, so the app must store the new one. */
export async function handleRefreshTokenGrant(context: Context, form: URLSearchParams): Promise<Response> {
    const client = await resolveClient(getOAuthSettings(context), form.get('client_id') ?? '');
    if (!client) return oauthError('invalid_client', 'Unknown client', 401);
    const refreshToken = form.get('refresh_token') ?? '';
    if (!refreshToken) return oauthError('invalid_request', 'refresh_token is required');
    try {
        const tokens = await auditAuthOutcome(context, 'oauth-refresh', () =>
            refreshAccessToken(context, refreshToken)
        );
        return oauthJson(toOAuthTokenResponse(tokens));
    } catch (error) {
        getLogger(context).warn('OAuth: refresh failed', {
            status: error instanceof ApiError ? error.status : undefined,
        });
        return mapSlasFailure(error);
    }
}

/**
 * RFC 7009 revocation of a refresh token: SLAS logout takes an access and a refresh token, so the refresh token is
 * rotated first and the fresh pair is revoked, which ends the whole session. An access token alone cannot be revoked
 * (`unsupported_token_type`); it expires on its own.
 */
export async function handleRevocation(context: Context, form: URLSearchParams): Promise<Response> {
    const client = await resolveClient(getOAuthSettings(context), form.get('client_id') ?? '');
    if (!client) return oauthError('invalid_client', 'Unknown client', 401);
    const token = form.get('token') ?? '';
    if (!token) return oauthError('invalid_request', 'token is required');
    if (form.get('token_type_hint') === 'access_token') {
        return oauthError('unsupported_token_type', 'Only refresh tokens can be revoked');
    }
    try {
        await auditAuthOutcome(context, 'oauth-revoke', async () => {
            const fresh = await refreshAccessToken(context, token);
            await createApiClients(context).auth.logout({
                accessToken: fresh.access_token,
                refreshToken: fresh.refresh_token,
            });
        });
    } catch (error) {
        // RFC 7009 §2.2: an invalid token is not an error for the caller; only a server fault is.
        if (!(error instanceof ApiError && (error.status === 400 || error.status === 401)))
            return mapSlasFailure(error);
    }
    return oauthJson({});
}
