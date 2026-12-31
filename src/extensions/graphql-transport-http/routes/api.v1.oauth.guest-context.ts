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
import { authContext } from '@/middlewares/auth.utils';
import { getOAuthSettings, resolveClient } from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';
import { adoptGuestSession } from '@/lib/auth/headless-auth.server';
import { parseAuthorizationRequest } from '@/extensions/graphql-transport-http/lib/oauth/request.server';
import { sealGuestOAuthContext } from '@/extensions/graphql-transport-http/lib/oauth/guest-context.server';
import { oauthError, oauthJson } from '@/extensions/graphql-transport-http/lib/oauth/responses.server';
import { readForm } from '@/extensions/graphql-transport-http/lib/oauth/token.server';
import { getLogger } from '@/lib/logger.server';

/** Verify a guest credential and prepare a protected, short-lived OAuth attempt context. */
export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
    const settings = getOAuthSettings(context);
    if (!settings.enabled) return oauthError('invalid_request', 'OAuth is not enabled', 404);
    if (request.method !== 'POST') return oauthError('invalid_request', 'Method not allowed', 405);
    const form = await readForm(request);
    if (!form) return oauthError('invalid_request', 'The request body is malformed or repeats a parameter');
    const parsed = await parseAuthorizationRequest(form, (clientId) => resolveClient(settings, clientId));
    if ('rejection' in parsed) return oauthError('invalid_request', 'Invalid authorization request');
    const { client, redirectUri, codeChallenge, state } = parsed.request;
    if (!state) return oauthError('invalid_request', 'Authorization state is required');
    const guestAccessToken = form.get('guestAccessToken');
    if (!guestAccessToken) return oauthError('invalid_request', 'Guest access token is required');
    try {
        const adopted = await adoptGuestSession(context, { guestAccessToken });
        if (adopted instanceof Response) {
            return adopted.status === 401
                ? oauthError('invalid_grant', 'Guest session has expired or was rejected', 401)
                : oauthError('invalid_request', 'Invalid guest access token', adopted.status);
        }
        const guest = await context.get(authContext).ref;
        if (!adopted || guest?.userType !== 'guest' || !guest.usid || typeof guest.accessTokenExpiry !== 'number')
            return oauthError('invalid_request', 'Guest session is invalid', 401);
        const guestContext = await sealGuestOAuthContext(
            context,
            {
                usid: guest.usid,
                clientId: client.clientId,
                redirectUri,
                codeChallenge,
                state,
            },
            guest.accessTokenExpiry
        );
        getLogger(context).warn('Auth audit', {
            category: 'auth-audit',
            actor: 'guest-shopper',
            action: 'oauth-guest-context',
            target: 'oauth-guest-context',
            timestamp: new Date().toISOString(),
            outcome: 'success',
        });
        return oauthJson({ guest_context: guestContext });
    } catch {
        return oauthError('server_error', 'Unable to prepare guest sign-in', 500);
    }
}
