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
 * The generated SDL files (`generated/schema.graphql` and the fixture's) are printed from the schema modules by
 * `pnpm graphql:generate`. A stale file fails here; nothing in this file writes it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    buildSchema,
    experimentalExecuteIncrementally,
    parse,
    printSchema,
    validate,
    validateSchema,
    type ExecutionResult,
} from 'graphql';
import { generateGraphqlOperations } from '@salesforce/storefront-next-dev/graphql';
import type { ResultOf, VariablesOf } from '@graphql-typed-document-node/core';
import type {
    Deferred,
    InProcessDocument,
    InProcessDeferredOf,
    InProcessResultOf,
    InProcessVariablesOf,
    Streamed,
} from '@salesforce/storefront-next-runtime/graphql';
import { describe, expect, expectTypeOf, test } from 'vitest';
import { ApiError } from '@/scapi';
import {
    DeferStreamDocument as HttpDeferStreamDocument,
    FileItemsDocument as HttpFileItemsDocument,
    FileItemsFetch,
    FileItemsId,
    FileItemsPersisted,
    type DeferStreamQuery as HttpDeferStreamQuery,
} from '@/graphql/__fixtures__/operations/generated/http/index';
import {
    DeferStreamDocument,
    type DeferStreamQuery,
    type DeferStreamQueryVariables,
} from '@/graphql/__fixtures__/operations/generated/in-process/DeferStream';
import {
    FileItemsDocument,
    type FileItemsQuery,
    type FileItemsQueryVariables,
} from '@/graphql/__fixtures__/operations/generated/in-process/FileItems';
import { InlineItemDocument } from '@/graphql/__fixtures__/operations/generated/in-process/InlineItem';
import { syncSchemaInChild } from '@/graphql/__fixtures__/sync-schema';
// @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { gql as httpGql, graphql as httpGraphql } from '@/graphql/generated/http/gql';
import { gql as inProcessGql, graphql as inProcessGraphql } from '@/graphql/generated/in-process/gql';
import { createGraphqlSchema } from './schema.server';
import type { SchemaExtension } from './types';

describe('GraphQL schema file', () => {
    test('generated/schema.graphql is printed from the schema module', () => {
        const stale = syncSchemaInChild({
            module: resolve(import.meta.dirname, 'schema-module.server.ts'),
            file: resolve(import.meta.dirname, '../generated/schema.graphql'),
        });
        expect(stale, 'generated/schema.graphql is out of date: run `pnpm graphql:generate`').toBe(false);
    });
});

