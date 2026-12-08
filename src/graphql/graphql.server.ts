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
 * The storefront's GraphQL server: the Yoga HTTP adapter (`createGraphqlServer`) and the storefront instance
 * (`getGraphqlServer`) that the endpoint route and the in-process `execute` (see `execute.server.ts`) share, over one engine. All defaults live in `config.server.ts`: queries are limited
 * in depth, aliases and fields (`DEFAULT_GRAPHQL_RULES`), mutations get the rules of `createMutationRules`, and one request
 * makes at most 25 upstream calls and logs one line (`DEFAULT_OPERATION_MIDDLEWARE`). Customize the instance by passing
 * options to `createGraphqlServer` in `getGraphqlServer()`, e.g. `rules`, `middleware` (operation and field, e.g.
 * `createOperationDeadline`) or `persistedOperations`.
 * Extensions (extra SDL and resolvers) are listed in `schema/extensions/index.server.ts`.
 *
 * The adapter is a Yoga instance over the engine from `@salesforce/storefront-next-runtime/graphql`. Yoga's own settings
 * (request body limit, extra request params, request id, logging, ...) are not options; change them in the `createYoga`
 * call. Multipart request parsing is off. Defer/stream transport and error masking are always on; GraphiQL and
 * introspection are on outside production and off in production. CORS is off until `DEFAULT_CORS_ALLOWED_ORIGINS`
 * lists origins. Request and response headers are allowlisted by `DEFAULT_ALLOWED_REQUEST_HEADERS` and `DEFAULT_ALLOWED_RESPONSE_HEADERS`.
 * Mutations run only from an allowed origin (the request's own origin plus `DEFAULT_MUTATION_ALLOWED_ORIGINS`) or with a bearer token, and with a JSON body.
 * Persisted operations and field middleware are absent unless their option is given.
 * SCAPI calls authenticate through the router context, or, for a request with an
 * `Authorization: Bearer` header, with that token alone. The resolver context carries the SCAPI clients, the
 * authentication, the session, the loaders, the site context (site, locale, currency), a credential-free `request`,
 * and the `signal` and `abort` of the operation; it carries neither credentials nor the `routerContext`. The GraphQL guard only decodes that token and rejects
 * malformed or expired ones; it does not verify the signature. SCAPI verifies it on every call, so a resolver must not
 * authorize anything from the session's claims without a SCAPI round trip.
 *
 * Removing the GraphQL feature deletes `src/graphql/` and its docs, and deletes or reverts these:
 * - `bffRoutes.graphql` in `src/route-paths.ts`
 * - in `src/lib/api-clients.server.ts`: `BEARER_CONTEXT_HEADERS`, the `contextHeaders` member of `ScapiAuthentication` with
 *   its forwarding in the bearer branch, the `signal` option and the `stats` member with its `count` fetch layer. Keep the
 *   rest of `ScapiAuthentication`, `scapiAuthenticationContext` and the `authentication` parameter of `publishRequestAuth`
 *   in `src/middlewares/auth.utils.ts`: the headless session API publishes a bearer source too
 * - the `BEARER_CONTEXT_HEADERS` mock entry in `src/middlewares/auth.server.test.ts` and the `contextHeaders` fixtures and
 *   assertions in `src/lib/api-clients.server.test.ts` and `src/lib/api-clients.authorization.integration.test.ts`
 * - `src/lib/api-clients.stats.server.ts`, its test and its integration test
 * - `src/middlewares/graphql-guard.server.ts`: the GraphQL route match, its preflight, bearer and cookie-session
 *   branches, `bearerContextHeaders` with the `contextHeaders` it publishes and its `@/lib/api-clients.server` import,
 *   `graphqlUnavailableResponse` (collapse the route-based choice of the maintenance response to
 *   `sessionUnavailableResponse`) and the `missingSession` and `recovered` hooks. Keep the
 *   module, it also guards the headless session API; delete it, its test and its registration in `src/root.tsx` only
 *   together with the session routes
 * - the `signal` option of `loginRegisteredUser` in `src/middlewares/auth.server.ts`
 * - `src/routes/api.graphql.ts` and `'/api/graphql/**'` in `url.excludeRoutes` in `config.server.ts`
 * - `vite-plugins/graphql-operations.ts`, its two tests and the `graphql` option in `vite-plugins/storefront-next.ts` (with its assertion in `vite-plugins/storefront-next.test.ts`)
 * - the GraphiQL branch (`isGraphqlRequest`) in `src/middlewares/security-headers.server.ts` and its test, and the export in the guard
 * - the GraphQL entries in `.oxlintrc.json` and `biome.json` ignores
 * - the GraphQL inline deps and coverage thresholds in `vitest.config.ts`
 * - the `schema.draft.graphql` and `schema.exceptions.json` entries in `.gitignore`
 * - the GraphQL dependencies and the `graphql:generate` and `graphql:check` scripts in `package.json`, and `pnpm graphql:generate &&` in
 *   the `typecheck` scripts that run `tsc`
 * - `scripts/generate-graphql-fixtures.mjs`
 * - the `'api.graphql'` entry in the allowlist of `scripts/a11yScanCoverage.js`
 *
 * Environment variables:
 * - `NODE_ENV` (optional, e.g. `production`): when it is `production`, schema introspection is rejected and GraphiQL is
 *   off. Any other value leaves both on. To change that, edit the `isProd` checks in `createGraphqlServer`.
 */
import { usePersistedOperations as persistedOperationsPlugin } from '@graphql-yoga/plugin-persisted-operations';
import { createEngine } from '@salesforce/storefront-next-runtime/graphql';
import { createYoga } from 'graphql-yoga';
import { createApiClients } from '@/lib/api-clients.server';
import { scapiAuthenticationContext } from '@/middlewares/auth.utils';
import { bffRoutes } from '@/route-paths';
import {
    DEFAULT_ALLOWED_REQUEST_HEADERS,
    DEFAULT_ALLOWED_RESPONSE_HEADERS,
    DEFAULT_CORS_ALLOWED_ORIGINS,
    DEFAULT_GRAPHQL_RULES,
    DEFAULT_MUTATION_ALLOWED_ORIGINS,
    DEFAULT_OPERATION_MIDDLEWARE,
} from './config.server';
import { createContextFactory } from './context/context.server';
import type { GraphqlServices } from './context/types';
import { createBearerSession, createRouterSession } from './context/session.server';
import { createCors } from './plugins/cors.server';
import { createEnginePlugin } from './plugins/engine.server';
import { createMutationGuard } from './plugins/mutation-guard.server';
import { createGraphqlSchema } from './schema/schema.server';
import extensions from './schema/extensions/index.server';
import type { GraphqlServerContext, GraphqlServerOptions } from './types';

/**
 * Creates the Yoga instance. Serve it from a route with `yoga.fetch(request, { routerContext: context })`. The
 * instance carries its `engine` and `createContext` so loaders can run operations in-process through the same schema, rules and context.
 */
export function createGraphqlServer(options: GraphqlServerOptions = {}) {
    const isProd = process.env.NODE_ENV === 'production';
    const {
        createClients = (routerContext, signal) => createApiClients(routerContext, { signal }),
        createSession = (routerContext, signal) =>
            routerContext.get(scapiAuthenticationContext).type === 'bearer'
                ? createBearerSession(routerContext, signal)
                : createRouterSession(routerContext, signal),
        persistedOperations,
        rules = DEFAULT_GRAPHQL_RULES,
        middleware: { operation = DEFAULT_OPERATION_MIDDLEWARE, field } = {},
    } = options;
    const engine = createEngine<GraphqlServices>({
        schema: createGraphqlSchema(extensions),
        rules,
        middleware: { operation, field },
    });
    const createContext = createContextFactory({ createClients, createSession });
    const corsSetup = createCors({ allowedOrigins: DEFAULT_CORS_ALLOWED_ORIGINS });
    const yoga = createYoga<GraphqlServerContext>({
        schema: engine.schema,
        // The URL may carry a base path and a site/locale prefix before the endpoint path.
        graphqlEndpoint: `*${bffRoutes.graphql}`,
        cors: corsSetup.policy,
        graphiql: !isProd,
        // Yoga removes request headers outside the first list and response headers outside the second. `createContext`
        // removes the credentials from the request resolvers see. Add the names your project needs to the two lists.
        allowedHeaders: {
            request: [...DEFAULT_ALLOWED_REQUEST_HEADERS],
            response: [...DEFAULT_ALLOWED_RESPONSE_HEADERS],
        },
        // The schema has no upload type, and mutations require a JSON body.
        multipart: false,
        landingPage: false,
        batching: false,
        maskedErrors: true,
        context: ({ request, routerContext }) => createContext(routerContext, request, 'http'),
        plugins: [
            createEnginePlugin(engine, { isProd }),
            createMutationGuard(DEFAULT_MUTATION_ALLOWED_ORIGINS),
            ...corsSetup.plugins,
            ...(persistedOperations
                ? [
                      persistedOperationsPlugin({
                          getPersistedOperation: (id) =>
                              Object.hasOwn(persistedOperations, id) ? (persistedOperations[id] ?? null) : null,
                          allowArbitraryOperations: false,
                      }),
                  ]
                : []),
        ],
    });
    return Object.assign(yoga, { engine, createContext });
}

let instance: ReturnType<typeof createGraphqlServer> | undefined;

/** The shared Yoga instance, created on first use. Pass options to `createGraphqlServer` here to customize it. */
export function getGraphqlServer() {
    instance ??= createGraphqlServer();
    return instance;
}
