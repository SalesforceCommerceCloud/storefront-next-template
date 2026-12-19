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
 * Shared test harness: the fixture extensions, a GraphQL server with stubbed SCAPI clients and request helpers. Nothing
 * touches the network.
 */
import { RouterContextProvider } from 'react-router';
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { mockConfig } from '@/test-utils/config';
import type { Plugin } from 'graphql-yoga';
import { vi } from 'vitest';
import type { ApiClients, ScapiAuthentication } from '@/lib/api-clients.server';
import { scapiAuthenticationContext } from '@/middlewares/auth.utils';
import { createApiClientStats } from '@/lib/api-clients.stats.server';
import { createCors } from '@/graphql/plugins/cors.server';
import { createGraphqlEngine } from '@/graphql/engine.server';
import { createGraphqlServer } from '@/graphql/graphql.server';
import type { SchemaExtension } from '@/graphql/schema/types';
import type { GraphqlEngineOptions, GraphqlServerOptions } from '@/graphql/types';
import extensions from './extensions';
import { extensionsInjectable, runWithInjectedExtensions } from './schema-extensions';
import { runWithInjectedYogaOptions } from './yoga-options';

export { extensions };

/**
 * A router context holding the app configuration and a site context (site `RefArch`, locale `en-US`, currency `USD`),
 * as the middlewares leave it for every request. A test overrides `siteContext` to change them.
 */
export function createRouterContext() {
    const context = new RouterContextProvider();
    context.set(appConfigContext, structuredClone(mockConfig));
    context.set(siteContext, { site: { id: 'RefArch' }, locale: { id: 'en-US' }, currency: 'USD' } as never);
    return context;
}

/**
 * A router context as the GraphQL guard leaves it for a bearer request: the token and the context headers its client
 * sent are the credential source of the request's SCAPI calls.
 */
export function bearerRouterContext(
    token = 'secret',
    contextHeaders: Extract<ScapiAuthentication, { type: 'bearer' }>['contextHeaders'] = {}
) {
    const context = createRouterContext();
    context.set(scapiAuthenticationContext, { type: 'bearer', token, contextHeaders });
    return context;
}

export const ENDPOINT_PATH = '/api/graphql';
export const ENDPOINT = `http://localhost${ENDPOINT_PATH}`;
export const JSON_HEADERS = { 'content-type': 'application/json' };

/** A test double of the clients of one request, given the `stats` that every clients object from `createApiClients` has. */
export function asApiClients(clients: object): ApiClients {
    return Object.assign(clients, { stats: createApiClientStats().stats }) as unknown as ApiClients;
}

/** Clients whose `send(url)` is one upstream call, counted and refused by `stats` as the calls of the real clients are. */
export function sendingClients() {
    const { stats, count } = createApiClientStats();
    const send = count((input, init) => globalThis.fetch(input, init));
    return { stats, send: (url: string) => send(url) } as unknown as ApiClients;
}

export type TestGraphql = ReturnType<typeof createGraphqlServer>;

/** The HTTP server over an engine built from `options`, with the storefront defaults for what `options` leaves out. */
export function serveEngine(options: GraphqlEngineOptions = {}): TestGraphql {
    return createGraphqlServer(createGraphqlEngine(options), { endpoint: ENDPOINT_PATH });
}

/**
 * A GraphQL whose SCAPI clients are `{ marker: 'stub' }`, without the default rules and middleware. Its schema is the
 * default extensions plus the fixture extensions when the test file installs `withInjectedExtensions`, otherwise the
 * default extensions; `extensions` replaces that list (see `schema-extensions.ts`). `plugins` are appended to the
 * plugins of the `createYoga` call, and `cors` (origins) stands in for `DEFAULT_CORS_ALLOWED_ORIGINS`; the test file
 * must install `withInjectedYogaOptions` (see `yoga-options.ts`).
 */
export function createTestGraphql(
    {
        plugins = [],
        cors,
        extensions: schemaExtensions = extensionsInjectable() ? extensions : undefined,
        persistedOperations,
        ...engineOptions
    }: GraphqlEngineOptions &
        Pick<GraphqlServerOptions, 'persistedOperations'> & {
            extensions?: readonly SchemaExtension[];
            plugins?: readonly Plugin[];
            cors?: { allowedOrigins: readonly string[] };
        } = {},
    createClients = vi.fn((_context: unknown, _signal: AbortSignal) => asApiClients({ marker: 'stub' }))
) {
    const corsSetup = cors && createCors(cors);
    return {
        gql: runWithInjectedYogaOptions(
            { plugins: [...(corsSetup?.plugins ?? []), ...plugins], cors: corsSetup?.policy },
            () => {
                const create = () =>
                    createGraphqlServer(
                        createGraphqlEngine({
                            createClients,
                            rules: [],
                            ...engineOptions,
                            middleware: { operation: [], ...engineOptions.middleware },
                        }),
                        { endpoint: ENDPOINT_PATH, persistedOperations }
                    );
                return schemaExtensions ? runWithInjectedExtensions(schemaExtensions, create) : create();
            }
        ),
        createClients,
    };
}

export function post(
    gql: TestGraphql,
    source: string,
    headers: Record<string, string> = {},
    extra: Record<string, unknown> = {},
    routerContext = createRouterContext()
) {
    return gql.fetch(
        ENDPOINT,
        { method: 'POST', headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify({ query: source, ...extra }) },
        { routerContext }
    );
}

export async function query(gql: TestGraphql, source: string, headers: Record<string, string> = {}) {
    return (await post(gql, source, headers)).json() as Promise<{
        data?: Record<string, unknown> | null;
        errors?: { message: string; extensions?: { code?: string } }[];
    }>;
}

export const codeOf = async (response: Response) =>
    ((await response.json()) as { errors?: { extensions?: { code?: string } }[] }).errors?.[0]?.extensions?.code;

/** Parses the JSON payloads of a server-sent-events incremental delivery. */
export function sseParts(text: string): { data: Record<string, unknown>; [key: string]: unknown }[] {
    return text
        .split('\n')
        .filter((line) => line.startsWith('data:') && line.slice(5).trim())
        .map((line) => JSON.parse(line.slice(5)));
}
