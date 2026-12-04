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
import type { Route } from './+types/api.graphql';
import { getGraphqlServer } from '@/graphql/graphql.server';

/**
 * Marks a response uncacheable: GraphQL responses depend on the shopper's credentials. A `Cache-Control` that already
 * forbids storing is kept. The body is passed through untouched, so event streams keep streaming.
 */
function noStore(response: Response): Response {
    if (/\bno-store\b/i.test(response.headers.get('Cache-Control') ?? '')) return response;
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/**
 * GraphQL endpoint of the storefront. POST carries queries and mutations; GET carries queries. Incremental delivery
 * (`@defer`, `@stream`) is served as server-sent events when the client accepts `text/event-stream`, otherwise as
 * `multipart/mixed`. Mutations require a request from an allowed origin (or a bearer token) with a JSON body.
 *
 * @example
 * POST /api/graphql
 */
export async function loader({ request, context }: Route.LoaderArgs): Promise<Response> {
    return noStore(await getGraphqlServer().fetch(request, { routerContext: context }));
}

export async function action({ request, context }: Route.ActionArgs): Promise<Response> {
    return noStore(await getGraphqlServer().fetch(request, { routerContext: context }));
}
