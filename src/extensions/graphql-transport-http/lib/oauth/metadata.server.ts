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
import type { RouterContextProvider } from 'react-router';
import { getAppOrigin } from '@/lib/origin';
import { getBasePath } from '@/lib/utils';
import routes from '@/extensions/graphql-transport-http/lib/routes';

/** The scopes advertised and accepted. `offline_access` is accepted and ignored: SLAS always issues a refresh token. */
export const SUPPORTED_SCOPES = ['offline_access'] as const;

/**
 * RFC 8414 authorization server metadata. Public clients only (`none`), PKCE S256 only, and `iss` on every
 * authorization response (RFC 9207). `client_id_metadata_document_supported` advertises URL-form client IDs when
 * `cimd` is on.
 */
export function authorizationServerMetadata(
    context: Readonly<RouterContextProvider>,
    options: { cimd: boolean }
): Record<string, unknown> {
    const origin = `${getAppOrigin(context)}${getBasePath()}`;
    return {
        issuer: origin,
        authorization_endpoint: `${origin}${routes.oauth}/authorize`,
        token_endpoint: `${origin}${routes.oauth}/token`,
        revocation_endpoint: `${origin}${routes.oauth}/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        revocation_endpoint_auth_methods_supported: ['none'],
        scopes_supported: [...SUPPORTED_SCOPES],
        authorization_response_iss_parameter_supported: true,
        ...(options.cimd ? { client_id_metadata_document_supported: true } : {}),
    };
}
