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
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import type { createGraphqlServer } from '@/graphql/graphql.server';
import routes from '@/extensions/graphql-transport-http/lib/routes';
import { noStore } from '@/extensions/graphql-transport-http/lib/no-store.server';

let server: ReturnType<typeof createGraphqlServer> | undefined;

/** The HTTP server of the storefront's engine, created on first use. Pass options to `createGraphqlServer` here to customize it, e.g. `persistedOperations`. */
async function getGraphqlServer() {
    const [{ getGraphqlEngine }, { createGraphqlServer }] = await Promise.all([
        import('@/graphql/engine.server'),
        import('@/graphql/graphql.server'),
    ]);
    server ??= createGraphqlServer(getGraphqlEngine(), { endpoint: routes.graphql });
    return server;
}

/**
 * GraphQL endpoint of the storefront. POST carries queries and mutations; GET carries queries. Incremental delivery
 * (`@defer`, `@stream`) is served as server-sent events when the client accepts `text/event-stream`, otherwise as
 * `multipart/mixed`. Mutations require a request from an allowed origin (or a bearer token) with a JSON body.
 *
 * The route has no `+types` import: the extension may be disabled, and React Router generates no `+types` module for a
 * route that is not registered.
 *
 * @example
 * POST /api/graphql
 */
export async function loader({ request, context }: LoaderFunctionArgs): Promise<Response> {
    return noStore(await (await getGraphqlServer()).fetch(request, { routerContext: context }));
}

export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
    return noStore(await (await getGraphqlServer()).fetch(request, { routerContext: context }));
}
