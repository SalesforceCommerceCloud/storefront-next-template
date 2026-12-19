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
import { renderGraphiQL } from 'graphql-yoga';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { getGraphiqlServer } from '@/extensions/graphql-transport-http/lib/graphiql.server';
import { isGraphiqlAllowed, isGraphiqlPageRequest } from '@/extensions/graphql-transport-http/lib/graphql-guard.server';
import { noStore } from '@/extensions/graphql-transport-http/lib/no-store.server';

/**
 * GraphiQL explorer for the storefront GraphQL: a GET without a `query` parameter serves the IDE whatever its `Accept`
 * header says, so a CDN or proxy that drops or rewrites `Accept` cannot break the page. Any other request (POST, or a
 * GET carrying a `query`) runs operations, and schema introspection is allowed. The dev server always registers the
 * route; a build registers it only with `SFNEXT_GRAPHIQL=true` (see `route-config.ts` of this extension). It answers
 * only while `security.graphql.allowGraphiql` is true (default: only when `NODE_ENV` is `development`); otherwise it is a 404.
 *
 * The route is absent from the route config in a normal production build, so React Router generates no `+types`
 * module for it; the argument types come from `react-router`.
 *
 * @example
 * GET /api/graphiql
 */
const serve = async ({ request, context }: LoaderFunctionArgs | ActionFunctionArgs): Promise<Response> => {
    if (!isGraphiqlAllowed(context)) return noStore(Response.json({ error: 'not_found' }, { status: 404 }));
    if (isGraphiqlPageRequest(request)) {
        return noStore(new Response(renderGraphiQL({}), { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
    }
    return noStore(await getGraphiqlServer().fetch(request, { routerContext: context }));
};

export const loader = (args: LoaderFunctionArgs): Promise<Response> => serve(args);

export const action = (args: ActionFunctionArgs): Promise<Response> => serve(args);
