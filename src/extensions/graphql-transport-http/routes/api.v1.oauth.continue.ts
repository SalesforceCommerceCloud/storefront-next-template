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
import { getOAuthSettings, resolveClient } from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';
import {
    authorizationResponse,
    rejectionResponse,
} from '@/extensions/graphql-transport-http/lib/oauth/finish-login.server';
import { parseAuthorizationRequest } from '@/extensions/graphql-transport-http/lib/oauth/request.server';
import { oauthErrorPage } from '@/extensions/graphql-transport-http/lib/oauth/responses.server';

/**
 * `GET /api/v1/oauth/continue`: where the login page's "Back to app" link points. It takes the parameters of the
 * pending request, validates them again, and answers the app with `error=access_denied` (RFC 6749 §4.1.2.1).
 */
export async function loader({ request, context }: LoaderFunctionArgs): Promise<Response> {
    const settings = getOAuthSettings(context);
    if (!settings.enabled) return oauthErrorPage('Not found', 404);

    const parsed = await parseAuthorizationRequest(new URL(request.url).searchParams, (clientId) =>
        resolveClient(settings, clientId)
    );
    if ('rejection' in parsed) return rejectionResponse(context, parsed.rejection);
    return authorizationResponse(context, parsed.request, {
        error: 'access_denied',
        description: 'The shopper cancelled the sign-in',
    });
}
