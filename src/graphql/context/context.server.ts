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
 * The operation context of one request, shared by the HTTP and the in-process adapters: the services the project
 * builds, a credential-free `request` and the `signal` that ends the request. Each member of the services comes from
 * its own module of this folder.
 */
import type { RouterContextProvider } from 'react-router';
import type { OperationContext } from '@salesforce/storefront-next-runtime/graphql';
import { getGraphqlLogger } from '@/graphql/logger.server';
import { scapiAuthenticationContext } from '@/middlewares/auth.utils';
import { createLoaders } from './loaders.server';
import { requestSiteContext } from './site-context.server';
import type { GraphqlEngineOptions } from '@/graphql/types';
import type { GraphqlTransport } from './types';
import { createUpstream } from './upstream.server';

const CREDENTIAL_HEADERS = ['cookie', 'authorization'];

/** A bodiless copy of `request` without credential headers, tied to `signal`. */
function withoutCredentials(request: Request, signal: AbortSignal): Request {
    const headers = new Headers();
    for (const [name, value] of request.headers) {
        if (!CREDENTIAL_HEADERS.includes(name)) headers.append(name, value);
    }
    return new Request(request.url, { method: request.method, headers, signal });
}

/**
 * Builds the context for one request. `createServices` receives the original request, credentials included, and the
 * signal, which aborts when the request aborts or when `abort` is called. Resolvers only see the stripped request, tied
 * to the same signal.
 */
export function createOperationContext<TServices>(
    request: Request,
    createServices: (scope: { request: Request; signal: AbortSignal }) => TServices
): OperationContext<TServices> {
    const controller = new AbortController();
    const signal = AbortSignal.any([request.signal, controller.signal]);
    return {
        ...createServices({ request, signal }),
        request: withoutCredentials(request, signal),
        signal,
        abort: (reason) => controller.abort(reason),
    };
}

/** The operation context of one request; HTTP and in-process execution both build theirs with this. */
export function createContextFactory({
    createClients,
    createSession,
}: Required<Pick<GraphqlEngineOptions, 'createClients' | 'createSession'>>) {
    return (routerContext: Readonly<RouterContextProvider>, request: Request, transport: GraphqlTransport) =>
        createOperationContext(request, ({ signal }) => {
            const scapi = createClients(routerContext, signal);
            return {
                transport,
                scapi,
                authentication: routerContext.get(scapiAuthenticationContext),
                upstream: createUpstream(scapi.stats),
                session: createSession(routerContext, signal),
                loaders: createLoaders(scapi),
                siteContext: requestSiteContext(routerContext),
                logger: getGraphqlLogger(routerContext),
            };
        });
}
