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
import { GraphQLError } from 'graphql';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import {
    createRemoteHandler,
    REMOTE_CONTENT_TYPE,
    type RemoteResult,
} from '@salesforce/storefront-next-runtime/graphql';
import routes from '@/extensions/graphql-transport-remote/lib/routes';
import { noStore } from '@/lib/response/headers.server';
import { forwardedSessionContext } from '@/graphql/context/session.server';
import type { GraphqlEffects } from '@/graphql/generated/effect-types';
import type { GraphqlExecutorState } from '@/graphql/execute/types';
import type { createGraphqlServer } from '@/graphql/graphql.server';
import type { GraphqlServerContext } from '@/graphql/types';
import { createLogger } from '@/lib/logger';

const handler = createRemoteHandler<GraphqlEffects>({
    onError: (error) => createLogger().error('GraphQL executor response failed', { error: String(error) }),
});

/** The status of a result that failed before execution (invalid request, validation): its first error's `extensions.http.status`. */
function statusOf(result: unknown): number {
    if (typeof result !== 'object' || result === null || Symbol.asyncIterator in result) return 200;
    const { data, errors } = result as {
        data?: unknown;
        errors?: readonly { extensions?: { http?: { status?: number } } }[];
    };
    return data === undefined && errors?.[0]?.extensions?.http?.status ? errors[0].extensions.http.status : 200;
}

const invalid = (message: string) => new GraphQLError(message, { extensions: { http: { status: 400 } } });

/** Reads `extensions.state` of the request: the storefront's session state. */
function readState(params: { extensions?: Record<string, unknown> | null }): GraphqlExecutorState {
    const state = params.extensions?.state as Partial<GraphqlExecutorState> | undefined;
    if (
        !state ||
        typeof state.currency !== 'string' ||
        (state.basketId != null && typeof state.basketId !== 'string')
    ) {
        throw invalid('The request carries no valid session state.');
    }
    return { basketId: state.basketId ?? null, currency: state.currency };
}

/**
 * The Yoga server of the executor endpoint, created on first use. It is the storefront's HTTP server (same engine,
 * rules and protections) with the executor's context, which takes the session from the request's state and sends its
 * changes back as effects, and with NDJSON as the response format.
 */
async function createExecutorServer() {
    const [{ createYoga }, { getGraphqlEngine }, { createSharedYogaOptions }] = await Promise.all([
        import('graphql-yoga'),
        import('@/graphql/engine.server'),
        import('@/graphql/graphql.server'),
    ]);
    const gql = getGraphqlEngine();
    const shared = createSharedYogaOptions(gql, {
        introspection: false,
        endpoint: routes.executor,
        transport: 'executor',
    });
    const yoga = createYoga<GraphqlServerContext>({
        ...shared,
        graphiql: false,
        context: ({ request, routerContext, params }) => {
            const state = readState(params);
            const resolved = routerContext.get(siteContext);
            const currency = state.currency.trim().toUpperCase();
            if (
                !resolved ||
                !resolved.site.supportedCurrencies.some((supported) => supported.toUpperCase() === currency)
            ) {
                throw invalid('The currency is not supported by the site.');
            }
            routerContext.set(siteContext, { ...resolved, currency });
            const emit = handler.emitterFor(request);
            routerContext.set(forwardedSessionContext, { state: { ...state, currency }, emit });
            return gql.createContext(routerContext, request, 'executor');
        },
        plugins: [
            ...shared.plugins,
            {
                onResultProcess: (payload) => {
                    const { request, acceptableMediaTypes } = payload;
                    acceptableMediaTypes.push(REMOTE_CONTENT_TYPE);
                    payload.setResultProcessor((result) => {
                        const response = handler.respond(request, result as RemoteResult);
                        const status = statusOf(result);
                        return status === 200
                            ? response
                            : new Response(response.body, { status, headers: response.headers });
                    }, REMOTE_CONTENT_TYPE);
                },
            },
        ],
    });
    return Object.assign(yoga, gql) as ReturnType<typeof createGraphqlServer>;
}

let server: ReturnType<typeof createExecutorServer> | undefined;

/** One server per process, also for concurrent first requests; a failed creation is retried by the next request. */
function getExecutorServer() {
    server ??= createExecutorServer().catch((error: unknown) => {
        server = undefined;
        throw error;
    });
    return server;
}

/**
 * The endpoint a storefront's remote `execute` calls (see `docs/README-GRAPHQL-EXECUTE.md`). The body is a GraphQL
 * request with `extensions.state` (`{basketId, currency}`); the response is NDJSON frames: effects, then the
 * result. The platform authenticates the storefront. The guard requires a bearer token or a guest session
 * whose signature is verified once the site is known.
 *
 * The route has no `+types` import: the extension may be disabled, and React Router generates no `+types` module for a
 * route that is not registered.
 *
 * @example
 * POST /api/graphql-remote
 */
export async function loader({ request, context }: LoaderFunctionArgs): Promise<Response> {
    return noStore(await (await getExecutorServer()).fetch(request, { routerContext: context }));
}

export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
    return noStore(await (await getExecutorServer()).fetch(request, { routerContext: context }));
}
