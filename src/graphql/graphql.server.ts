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
 * The Yoga HTTP adapter over the GraphQL engine (`createGraphqlServer`; the engine is `engine.server.ts`). A route
 * serves it with `yoga.fetch(request, { routerContext: context })`, over the instance of `getGraphqlEngine()` that the
 * in-process `execute` (see `execute.server.ts`) shares. Defaults of the HTTP layer live in `config.server.ts`:
 * the header allowlists, the mutation origins, the CORS origins and the request size limits. Customize the instance by
 * passing options to `createGraphqlServer` where the route creates it, e.g. `persistedOperations`.
 *
 * Yoga's own settings (extra request params, request id, logging, ...) are not options; change them
 * in `createSharedYogaOptions` to apply to every instance over the engine (the GraphiQL explorer included), or in the
 * `createYoga` call of `createGraphqlServer` for this instance only. Multipart request parsing is off. Defer/stream
 * transport and error masking are always on; GraphiQL and schema introspection are always off on this instance (the
 * explorer is a separate, build-gated route, see `extensions/graphql-transport-http/lib/graphiql.server.ts`). CORS
 * is off until `DEFAULT_CORS_ALLOWED_ORIGINS` lists origins. Request and response headers are allowlisted by
 * `DEFAULT_ALLOWED_REQUEST_HEADERS` and `DEFAULT_ALLOWED_RESPONSE_HEADERS`. Mutations run only from an allowed origin
 * (the request's own origin plus `DEFAULT_MUTATION_ALLOWED_ORIGINS`) or with a bearer token, and a request body must
 * have a type in `DEFAULT_ALLOWED_CONTENT_TYPES` (JSON by default). Persisted operations are absent unless their option
 * is given. The GraphQL guard only decodes a bearer token and rejects malformed or expired ones; it does not verify the
 * signature. SCAPI verifies it on every call, so a resolver must not authorize anything from the session's claims
 * without a SCAPI round trip.
 *
 * To remove the feature, run `sfnext extensions remove -e SFDC_EXT_GRAPHQL_SCHEMA` (it also removes the two transports that depend on it); what it removes and the
 * general-purpose hooks it leaves in the core are listed in docs/README-GRAPHQL-CUSTOMIZATION.md ("How do I remove
 * the GraphQL feature?").
 */
import { usePersistedOperations as persistedOperationsPlugin } from '@graphql-yoga/plugin-persisted-operations';
import { createYoga, type YogaServerOptions } from 'graphql-yoga';
import {
    DEFAULT_ALLOWED_CONTENT_TYPES,
    DEFAULT_ALLOWED_REQUEST_HEADERS,
    DEFAULT_ALLOWED_RESPONSE_HEADERS,
    DEFAULT_CORS_ALLOWED_ORIGINS,
    DEFAULT_MAX_COERCION_ERRORS,
    DEFAULT_MAX_PARSE_TOKENS,
    DEFAULT_MAX_REQUEST_BODY_BYTES,
    DEFAULT_MAX_SOURCE_LENGTH,
    DEFAULT_MAX_VALIDATION_ERRORS,
    DEFAULT_MUTATION_ALLOWED_ORIGINS,
} from './config.server';
import { createContentTypeGuard } from './plugins/content-type-guard.server';
import { createCors } from './plugins/cors.server';
import { createEnginePlugin } from './plugins/engine.server';
import { createYogaLogging } from './plugins/yoga-logging.server';
import { createPhaseTimingPlugin, timeContext } from './plugins/phase-timing.server';
import { createPersistedRejectionLogging } from './plugins/persisted-rejection.server';
import { createMutationGuard } from './plugins/mutation-guard.server';
import type { GraphqlTransport } from './context/types';
import type { GraphqlEngine, GraphqlServerContext, GraphqlServerOptions } from './types';

/**
 * The Yoga settings every instance over the engine shares: the header allowlists, no multipart, landing page or
 * batching, error masking, the resolver context, CORS (exact origins from `DEFAULT_CORS_ALLOWED_ORIGINS`, never
 * credentials), the request body limit, the parser's token limit, the caps on validation and variable errors, and the
 * engine, mutation-guard and content-type-guard plugins, and Yoga's log lines on the application's logger (see
 * `createYogaLogging`). The caller adds any further plugins and its own `createYoga`
 * options. `introspection` allows `__schema` and `__type`; `endpoint` is the route path the instance serves;
 * `hideSuggestions` (default true) omits "Did you mean" hints from validation and variable errors; `capErrors`
 * (default true) applies `DEFAULT_MAX_VALIDATION_ERRORS` and `DEFAULT_MAX_COERCION_ERRORS`, and false leaves
 * graphql-js's own limits for an instance whose reader wants every error, as the explorer does; `transport` (default
 * `'http'`) is the transport the resolvers see in `context.transport`.
 */
export function createSharedYogaOptions(
    { engine, createContext }: GraphqlEngine,
    {
        introspection,
        endpoint,
        hideSuggestions,
        capErrors = true,
        transport = 'http',
    }: {
        introspection: boolean;
        endpoint: string;
        hideSuggestions?: boolean;
        capErrors?: boolean;
        transport?: GraphqlTransport;
    }
) {
    const corsSetup = createCors({ allowedOrigins: DEFAULT_CORS_ALLOWED_ORIGINS });
    const yogaLogging = createYogaLogging();
    return {
        schema: engine.schema,
        // The URL may carry a base path and a site/locale prefix before the endpoint path.
        graphqlEndpoint: `*${endpoint}`,
        cors: corsSetup.policy,
        // Yoga removes request headers outside the first list and response headers outside the second. `createContext`
        // removes the credentials from the request resolvers see. Add the names your project needs to the two lists.
        allowedHeaders: {
            request: [...DEFAULT_ALLOWED_REQUEST_HEADERS],
            response: [...DEFAULT_ALLOWED_RESPONSE_HEADERS],
        },
        // The schema has no upload type, and a request body must have an allowed content type (JSON by default).
        multipart: false,
        landingPage: false,
        batching: false,
        maskedErrors: true,
        // Yoga's own lines (a masked error, an internal warning) go to the application's logger, see `createYogaLogging`.
        logging: yogaLogging.logging,
        // Validation runs after parsing, so the body is bounded here and the document's tokens by the engine plugin.
        maxRequestBodySize: DEFAULT_MAX_REQUEST_BODY_BYTES,
        context: ({ request, routerContext }) =>
            timeContext(request, () => createContext(routerContext, request, transport)),
        plugins: [
            yogaLogging.plugin,
            createPhaseTimingPlugin(),
            createEnginePlugin(engine, {
                introspection,
                maxLexicalTokens: DEFAULT_MAX_PARSE_TOKENS,
                maxSourceLength: DEFAULT_MAX_SOURCE_LENGTH,
                maxErrors: capErrors ? DEFAULT_MAX_VALIDATION_ERRORS : undefined,
                maxCoercionErrors: capErrors ? DEFAULT_MAX_COERCION_ERRORS : undefined,
                hideSuggestions,
            }),
            createMutationGuard(DEFAULT_MUTATION_ALLOWED_ORIGINS, DEFAULT_ALLOWED_CONTENT_TYPES),
            createContentTypeGuard(DEFAULT_ALLOWED_CONTENT_TYPES),
            ...corsSetup.plugins,
        ],
    } satisfies YogaServerOptions<GraphqlServerContext, object>;
}

/**
 * Creates the Yoga instance over `gql`, the engine and context factory (`getGraphqlEngine()` for the storefront).
 * Serve it from a route with `yoga.fetch(request, { routerContext: context })`. The instance carries its `engine`
 * and `createContext` so a test can run operations through the same schema, rules and context.
 */
export function createGraphqlServer(gql: GraphqlEngine, { endpoint, persistedOperations }: GraphqlServerOptions) {
    const shared = createSharedYogaOptions(gql, { introspection: false, endpoint });
    const yoga = createYoga<GraphqlServerContext>({
        ...shared,
        graphiql: false,
        plugins: [
            ...shared.plugins,
            ...(persistedOperations
                ? [
                      persistedOperationsPlugin({
                          getPersistedOperation: (id) =>
                              Object.hasOwn(persistedOperations, id) ? (persistedOperations[id] ?? null) : null,
                          allowArbitraryOperations: false,
                      }),
                      createPersistedRejectionLogging(),
                  ]
                : []),
        ],
    });
    return Object.assign(yoga, gql);
}
