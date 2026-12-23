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
 * The storefront's GraphQL engine, independent of any transport: the schema (with the extensions of
 * `schema/extensions/index.server.ts`), the validation rules and operation middleware, and the factory of the
 * resolver context. The HTTP adapter (`graphql.server.ts`) and the in-process `execute` (`execute.server.ts`) both
 * run over the instance of `getGraphqlEngine()`, so they share one schema, one set of limits and one context.
 *
 * The rules and middleware defaults live in `config.server.ts`: queries are limited in depth, aliases and fields
 * (`DEFAULT_GRAPHQL_RULES`), mutations get the rules of `createMutationRules`, and one request makes at most 25 upstream
 * calls and logs one line (`DEFAULT_OPERATION_MIDDLEWARE`); the SCAPI clients and the session default below. Customize the instance by passing options to `createGraphqlEngine` in
 * `getGraphqlEngine()`, e.g. `rules`, `middleware` (operation and field, e.g. `createOperationDeadline`),
 * `createClients` or `createSession`.
 *
 * SCAPI calls authenticate through the router context, or, for a request with an `Authorization: Bearer` header, with
 * that token alone. The resolver context carries the SCAPI clients, the authentication, the session, the loaders, the
 * site context (site, locale, currency), a credential-free `request`, and the `signal` and `abort` of the operation; it
 * carries neither credentials nor the `routerContext`.
 */
import { createEngine } from '@salesforce/storefront-next-runtime/graphql';
import { createApiClients } from '@/lib/api-clients.server';
import { scapiAuthenticationContext } from '@/middlewares/auth.utils';
import { DEFAULT_GRAPHQL_RULES, DEFAULT_OPERATION_MIDDLEWARE } from './config.server';
import { createContextFactory } from './context/context.server';
import {
    createBearerSession,
    createForwardedSession,
    createRouterSession,
    forwardedSessionContext,
} from './context/session.server';
import type { GraphqlServices } from './context/types';
import { createGraphqlSchema } from './schema/schema.server';
import extensions from './schema/extensions/index.server';
import type { GraphqlEngine, GraphqlEngineOptions } from './types';

/** Creates the engine and the context factory from the defaults of `config.server.ts` and the given options. */
export function createGraphqlEngine(options: GraphqlEngineOptions = {}): GraphqlEngine {
    const {
        createClients = (routerContext, signal) => createApiClients(routerContext, { signal }),
        createSession = (routerContext, signal) => {
            const executor = routerContext.get(forwardedSessionContext);
            if (executor) return createForwardedSession(routerContext, executor.state, executor.emit, signal);
            return routerContext.get(scapiAuthenticationContext).type === 'bearer'
                ? createBearerSession(routerContext, signal)
                : createRouterSession(routerContext, signal);
        },
        rules = DEFAULT_GRAPHQL_RULES,
        middleware: { operation = DEFAULT_OPERATION_MIDDLEWARE, field } = {},
    } = options;
    return {
        engine: createEngine<GraphqlServices>({
            schema: createGraphqlSchema(extensions),
            rules,
            middleware: { operation, field },
        }),
        createContext: createContextFactory({ createClients, createSession }),
    };
}

let instance: GraphqlEngine | undefined;

/** The shared engine, created on first use. Pass options to `createGraphqlEngine` here to customize it. */
export function getGraphqlEngine(): GraphqlEngine {
    instance ??= createGraphqlEngine();
    return instance;
}
