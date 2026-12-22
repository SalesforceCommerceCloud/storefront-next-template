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
 * The GraphiQL explorer server behind `/api/graphiql` (see `routes/api.graphiql.ts`): a second Yoga over the engine and
 * context factory of the storefront (`getGraphqlEngine()`), so it runs the same schema, limits, mutation guard, deadlines,
 * error masking and CORS. This instance differs from `/api/graphql` in three ways: it allows schema introspection, it
 * keeps the "Did you mean" suggestions in validation and variable errors, and it has no persisted-operations allowlist
 * (the route adds the page, see below). It does not serve the GraphiQL IDE itself: Yoga would answer every GET that
 * accepts HTML with the page, even one carrying a `query`, so the route renders the page and leaves operations to this
 * instance.
 */
import { createYoga } from 'graphql-yoga';
import { getGraphqlEngine } from '@/graphql/engine.server';
import { createSharedYogaOptions } from '@/graphql/graphql.server';
import type { GraphqlEngine, GraphqlServerContext } from '@/graphql/types';
import routes from '@/extensions/graphql-transport-http/lib/routes';

/** Creates the explorer Yoga instance over the engine and context factory of `gql`; no second schema is built. */
export function createGraphiqlServer(gql: GraphqlEngine) {
    return createYoga<GraphqlServerContext>({
        ...createSharedYogaOptions(gql, {
            introspection: true,
            endpoint: routes.graphiql,
            hideSuggestions: false,
            capErrors: false,
        }),
        graphiql: false,
    });
}

let instance: ReturnType<typeof createGraphiqlServer> | undefined;

/** The explorer instance over the shared storefront engine, created on first use. */
export function getGraphiqlServer() {
    instance ??= createGraphiqlServer(getGraphqlEngine());
    return instance;
}
