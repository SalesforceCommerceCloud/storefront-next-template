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
/**
 * Test fixture extension: exposes the credential-relevant request headers a resolver sees, and a mutation.
 */
import type { GraphqlContext } from '@/graphql/context/types';

export default {
    Query: {
        betaRequestHeaders: (_root: unknown, _args: unknown, { request }: GraphqlContext) =>
            JSON.stringify({
                cookie: request.headers.get('cookie'),
                authorization: request.headers.get('authorization'),
                origin: request.headers.get('origin'),
            }),
        betaHeader: (_root: unknown, { name }: { name: string }, { request }: GraphqlContext) =>
            request.headers.get(name),
    },
    Mutation: {
        betaTouch: () => true,
    },
};
