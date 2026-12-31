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
import { getOAuthSettings } from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';
import { authorizationServerMetadata } from '@/extensions/graphql-transport-http/lib/oauth/metadata.server';
import { noStore } from '@/lib/response/headers.server';

/**
 * `GET /.well-known/oauth-authorization-server`: RFC 8414 metadata of the storefront's OAuth server. 404 while
 * `security.oauth` is off. One document per deployment: the default site and locale answer.
 */
export function loader({ context }: LoaderFunctionArgs): Response {
    const settings = getOAuthSettings(context);
    if (!settings.enabled) return new Response('Not found', { status: 404 });
    return noStore(Response.json(authorizationServerMetadata(context, { cimd: settings.cimd.enabled })));
}
