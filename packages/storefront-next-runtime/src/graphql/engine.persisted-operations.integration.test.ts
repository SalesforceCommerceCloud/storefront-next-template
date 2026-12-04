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
 * Persisted-operation ids in the wire formats of the GraphQL ecosystem on a Yoga server that executes with an engine:
 * Apollo `sha256Hash`, GraphQL over HTTP and Hive `documentId` (`app~version~hash`), and Relay `doc_id`, all read by one
 * `extractPersistedOperationId` of @graphql-yoga/plugin-persisted-operations. The store is the flat `{ hash: document }`
 * map that `hive app:create` takes. The SDK offers no persisted-operation support of its own; this pins that nothing in
 * the schema composer or the engine stands in the way.
 */
import { createHash } from 'node:crypto';
import { usePersistedOperations } from '@graphql-yoga/plugin-persisted-operations';
import { createYoga, type Plugin } from 'graphql-yoga';
import { describe, expect, test } from 'vitest';
import { createEngine } from './engine';
import { composeSchema, type SchemaExtension } from './schema';
import type { OperationContext } from './types';

const ENDPOINT = 'http://localhost/api/graphql';
const JSON_HEADERS = { 'content-type': 'application/json' };

/** No services: the operations here need nothing beyond the request. */
type Services = Record<never, never>;

const base: SchemaExtension<OperationContext<Services>> = {
    name: 'base',
    typeDefs: /* GraphQL */ `
        type Query {
            product(id: ID!): Product
            alphaItem: AlphaItem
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
            product: (_root, { id }: { id: string }) => ({ id, name: `Product ${id}` }),
            alphaItem: () => ({ id: 'a1', tag: 'alpha:a1' }),
        },
        Mutation: { touch: () => true },
    },
};

const DOCUMENTS = {
    InlineItem: 'query InlineItem { alphaItem { id tag } }',
    ProductById: 'query ProductById($id: ID!) { product(id: $id) { id name } }',
    Touch: 'mutation Touch { touch }',
} as const;

const idOf = (name: keyof typeof DOCUMENTS) => createHash('sha256').update(DOCUMENTS[name]).digest('hex');
const operations: Record<string, string> = Object.fromEntries(
    (Object.keys(DOCUMENTS) as (keyof typeof DOCUMENTS)[]).map((name) => [idOf(name), DOCUMENTS[name]])
);

type IdParams = {
    extensions?: { persistedQuery?: { version?: unknown; sha256Hash?: unknown } };
    documentId?: unknown;
    doc_id?: unknown;
};
const asId = (value: unknown) => (typeof value === 'string' ? value : null);

/** One extractor for Apollo `sha256Hash`, `documentId` (also Hive's `app~version~hash`) and Relay `doc_id`. */
const extractPersistedOperationId = (params: IdParams, request: Request) => {
    const apollo = params.extensions?.persistedQuery;
    const documentId =
        request.method === 'GET' ? new URL(request.url).searchParams.get('documentId') : asId(params.documentId);
    return (
        (apollo?.version === 1 ? asId(apollo.sha256Hash) : null) ??
        documentId?.split('~').at(-1) ??
        asId(params.doc_id) ??
        null
    );
};

const engine = createEngine<Services>({ schema: composeSchema(base) });

/** Yoga executes with the engine, as a project wires it: the engine's rules and its `execute`. */
const enginePlugin: Plugin = {
    onValidate: ({ addValidationRule }) => engine.rules.forEach(addValidationRule),
    onExecute: ({ setExecuteFn }) =>
        setExecuteFn(((args: Parameters<typeof engine.execute>[0]) => engine.execute(args)) as never),
};

const json = async (response: Response) =>
    (await response.json()) as { data?: unknown; errors?: { message: string }[] };
const apollo = (id: string) => ({ extensions: { persistedQuery: { version: 1, sha256Hash: id } } });

const ALPHA = { alphaItem: { id: 'a1', tag: 'alpha:a1' } };

describe('persisted-operation id formats on a Yoga server that executes with an engine', () => {
    const yoga = createYoga({
        schema: engine.schema,
        graphqlEndpoint: new URL(ENDPOINT).pathname,
        logging: false,
        maskedErrors: false,
        context: ({ request }): OperationContext<Services> => {
            const controller = new AbortController();
            request.signal.addEventListener('abort', () => controller.abort(request.signal.reason), { once: true });
            return { request, signal: controller.signal, abort: (reason) => controller.abort(reason) };
        },
        plugins: [
            enginePlugin,
            usePersistedOperations({
                getPersistedOperation: (id) => (Object.hasOwn(operations, id) ? (operations[id] ?? null) : null),
                extractPersistedOperationId,
                allowArbitraryOperations: false,
            }),
        ],
    });
    const send = (body: unknown) =>
        yoga.fetch(ENDPOINT, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });

    test('runs an operation by Apollo sha256Hash', async () => {
        expect((await json(await send(apollo(idOf('InlineItem'))))).data).toEqual(ALPHA);
    });

    test('runs an operation by documentId on POST', async () => {
        expect((await json(await send({ documentId: idOf('InlineItem') }))).data).toEqual(ALPHA);
    });

    test('runs an operation by documentId on GET', async () => {
        const response = await yoga.fetch(`${ENDPOINT}?documentId=${idOf('InlineItem')}`, { method: 'GET' });

        expect((await json(response)).data).toEqual(ALPHA);
    });

    test('looks up the last ~ segment of a Hive documentId, whatever the app and version', async () => {
        const hash = idOf('InlineItem');

        for (const documentId of [`web~1.0.0~${hash}`, `other~9~${hash}`]) {
            expect((await json(await send({ documentId }))).data).toEqual(ALPHA);
        }
        expect((await json(await send({ documentId: 'web~1.0.0~unknown' }))).errors?.[0]?.message).toBe(
            'PersistedQueryNotFound'
        );
    });

    test('runs an operation by Relay doc_id', async () => {
        expect((await json(await send({ doc_id: idOf('InlineItem') }))).data).toEqual(ALPHA);
    });

    test('one extractor serves every format at once', async () => {
        const id = idOf('InlineItem');

        for (const body of [apollo(id), { documentId: id }, { doc_id: id }]) {
            expect((await json(await send(body))).data).toEqual(ALPHA);
        }
    });

    test('passes variables and runs a mutation sent by id', async () => {
        expect((await json(await send({ documentId: idOf('ProductById'), variables: { id: 'p7' } }))).data).toEqual({
            product: { id: 'p7', name: 'Product p7' },
        });
        expect((await json(await send({ documentId: idOf('Touch') }))).data).toEqual({ touch: true });
    });

    test('answers an unknown id with PersistedQueryNotFound in every format', async () => {
        for (const body of [apollo('nope'), { documentId: 'nope' }, { doc_id: 'nope' }]) {
            const answer = await json(await send(body));

            expect(answer.data).toBeUndefined();
            expect(answer.errors?.[0]?.message).toBe('PersistedQueryNotFound');
        }
    });

    test('answers a request without an id with PersistedQueryKeyNotFound, and refuses raw text', async () => {
        expect((await json(await send({}))).errors?.[0]?.message).toBe('PersistedQueryKeyNotFound');
        expect((await json(await send({ documentId: 1 }))).errors?.[0]?.message).toBe('PersistedQueryKeyNotFound');
        expect((await json(await send({ query: '{ alphaItem { id } }' }))).data ?? null).toBeNull();
    });

    test('rejects a document text sent beside an id', async () => {
        const answer = await json(await send({ documentId: idOf('InlineItem'), query: '{ alphaItem { id } }' }));

        expect(answer.data).toBeUndefined();
    });
});
