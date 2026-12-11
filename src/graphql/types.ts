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
/** The types of the GraphQL server and of running operations in-process. */
import type { RouterContextProvider } from 'react-router';
import type { Engine } from '@salesforce/storefront-next-runtime/graphql';
import type { ValidationRule } from 'graphql';
import type { ApiClients } from '@/lib/api-clients.server';
import type { createContextFactory } from './context/context.server';
import type { GraphqlServices, GraphqlSession } from './context/types';
import type { GraphqlFieldMiddleware, GraphqlOperationMiddleware } from './middleware/types';

export type {
    Deferred,
    InProcessDocument,
    InProcessResult as GraphqlExecution,
    Streamed,
} from '@salesforce/storefront-next-runtime/graphql';

/** What a transport runs operations with: the engine, and the factory of the resolver context of one operation. */
export interface GraphqlEngine {
    engine: Engine<GraphqlServices>;
    createContext: ReturnType<typeof createContextFactory>;
}

/** The options of `createGraphqlEngine`: what an operation runs with, over HTTP and in-process alike. */
export interface GraphqlEngineOptions {
    /**
     * SCAPI clients of one operation. Defaults to the storefront's `createApiClients` bound to the request signal. A
     * custom one returns clients from `createApiClients`, created with the given `signal`: their `stats` count the
     * upstream calls of the operation that `createUpstreamCallLimit` caps, and `stats.request` those of the whole
     * request. Without the `signal`, the clients are the request's own: the operation's limit then refuses every call
     * of the request.
     */
    createClients?: (routerContext: Readonly<RouterContextProvider>, signal: AbortSignal) => ApiClients;
    /**
     * Per-request shopper session. Defaults to the bearer token's session when the request authenticated with a bearer
     * token (`scapiAuthenticationContext`), otherwise to the router context's auth and basket state.
     */
    createSession?: (routerContext: Readonly<RouterContextProvider>, signal: AbortSignal) => GraphqlSession;
    /**
     * Validation rules, for HTTP and in-process execution alike. Default: `DEFAULT_GRAPHQL_RULES` (`config.server.ts`). A list given here
     * replaces the default; spread `DEFAULT_GRAPHQL_RULES` to keep it.
     */
    rules?: readonly ValidationRule[];
    /**
     * Operation and field middleware, for HTTP and in-process execution alike. Both wrap each operation or each field
     * resolver and share the `(event, next)` shape; the first entry of a list is the outermost. Each key defaults on its
     * own: `operation` to `DEFAULT_OPERATION_MIDDLEWARE` (`config.server.ts`), `field` to none. An `operation` list given here replaces
     * the default; spread `DEFAULT_OPERATION_MIDDLEWARE` to keep it, or pass `operation: []` to remove it. Field
     * middleware adds per-resolver overhead, so without it resolvers run untouched.
     */
    middleware?: {
        operation?: readonly GraphqlOperationMiddleware[];
        field?: readonly GraphqlFieldMiddleware[];
    };
}

/**
 * The options of `createGraphqlServer`. Yoga's own settings (`maxRequestBodySize`, `extraParamNames`, `requestId`,
 * `logging`, ...) are not options: `graphql.server.ts` is yours, so change them in `createSharedYogaOptions` (every instance
 * over the engine) or in the `createYoga` call of `createGraphqlServer` (this instance only).
 */
export interface GraphqlServerOptions {
    /** The route path the instance serves, e.g. `/api/graphql`. The URL may carry a base path and a site/locale prefix before it. */
    endpoint: string;
    /** Opt-in: id to document text. When set, only these operations run over HTTP. */
    persistedOperations?: Readonly<Record<string, string>>;
}

/** The server context `yoga.fetch(request, ...)` expects. */
export interface GraphqlServerContext {
    routerContext: Readonly<RouterContextProvider>;
}
