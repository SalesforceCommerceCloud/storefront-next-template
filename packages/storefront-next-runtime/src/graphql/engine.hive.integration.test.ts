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
// @vitest-environment node
/**
 * GraphQL Hive with an engine. The Hive Gateway (@graphql-hive/gateway-runtime) proxies the engine as its upstream, and
 * Hive's usage reporting runs as an operation middleware (@graphql-hive/core) and as a Yoga plugin (@graphql-hive/yoga)
 * on a Yoga server that executes with the engine. The gateway's fetch answers GraphQL-over-HTTP requests with the engine,
 * so nothing touches the network. The SDK offers no Hive support of its own;
 * this pins that nothing in the schema composer or the engine stands in its way.
 */
import { createHive } from '@graphql-hive/core';
import { createGatewayRuntime } from '@graphql-hive/gateway-runtime';
import { Logger } from '@graphql-hive/logger';
import { useHive } from '@graphql-hive/yoga';
import { parse, type ExecutionResult } from 'graphql';
import { createYoga, type Plugin } from 'graphql-yoga';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createEngine } from './engine';
import { composeSchema, type SchemaExtension } from './schema';
import type { Engine, OperationContext } from './types';

const ENDPOINT = 'http://localhost/api/graphql';
const JSON_HEADERS = { 'content-type': 'application/json' };

interface Services {
    getProduct: (id: string) => Promise<{ id: string; name: string }>;
}

const getProduct = vi.fn((id: string) => Promise.resolve({ id, name: `Product ${id}` }));

const base: SchemaExtension<OperationContext<Services>> = {
    name: 'base',
    typeDefs: /* GraphQL */ `
        type Query {
            product(id: ID!): Product
            alphaItem: AlphaItem
            authorization: String
        }
        type Mutation {
            touch: Boolean!
        }
        type Product {
            id: ID!
            name: String
        }
        type AlphaItem {
            id: ID!
            tag: String
        }
    `,
    resolvers: {
        Query: {
            product: (_root, { id }: { id: string }, context) => context.getProduct(id),
            alphaItem: () => ({ id: 'a1', tag: 'alpha:a1' }),
            authorization: (_root, _args, context) => context.request.headers.get('authorization'),
        },
        Mutation: { touch: () => true },
    },
};

const schema = composeSchema(base);

/** An engine as an HTTP endpoint: a GraphQL-over-HTTP request in, the JSON result out. The transport is left out. */
const endpointOf = (engine: Engine<Services>) =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const { query, variables, operationName } = (await request.clone().json()) as {
            query: string;
            variables?: Record<string, unknown>;
            operationName?: string;
        };
        const controller = new AbortController();
        const result = await engine.executeIncrementally({
            schema: engine.schema,
            document: parse(query),
            variableValues: variables,
            operationName,
            contextValue: {
                getProduct,
                request,
                signal: controller.signal,
                abort: (reason) => controller.abort(reason),
            },
        });
        return Response.json(result);
    }) as typeof fetch;

const cleanups: Array<() => PromiseLike<void> | void> = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe('the Hive Gateway in proxy mode in front of the engine', () => {
    /** The gateway forwards no client header to its upstream unless `propagateHeaders` says so. */
    const forwardAuthorization = {
        fromClientToSubgraphs: ({ request }: { request: Request }) => ({
            authorization: request.headers.get('authorization'),
        }),
    };
    const gateway = ({ propagate = true } = {}) => {
        const runtime = createGatewayRuntime({
            proxy: { endpoint: ENDPOINT },
            logging: false,
            ...(propagate && { propagateHeaders: forwardAuthorization }),
            fetchAPI: { fetch: endpointOf(createEngine<Services>({ schema })) },
        });
        cleanups.push(() => runtime[Symbol.asyncDispose]());
        return runtime;
    };
    const send = (
        runtime: ReturnType<typeof gateway>,
        query: string,
        { variables, headers }: { variables?: Record<string, unknown>; headers?: Record<string, string> } = {}
    ) =>
        runtime.fetch('http://gateway/graphql', {
            method: 'POST',
            headers: { ...JSON_HEADERS, ...headers },
            body: JSON.stringify({ query, variables }),
        });

    test('proxies a query to the engine', async () => {
        const response = await send(gateway(), '{ alphaItem { id tag } }');

        expect(await response.json()).toEqual({ data: { alphaItem: { id: 'a1', tag: 'alpha:a1' } } });
    });

    test('passes variables through', async () => {
        const response = await send(gateway(), 'query ($id: ID!) { product(id: $id) { id name } }', {
            variables: { id: 'p1' },
        });

        expect(await response.json()).toEqual({ data: { product: { id: 'p1', name: 'Product p1' } } });
        expect(getProduct).toHaveBeenCalledWith('p1');
    });

    test('hands a client header configured in propagateHeaders to the resolvers', async () => {
        const response = await send(gateway(), '{ authorization }', {
            headers: { authorization: 'Bearer client-token' },
        });

        expect(await response.json()).toEqual({ data: { authorization: 'Bearer client-token' } });
    });

    test('hands no client header to the resolvers unless propagateHeaders is configured', async () => {
        const response = await send(gateway({ propagate: false }), '{ authorization }', {
            headers: { authorization: 'Bearer client-token' },
        });

        expect(await response.json()).toEqual({ data: { authorization: null } });
    });

    test('runs a mutation through the gateway', async () => {
        const response = await send(gateway(), 'mutation { touch }');

        expect(await response.json()).toEqual({ data: { touch: true } });
    });
});

