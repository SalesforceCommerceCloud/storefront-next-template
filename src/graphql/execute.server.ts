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
 * Binds the in-process adapter to the GraphQL engine, so loaders and actions run operations through the same
 * schema, validation rules and context as HTTP clients. `@defer` fields arrive as Promises and `@stream` lists as
 * `Streamed` chains.
 */
import type { RouterContextProvider } from 'react-router';
import { createInProcessExecutor } from '@salesforce/storefront-next-runtime/graphql';
import type { GraphqlServices } from './context/types';
import type { GraphqlEngine } from './types';

/** GraphQL errors surface as the first error; aborts and transport failures as an `Error`. */
export function createExecutor(gql: GraphqlEngine) {
    return createInProcessExecutor<Readonly<RouterContextProvider>, GraphqlServices>(gql.engine, {
        createContext: ({ request, context }) => gql.createContext(context, request, 'in-process'),
    });
}

let executor: ReturnType<typeof createExecutor> | undefined;

/** Runs an operation in-process from a loader or action: `execute({ request, context }, { query, variables })`. */
export const execute: ReturnType<typeof createExecutor> = async (args, operation) => {
    // Ordinary storefront routes do not need to initialize the schema or HTTP GraphQL server.
    const { getGraphqlEngine } = await import('./engine.server');
    executor ??= createExecutor(getGraphqlEngine());
    return executor(args, operation);
};
