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
import { openGuestOAuthContext } from '@/extensions/graphql-transport-http/lib/oauth/guest-context.server';
import { guestContextCookie } from '@/extensions/graphql-transport-http/lib/oauth/guest-cookie.server';
import { createApiClients } from '@/lib/api-clients.server';
import { getAppOrigin } from '@/lib/origin';
import { getBasePath } from '@/lib/utils';
import { buildResourceUrlFromContext } from '@/lib/url.server';
import {
    isFallbackCodeAvailable,
    sealFallbackCode,
    sealSlasCode,
} from '@/extensions/graphql-transport-http/lib/oauth/fallback-code.server';
import { auditAuthOutcome } from '@/lib/auth/headless-auth.server';
import { resolveClient, getOAuthSettings } from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';
import {
    parsePendingReturnUrl,
    toPendingReturnUrl,
    withParams,
    type OAuthAuthorizationRequest,
    type OAuthRequestRejection,
} from '@/extensions/graphql-transport-http/lib/oauth/request.server';
import { oauthErrorPage, oauthRedirect } from '@/extensions/graphql-transport-http/lib/oauth/responses.server';

type Context = ActionFunctionArgs['context'];

/**
 * The issuer identifier of this authorization server: the storefront origin plus the deployment base path, without a
 * trailing slash. It is the `iss` of every authorization response (RFC 9207) and the `issuer` of the metadata.
 *
 * @environment MRT_ENV_BASE_PATH - Optional deployment basename, e.g. `/site-a`.
 */
export const getOAuthIssuer = (context: Context): string => `${getAppOrigin(context)}${getBasePath()}`;

/** The response for a rejected request: an error page when the client cannot be trusted, else a redirect back to it. */
export function rejectionResponse(context: Context, rejection: OAuthRequestRejection): Response {
    if (rejection.kind === 'page') return oauthErrorPage(rejection.description);
    return oauthRedirect(
        withParams(rejection.redirectUri, {
            error: rejection.error,
            error_description: rejection.description,
            state: rejection.state,
            iss: getOAuthIssuer(context),
        })
    );
}

type AuthorizationResult =
    | { code: string; usid?: string }
    | { error: 'access_denied' | 'server_error'; description: string };

/** The URL that hands a successful result (or `access_denied`) back to the app. `iss` is always present. */
export function authorizationUrl(
    context: Context,
    request: OAuthAuthorizationRequest,
    result: AuthorizationResult
): string {
    const base = { state: request.state, iss: getOAuthIssuer(context) };
    return withParams(
        request.redirectUri,
        'code' in result
            ? { ...base, code: result.code, usid: result.usid }
            : { ...base, error: result.error, error_description: result.description }
    );
}

/** {@link authorizationUrl} as a browser redirect. */
export const authorizationResponse = (
    context: Context,
    request: OAuthAuthorizationRequest,
    result: AuthorizationResult
): Response => oauthRedirect(authorizationUrl(context, request, result));

/**
 * What the login page shows for an OAuth request: the app's name and the link that cancels back to it. For an agent
 * (ChatGPT, Claude) the page is also the consent screen, shown before the shopper enters credentials: `agentHost` is
 * the host that will receive the sign-in, and the page says the agent acts as the shopper.
 */
export function oauthBannerData(
    context: Context,
    request: OAuthAuthorizationRequest
): {
    appName: string;
    cancelUrl: string;
    tokenLogin: boolean;
    agentHost: string | null;
} {
    return {
        appName: request.client.name,
        agentHost: request.client.kind === 'agent' ? new URL(request.redirectUri).hostname : null,
        tokenLogin: canFinishWithTokens(),
        cancelUrl: buildResourceUrlFromContext(
            toPendingReturnUrl(request).replace('/authorize?', '/continue?'),
            context
        ),
    };
}

/**
 * The OAuth request a login `returnUrl` carries: `null` when the URL is not an OAuth request, the validated request
 * otherwise, or the rejection when it is one that no longer validates (unknown client, changed redirect URI, OAuth
 * turned off). The request is re-validated against the registry on every call: a `returnUrl` is user-controlled.
 */
export async function readPendingOAuthRequest(
    context: Context,
    returnUrl: string | null | undefined
): ReturnType<typeof parsePendingReturnUrl> {
    const settings = getOAuthSettings(context);
    const pending = await parsePendingReturnUrl(returnUrl, (clientId) => resolveClient(settings, clientId));
    if (pending && !settings.enabled) {
        return { rejection: { kind: 'page', description: 'OAuth is not enabled' } };
    }
    return pending;
}

/**
 * Password login for an OAuth request: asks SLAS for an authorization code bound to the app's PKCE challenge and hands
 * it to the app unredeemed. The storefront session is not touched: no cookie is written, no basket or wishlist merged,
 * and the shopper's web session (if any) stays as it was.
 *
 * @returns the URL to send the shopper to (the app's redirect URI with the code); throws the SLAS error when the credentials are refused
 */
export async function finishOAuthPasswordLogin(
    context: Context,
    request: OAuthAuthorizationRequest,
    credentials: { email: string; password: string },
    browserRequest?: Request
): Promise<string> {
    let guestUsid: string | undefined;
    if (request.guest && request.state && browserRequest) {
        const cookie = await guestContextCookie(
            context,
            request.state,
            request.codeChallenge,
            getAppOrigin(context).startsWith('https://')
        );
        const value: unknown = await cookie.parse(browserRequest.headers.get('Cookie'));
        const guest = typeof value === 'string' ? await openGuestOAuthContext(context, value) : null;
        if (
            guest &&
            guest.clientId === request.client.clientId &&
            guest.redirectUri === request.redirectUri &&
            guest.codeChallenge === request.codeChallenge &&
            guest.state === request.state
        ) {
            guestUsid = guest.usid;
        }
    }
    const { code, usid } = await auditAuthOutcome(context, 'oauth-login', () =>
        createApiClients(context).auth.loginForCode({
            username: credentials.email,
            password: credentials.password,
            codeChallenge: request.codeChallenge,
            ...(guestUsid ? { usid: guestUsid } : {}),
        })
    );
    const guestBasket = request.guest ? (guestUsid && usid === guestUsid ? 'pending' : 'unavailable') : undefined;
    return authorizationUrl(context, request, { code: await sealSlasCode(context, request, code, usid, guestBasket) });
}

/** Whether token-only sign-in (passwordless OTP, magic link, passkey) can complete an OAuth request: needs a private SLAS client. */
export const canFinishWithTokens = (): boolean => isFallbackCodeAvailable();

/**
 * Completes an OAuth request for a mechanism that yields tokens, not a SLAS code (passwordless OTP, magic link, passkey):
 * seals the refresh token as the authorization code. Nothing is written to the storefront session.
 *
 * @returns the URL to send the shopper to (the app's redirect URI with the sealed code)
 * @throws when the SLAS client is public (no secret to seal with)
 */
export async function finishOAuthWithTokens(
    context: Context,
    request: OAuthAuthorizationRequest,
    tokens: { refresh_token: string; usid?: string }
): Promise<string> {
    const code = await sealFallbackCode(context, request, tokens.refresh_token);
    return authorizationUrl(context, request, { code, usid: tokens.usid });
}
