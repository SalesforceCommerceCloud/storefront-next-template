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
/** The Yoga plugin that only lets mutations through from an allowed origin and with a JSON body. */
import { getOperationAST, GraphQLError } from 'graphql';
import type { Plugin } from 'graphql-yoga';
import type { GraphqlContext } from '@/graphql/context/types';
import { assertExactOrigins, requestOrigin } from './origins.server';

const JSON_CONTENT_TYPES = ['application/json', 'application/graphql-response+json'];

function rejection(code: string, message: string, status: number) {
    return { errors: [new GraphQLError(message, { extensions: { code, http: { status } } })] };
}

/**
 * Rejects a mutation unless its origin equals the request URL's origin or is one of `allowedOrigins`, and its body is
 * JSON. The origin is the `Origin` header; only when that header is absent is the `Referer`'s origin used. A `null`
 * Origin, an unparsable Referer, or neither header is refused. The operation type comes from the operation the request
 * selects.
 *
 * `allowedOrigins` are exact origins (no wildcard) that may send mutations in addition to the request URL's own, for
 * example the public origin when a proxy changes the origin the server sees. Nothing is allowed by default. This is
 * separate from CORS, which only controls which origins may read responses.
 *
 * A request authenticated by an `Authorization: Bearer` token (the context's `authentication`) is exempt from the origin
 * check: a browser attaches no such header on its own, so the check that guards ambient cookie credentials has nothing
 * to guard. The JSON body requirement still applies.
 */
export function createMutationGuard(allowedOrigins: readonly string[] = []): Plugin {
    assertExactOrigins('createMutationGuard', allowedOrigins);
    return {
        onExecute({ args, setResultAndStopExecution }) {
            if (getOperationAST(args.document, args.operationName)?.operation !== 'mutation') return;
            const { request, authentication } = args.contextValue as unknown as GraphqlContext;
            const origin = requestOrigin(request);
            const permitted =
                origin !== null && (origin === new URL(request.url).origin || allowedOrigins.includes(origin));
            if (authentication.type !== 'bearer' && !permitted) {
                setResultAndStopExecution(
                    rejection('MUTATION_ORIGIN_FORBIDDEN', 'Mutations require a request from an allowed origin.', 403)
                );
                return;
            }
            const mediaType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
            if (!JSON_CONTENT_TYPES.includes(mediaType)) {
                setResultAndStopExecution(
                    rejection('MUTATION_CONTENT_TYPE_UNSUPPORTED', 'Mutations require a JSON request body.', 415)
                );
            }
        },
    };
}
