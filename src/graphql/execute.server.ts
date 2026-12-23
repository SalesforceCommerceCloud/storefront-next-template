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
 * `execute` runs an operation from a loader or action: `execute({ request, context }, { query, variables })`.
 * Where it runs is configuration, not code:
 * - `SFNEXT_GRAPHQL_REMOTE_TARGET` set: on the BFF deployment at that target ([remote executor](./execute/remote.server.ts)).
 * - Otherwise in this project, against its own schema.
 *
 * Both variants are loaded on first use, so routes that never run an operation do not load either.
 */
import { resolveExecutor } from './execute/resolve.server';
import type { GraphqlExecutor } from './execute/types';

// The glob matches only while the schema extension keeps `execute/local.server.ts` in the project.
const ownModules = import.meta.glob<{ execute: GraphqlExecutor }>('./execute/local.server.ts');

let instance: Promise<GraphqlExecutor> | undefined;

/** The shared executor, resolved on first use; a failed resolution is not kept. */
function getExecutor(): Promise<GraphqlExecutor> {
    instance ??= resolveExecutor(ownModules).catch((error: unknown) => {
        instance = undefined;
        throw error;
    });
    return instance;
}

/** Runs a typed GraphQL operation from a loader or action, locally or on the configured BFF. */
export const execute: GraphqlExecutor = async (args, operation) => (await getExecutor())(args, operation);