describe('createGraphqlSchema', () => {
    const run = async (source: string, extensions: readonly SchemaExtension[] = []) =>
        (await experimentalExecuteIncrementally({
            schema: createGraphqlSchema(extensions),
            document: parse(source),
            contextValue: {},
        })) as ExecutionResult;

    test('passes arbitrary JSON through the JSON scalar as a variable and as a literal', async () => {
        const echo: SchemaExtension = {
            name: 'echo',
            typeDefs: 'extend type Query { echo(value: JSON): JSON }',
            resolvers: { Query: { echo: (_source: unknown, args: { value: unknown }) => args.value } },
        };
        const value = { a: [1, 'two', { b: null }], c: true };
        const viaVariable = (await experimentalExecuteIncrementally({
            schema: createGraphqlSchema([echo]),
            document: parse('query ($v: JSON) { echo(value: $v) }'),
            variableValues: { v: value },
            contextValue: {},
        })) as ExecutionResult;
        const viaLiteral = await run('{ echo(value: { a: [1, "two", { b: null }], c: true }) }', [echo]);

        expect(viaVariable.data).toEqual({ echo: value });
        expect(viaLiteral.data).toEqual({ echo: value });
    });

    test('rejects an extension that adds a Subscription type', () => {
        const subscription: SchemaExtension = {
            name: 'ticker',
            typeDefs: 'type Subscription { tick: Int }',
            resolvers: { Subscription: { tick: { subscribe: () => (async function* () {})() } } },
        };

        expect(() => createGraphqlSchema([subscription])).toThrow(/Subscription\.tick/);
    });

    test('fails at startup for an extension whose @expand names an expansion SCAPI does not know', () => {
        const broken: SchemaExtension = {
            name: 'broken',
            typeDefs: 'extend type Query { broken: Float @expand(search: ["promotion"]) }',
            resolvers: { Query: { broken: () => 1 } },
        };

        expect(() => createGraphqlSchema([broken])).toThrow(
            'Query.broken: @expand search has unknown expansion "promotion"'
        );
    });

    test('fails at startup when no extension adds a Query field', () => {
        const writeOnly: SchemaExtension = {
            name: 'write-only',
            typeDefs: 'extend type Mutation { write: Boolean! }',
            resolvers: { Mutation: { write: () => true } },
        };

        expect(() => createGraphqlSchema([])).toThrow(/no Query fields.*extend type Query/);
        expect(() => createGraphqlSchema([writeOnly])).toThrow(/no Query fields/);
    });

    test('declares no Mutation root while no extension adds a mutation', async () => {
        const read: SchemaExtension = {
            name: 'read',
            typeDefs: 'extend type Query { ok: Boolean! }',
            resolvers: { Query: { ok: () => true } },
        };
        const schema = createGraphqlSchema([read]);

        expect(schema.getMutationType()).toBeFalsy();
        expect(printSchema(schema)).not.toContain('Mutation');
        expect(validateSchema(schema)).toEqual([]);
        expect((await run('{ ok }', [read])).data).toEqual({ ok: true });
    });

    test('declares the Mutation root once an extension adds a mutation', async () => {
        const write: SchemaExtension = {
            name: 'write',
            typeDefs: 'extend type Query { ok: Boolean! } extend type Mutation { write: Boolean! }',
            resolvers: { Query: { ok: () => true }, Mutation: { write: () => true } },
        };

        expect(validateSchema(createGraphqlSchema([write]))).toEqual([]);
        expect((await run('mutation { write }', [write])).data).toEqual({ write: true });
    });

    test('merges extensions and maps SCAPI 4xx errors thrown from their resolvers', async () => {
        const notFound = new ApiError({
            status: 404,
            statusText: 'Not Found',
            headers: new Headers(),
            body: { detail: 'upstream secret' } as never,
            rawBody: '',
            url: 'https://scapi.example/x',
            method: 'GET',
        });
        const extension: SchemaExtension = {
            typeDefs: 'extend type Query { fine: Int! missing: Int }',
            resolvers: {
                Query: {
                    fine: () => 7,
                    missing: () => {
                        throw notFound;
                    },
                },
            },
        };

        const result = await run('{ fine missing }', [extension]);

        expect(result.data).toEqual({ fine: 7, missing: null });
        expect(result.errors?.[0]?.message).toBe('Not found.');
        expect(result.errors?.[0]?.extensions).toMatchObject({ code: 'NOT_FOUND' });
    });
});

