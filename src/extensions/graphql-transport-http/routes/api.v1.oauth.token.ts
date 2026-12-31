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
import { getOAuthSettings } from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';
import { oauthError } from '@/extensions/graphql-transport-http/lib/oauth/responses.server';
import {
    handleAuthorizationCodeGrant,
    handleRefreshTokenGrant,
    readForm,
} from '@/extensions/graphql-transport-http/lib/oauth/token.server';

/**
 * `POST /api/v1/oauth/token`: the OAuth 2.1 token endpoint. `authorization_code` redeems the SLAS code the app got from
 * the authorize flow with its PKCE verifier; `refresh_token` rotates the session's refresh token. Responses are
 * `no-store`; the guard keeps browsers and cookies out (see `graphql-guard.server.ts`).
 */
export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
    if (!getOAuthSettings(context).enabled) return oauthError('invalid_request', 'OAuth is not enabled', 404);
    if (request.method !== 'POST') return oauthError('invalid_request', 'Method not allowed', 405);
    const form = await readForm(request);
    if (!form) return oauthError('invalid_request', 'The request body is malformed or repeats a parameter');

    switch (form.get('grant_type')) {
        case 'authorization_code':
            return handleAuthorizationCodeGrant(context, form);
        case 'refresh_token':
            return handleRefreshTokenGrant(context, form);
        default:
            return oauthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
    }
}

/** The token endpoint only answers `POST`. */
export function loader(): Response {
    return oauthError('invalid_request', 'Method not allowed', 405);
}
