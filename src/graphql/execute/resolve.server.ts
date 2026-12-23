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
 * Picks the executor `execute` delegates to: the BFF behind `SFNEXT_GRAPHQL_REMOTE_TARGET` when it is set, else the
 * project's own executor module.
 */
import type { GraphqlExecutor } from './types';

/** Loaders of the project's own executor module, keyed by path; empty when the project has no engine. */
type GraphqlOwnExecutorModules = Record<string, () => Promise<{ execute: GraphqlExecutor }>>;

/** The BFF at the configured target, else the first of `ownModules`; throws when the project has neither. */
export async function resolveExecutor(ownModules: GraphqlOwnExecutorModules): Promise<GraphqlExecutor> {
    if (process.env.SFNEXT_GRAPHQL_REMOTE_TARGET) {
        const { createConfiguredRemoteExecutor } = await import('./remote.server');
        return createConfiguredRemoteExecutor();
    }
    const loadOwn: GraphqlOwnExecutorModules[string] | undefined = Object.values(ownModules)[0];
    if (!loadOwn) {
        throw new Error(
            'GraphQL execute has no engine in this project: set SFNEXT_GRAPHQL_REMOTE_TARGET to the BFF executor target.'
        );
    }
    return (await loadOwn()).execute;
}
