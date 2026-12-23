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
/** The Yoga plugin that only lets mutations through from an allowed origin and with an allowed body content type. */
import { getOperationAST } from 'graphql';
import type { Plugin } from 'graphql-yoga';
import type { GraphqlContext } from '@/graphql/context/types';
import { DEFAULT_ALLOWED_CONTENT_TYPES } from '../config.server';
import { isAllowedContentType, parseAllowedContentTypes } from './content-type.server';
import { assertExactOrigins, requestOrigin } from './origins.server';
import { rejectOperation } from './rejection.server';

/**
 * Rejects a mutation unless its origin equals the request URL's origin or is one of `allowedOrigins`, and its body has
 * one of the `allowedContentTypes`. The origin is the `Origin` header; only when that header is absent is the `Referer`'s origin used. A `null`
 * Origin, an unparsable Referer, or neither header is refused. The operation type comes from the operation the request
 * selects.
 *
 * `allowedOrigins` are exact origins (no wildcard) that may send mutations in addition to the request URL's own, for
 * example the public origin when a proxy changes the origin the server sees. Nothing is allowed by default. This is
 * separate from CORS, which only controls which origins may read responses.
 *
 * A request authenticated by an `Authorization: Bearer` token (the context's `authentication`) is exempt from the origin
 * check: a browser attaches no such header on its own, so the check that guards ambient cookie credentials has nothing
 * to guard. The content-type requirement still applies.
 *
 * A request that arrived over the `'executor'` transport is exempt as well: the storefront's server sends it, so it has
 * no browser origin. The platform restricts executor access to trusted storefronts.
 *
 * `allowedContentTypes` are exact media types (see `createContentTypeGuard`); `DEFAULT_ALLOWED_CONTENT_TYPES` by default.
 *
 * A rejection writes an audit `warn` line (see `rejectOperation`).
 */
export function createMutationGuard(
    allowedOrigins: readonly string[] = [],
    allowedContentTypes: readonly string[] = DEFAULT_ALLOWED_CONTENT_TYPES
): Plugin {
    assertExactOrigins('createMutationGuard', allowedOrigins);
    const allowedTypes = parseAllowedContentTypes('createMutationGuard', allowedContentTypes);
    return {
        onExecute({ args, setResultAndStopExecution }) {
            if (getOperationAST(args.document, args.operationName)?.operation !== 'mutation') return;
            const context = args.contextValue as unknown as GraphqlContext;
            const { request, authentication, transport } = context;
            const origin = requestOrigin(request);
            const permitted =
                origin !== null && (origin === new URL(request.url).origin || allowedOrigins.includes(origin));
            if (authentication.type !== 'bearer' && transport !== 'executor' && !permitted) {
                setResultAndStopExecution(
                    rejectOperation(
                        context,
                        'MUTATION_ORIGIN_FORBIDDEN',
                        'Mutations require a request from an allowed origin.',
                        403
                    )
                );
                return;
            }
            if (!isAllowedContentType(request.headers.get('content-type'), allowedTypes)) {
                setResultAndStopExecution(
                    rejectOperation(
                        context,
                        'MUTATION_CONTENT_TYPE_UNSUPPORTED',
                        'The content type of the request body is not supported for mutations.',
                        415
                    )
                );
            }
        },
    };
}
