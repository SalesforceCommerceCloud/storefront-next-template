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
/** The Yoga plugin that only lets a request through when its body, if it has one, has an allowed content type. */
import type { Plugin } from 'graphql-yoga';
import type { GraphqlContext } from '@/graphql/context/types';
import { DEFAULT_ALLOWED_CONTENT_TYPES } from '../config.server';
import { isAllowedContentType, parseAllowedContentTypes } from './content-type.server';
import { rejectOperation } from './rejection.server';

/**
 * Refuses an operation whose body has a content type outside `allowedContentTypes` with 415
 * (`CONTENT_TYPE_UNSUPPORTED`), before any resolver runs. The list is exact media types such as `application/json`
 * (case-insensitive, no wildcard, no parameters); it throws when it is empty or holds anything else. The check reads
 * the first entry of the header, as Yoga does.
 *
 * The guard narrows what Yoga reads; it cannot widen it. Yoga reads `application/json`, `application/graphql+json`,
 * `application/graphql` and `application/x-www-form-urlencoded` bodies (multipart is off) and answers any other body
 * type itself with an empty 415 before a plugin runs, so listing another type here does not make Yoga accept it. A
 * document that fails to parse or validate is answered with its own errors before this guard runs. Register it after
 * `createMutationGuard`, which answers a mutation first with its own `MUTATION_CONTENT_TYPE_UNSUPPORTED`.
 *
 * Why narrow to JSON by default: a form-encoded body is a request a browser sends cross-site without a preflight, so a
 * page on any origin could make a signed-in visitor's browser run queries with their cookies; a JSON body needs a
 * preflight, which the CORS policy answers. A GET carries no body and is left alone; Yoga already answers a mutation
 * by GET with 405. A GET query stays supported: it is a simple cross-site request too, so a custom query with side
 * effects is reachable that way. See "Request methods and content types" in docs/README-GRAPHQL-SECURITY.md.
 *
 * A rejection writes an audit `warn` line (see `rejectOperation`).
 *
 * @param allowedContentTypes - the media types a body may have; `DEFAULT_ALLOWED_CONTENT_TYPES` by default
 */
export function createContentTypeGuard(allowedContentTypes: readonly string[] = DEFAULT_ALLOWED_CONTENT_TYPES): Plugin {
    const allowed = parseAllowedContentTypes('createContentTypeGuard', allowedContentTypes);
    return {
        onExecute({ args, setResultAndStopExecution }) {
            const context = args.contextValue as unknown as GraphqlContext;
            const { request } = context;
            if (request.method === 'GET' || isAllowedContentType(request.headers.get('content-type'), allowed)) return;
            setResultAndStopExecution(
                rejectOperation(
                    context,
                    'CONTENT_TYPE_UNSUPPORTED',
                    'The content type of the request body is not supported.',
                    415
                )
            );
        },
    };
}