describe('Hive usage reporting from an operation middleware', () => {
    test('reports an executed operation to the Hive usage endpoint', async () => {
        const reports: string[] = [];
        const hive = createHive({
            enabled: true,
            token: 'hvo1/test-token',
            usage: { target: 'org/project/target' },
            agent: {
                maxSize: 1,
                sendInterval: 10,
                fetch: ((_input: RequestInfo | URL, init?: RequestInit) => {
                    reports.push(typeof init?.body === 'string' ? init.body : '');
                    return Promise.resolve(new Response('{}', { status: 200 }));
                }) as typeof fetch,
            },
        });
        cleanups.push(() => hive.dispose());
        const engine = createEngine<Services>({
            schema,
            middleware: {
                operation: [
                    async (event, next) => {
                        const usage = hive.collectUsage();
                        const result = await next();
                        await usage.finish(
                            {
                                schema,
                                document: event.document,
                                variableValues: event.variables,
                                operationName: event.operation.name,
                                contextValue: event.context,
                            },
                            result as ExecutionResult
                        );
                        return result;
                    },
                ],
            },
        });

        const response = await endpointOf(engine)(ENDPOINT, {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ query: 'query HiveItems { alphaItem { id tag } }' }),
        });

        expect(await response.json()).toEqual({ data: { alphaItem: { id: 'a1', tag: 'alpha:a1' } } });
        await vi.waitFor(() => expect(reports.length).toBeGreaterThan(0));
        const sent = reports.join('\n');
        expect(sent).toContain('alphaItem');
        expect(sent).toContain('HiveItems');
    });
});

describe('Hive usage reporting as a Yoga plugin on a Yoga server that executes with the engine', () => {
    test('reports an executed operation to the Hive usage endpoint', async () => {
        const reports: string[] = [];
        const engine = createEngine<Services>({ schema });
        /** Yoga executes with the engine, as a project wires it: the engine's rules and its `execute`. */
        const enginePlugin: Plugin = {
            onValidate: ({ addValidationRule }) => engine.rules.forEach(addValidationRule),
            onExecute: ({ setExecuteFn }) =>
                setExecuteFn(((args: Parameters<typeof engine.execute>[0]) => engine.execute(args)) as never),
        };
        const yoga = createYoga({
            schema: engine.schema,
            logging: false,
            maskedErrors: false,
            context: ({ request }): OperationContext<Services> => {
                const controller = new AbortController();
                request.signal.addEventListener('abort', () => controller.abort(request.signal.reason), { once: true });
                return { getProduct, request, signal: controller.signal, abort: (reason) => controller.abort(reason) };
            },
            plugins: [
                enginePlugin,
                useHive({
                    enabled: true,
                    token: 'hvo1/test-token',
                    // @graphql-hive/yoga reads `yoga.logger`, which Yoga 6 no longer has: it gets a logger of its own.
                    logger: new Logger({ level: false }),
                    usage: { target: 'org/project/target' },
                    agent: {
                        maxSize: 1,
                        sendInterval: 10,
                        fetch: ((_input: RequestInfo | URL, init?: RequestInit) => {
                            reports.push(typeof init?.body === 'string' ? init.body : '');
                            return Promise.resolve(new Response('{}', { status: 200 }));
                        }) as typeof fetch,
                    },
                }),
            ],
        });
        cleanups.push(() => yoga.dispose());

        const response = await yoga.fetch(ENDPOINT, {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ query: 'query HiveItems { alphaItem { id tag } }' }),
        });

        expect(await response.json()).toEqual({ data: { alphaItem: { id: 'a1', tag: 'alpha:a1' } } });
        await vi.waitFor(() => expect(reports.length).toBeGreaterThan(0));
        const sent = reports.join('\n');
        expect(sent).toContain('alphaItem');
        expect(sent).toContain('HiveItems');
    });
});