describe('operations generated from the schema contract', () => {
    const root = resolve(import.meta.dirname, '../../..');

    test('are in sync with the schema and the operation documents', async () => {
        const { written, removed } = await generateGraphqlOperations(root, {
            schema: 'src/graphql/generated/schema.graphql',
            exclude: ['src/graphql/__fixtures__'],
            check: true,
            inProcess: {
                outputDirectory: 'src/graphql/generated/in-process',
                graphqlModule: '@/graphql/generated/in-process/gql',
            },
            // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
            http: {
                outputDirectory: 'src/graphql/generated/http',
                graphqlModule: '@/graphql/generated/http/gql',
                manifest: 'src/graphql/generated/persisted-operations.json',
            },
            // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        });
        expect({ written, removed }, 'generated operations are out of date: run `pnpm graphql:generate`').toEqual({
            written: [],
            removed: [],
        });
    });
});

describe('operations generated for the fixture schema', () => {
    const root = resolve(import.meta.dirname, '../../..');
    const fixtures = resolve(import.meta.dirname, '../__fixtures__/operations');
    const manifest = JSON.parse(readFileSync(resolve(fixtures, 'persisted-operations.json'), 'utf8')) as Array<{
        id: string;
        name: string;
        document: string;
    }>;
    const names = ['DeferStream', 'FileItems', 'HttpInline', 'InlineItem', 'MergedDefer'];

    test('are in sync with the fixture schema and the fixture documents', async () => {
        const stale = syncSchemaInChild({
            module: resolve(import.meta.dirname, '../__fixtures__/schema-module.ts'),
            file: resolve(fixtures, 'schema.graphql'),
        });
        expect(stale, 'the fixture schema.graphql is out of date: run `pnpm graphql:generate`').toBe(false);
        const result = await generateGraphqlOperations(root, {
            schema: 'src/graphql/__fixtures__/operations/schema.graphql',
            sourceDirectory: 'src/graphql/__fixtures__/operations/documents',
            check: true,
            inProcess: {
                outputDirectory: 'src/graphql/__fixtures__/operations/generated/in-process',
                graphqlModule: './src/graphql/__fixtures__/operations/generated/in-process/gql',
            },
            http: {
                outputDirectory: 'src/graphql/__fixtures__/operations/generated/http',
                graphqlModule: './src/graphql/__fixtures__/operations/generated/http/gql',
                manifest: 'src/graphql/__fixtures__/operations/persisted-operations.json',
            },
        });
        expect(result.operations).toEqual(names);
        expect(
            { written: result.written, removed: result.removed },
            'the fixture operations are out of date: run `pnpm graphql:generate`'
        ).toEqual({ written: [], removed: [] });
        expect(result.skipped.map((skipped) => skipped.name)).toEqual(['MergedDefer']);
    });

    test('manifest IDs are the SHA-256 of the document and every document is valid against the schema', () => {
        const schema = buildSchema(readFileSync(resolve(fixtures, 'schema.graphql'), 'utf8'));
        expect(manifest.map((entry) => entry.name).sort()).toEqual(names);
        for (const entry of manifest) {
            expect(entry.id).toBe(createHash('sha256').update(entry.document).digest('hex'));
            expect(validate(schema, parse(entry.document))).toEqual([]);
        }
    });

    test('expose the HTTP query text and the persisted ID, and a document in each tree', () => {
        const entry = manifest.find((candidate) => candidate.name === 'FileItems');
        expect(FileItemsId).toBe(entry?.id);
        expect(FileItemsFetch.query).toBe(entry?.document);
        expect(FileItemsPersisted).toEqual({
            extensions: { persistedQuery: { version: 1, sha256Hash: entry?.id } },
        });
        expect(HttpFileItemsDocument.kind).toBe('Document');
        expect(FileItemsDocument.kind).toBe('Document');
        expect(InlineItemDocument.kind).toBe('Document');
    });

    test('type the in-process documents for execute()', () => {
        expectTypeOf(FileItemsDocument).toExtend<InProcessDocument<FileItemsQuery, Record<string, never>>>();
        expectTypeOf<FileItemsQueryVariables>().toEqualTypeOf<Record<string, never>>();
        expectTypeOf<FileItemsQuery>().toEqualTypeOf<{ alphaItems: { id: string; tag: string | null }[] }>();
        expectTypeOf<InProcessResultOf<typeof FileItemsDocument>>().toEqualTypeOf<FileItemsQuery>();
        expectTypeOf<InProcessVariablesOf<typeof FileItemsDocument>>().toEqualTypeOf<FileItemsQueryVariables>();
    });

    test('type @defer as Deferred and @stream as Streamed in-process, and as plain JSON over HTTP', () => {
        expectTypeOf<DeferStreamQuery>().toEqualTypeOf<{
            alphaItem: { id: string } | null;
        }>();
        expectTypeOf<InProcessDeferredOf<typeof DeferStreamDocument>>().toEqualTypeOf<{
            alphaItem: { __defer_0: Deferred<{ tag: string | null }> } | null;
            alphaItems: Streamed<{ id: string }>;
        }>();
        expectTypeOf<DeferStreamQueryVariables>().toEqualTypeOf<Record<string, never>>();
        expectTypeOf<ResultOf<typeof HttpDeferStreamDocument>>().toEqualTypeOf<HttpDeferStreamQuery>();
        expectTypeOf<HttpDeferStreamQuery>().toEqualTypeOf<{
            alphaItem: ({ id: string } & ({ tag: string | null } | { tag?: never })) | null;
            alphaItems: Array<{ id: string }>;
        }>();
        expectTypeOf<VariablesOf<typeof HttpDeferStreamDocument>>().toEqualTypeOf<Record<string, never>>();
        expectTypeOf(DeferStreamDocument).toExtend<
            InProcessDocument<DeferStreamQuery, DeferStreamQueryVariables, unknown>
        >();
    });

    test('keep a document of one tree out of the other', () => {
        expectTypeOf(HttpDeferStreamDocument).not.toExtend<InProcessDocument<unknown, never>>();
        expectTypeOf<ResultOf<typeof DeferStreamDocument>>().toBeNever();
    });
});

describe.each([
    ['in-process', inProcessGql, inProcessGraphql],
    // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    ['http', httpGql, httpGraphql],
])('gql placeholder of the %s tree', (_tree, gql, graphql) => {
    test('throws when a call was not replaced at build time and names the start of the text', () => {
        const text = `query Q { ${'a '.repeat(50)}}`;

        // The generated overloads accept only the project's own operation texts, so the call takes the text as a plain string.
        expect(() => (gql as (source: string) => unknown)(text)).toThrow(
            `gql() was not replaced at build time: ${text.slice(0, 60)}`
        );
    });

    test('graphql is the same function', () => {
        expect(graphql).toBe(gql);
    });
});
