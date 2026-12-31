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
import type { LoaderFunctionArgs } from 'react-router';
import { buildUrlFromContext } from '@/lib/url.server';
import { routes as appRoutes } from '@/route-paths';
import { getOAuthSettings, resolveClient } from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';
import { isSlasCodeSealingAvailable } from '@/extensions/graphql-transport-http/lib/oauth/fallback-code.server';
import { rejectionResponse } from '@/extensions/graphql-transport-http/lib/oauth/finish-login.server';
import {
    parseAuthorizationRequest,
    toPendingReturnUrl,
} from '@/extensions/graphql-transport-http/lib/oauth/request.server';
import { oauthErrorPage, oauthRedirect } from '@/extensions/graphql-transport-http/lib/oauth/responses.server';

/**
 * `GET /api/v1/oauth/authorize`: the OAuth 2.1 authorization endpoint, opened by the app in a system browser session.
 * It validates the request against `security.oauth.clients` and sends the shopper to the storefront login page,
 * with the validated request as `returnUrl`. The login page finishes the request after sign-in (see
 * `finish-login.server.ts`). Nothing is stored: the request travels in the URL and is validated again at every step.
 */
export async function loader({ request, context }: LoaderFunctionArgs): Promise<Response> {
    const settings = getOAuthSettings(context);
    if (!settings.enabled) return oauthErrorPage('Not found', 404);

    const parsed = await parseAuthorizationRequest(new URL(request.url).searchParams, (clientId) =>
        resolveClient(settings, clientId)
    );
    if ('rejection' in parsed) return rejectionResponse(context, parsed.rejection);
    if (!isSlasCodeSealingAvailable()) {
        return oauthErrorPage(
            'OAuth is not configured: set SFNEXT_OAUTH_CODE_SECRET to at least 32 bytes of random data, or unset it and configure a private SLAS client.',
            500
        );
    }

    const login = buildUrlFromContext(appRoutes.login, context);
    return oauthRedirect(`${login}?${new URLSearchParams({ returnUrl: toPendingReturnUrl(parsed.request) })}`);
}
