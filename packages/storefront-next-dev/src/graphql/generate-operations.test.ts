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
import { buildSchema } from 'graphql';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateOperations } from './generate-operations';

const schema = buildSchema(`
    directive @defer(if: Boolean! = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT
    directive @stream(if: Boolean! = true, label: String, initialCount: Int = 0) on FIELD
    type Product { id: ID! name: String price: Float }
    type Query { product(id: ID!): Product products(ids: [String!]!): [Product!]! }
`);

const operationText = (name: string) => `query ${name} { products(ids: []) { id } }`;
type Source = { file: string; text: string; line?: number; inline?: boolean; module?: string };
const both = { inProcess: {}, http: {} };
const generate = (sources: Source[], extra: Partial<Parameters<typeof generateOperations>[0]> = {}) =>
    generateOperations({ schema, sources, copyrightYear: 2026, ...both, ...extra });

describe('generateOperations trees', () => {
    it('renders only the requested trees', async () => {
        const sources = [{ file: 'a.graphql', text: operationText('A') }];
        const inProcessOnly = await generateOperations({ schema, sources, inProcess: {}, copyrightYear: 2026 });
        expect(Object.keys(inProcessOnly.inProcess?.files ?? {}).sort()).toEqual(['A.ts', 'gql.ts', 'index.ts']);
        expect(inProcessOnly.http).toBeUndefined();
        const httpOnly = await generateOperations({ schema, sources, http: {}, copyrightYear: 2026 });
        expect(Object.keys(httpOnly.http?.files ?? {}).sort()).toEqual(['A.ts', 'gql.ts', 'index.ts']);
        expect(httpOnly.inProcess).toBeUndefined();
        const none = await generateOperations({ schema, sources, copyrightYear: 2026 });
        expect(none).toEqual({ operations: ['A'] });
    });

    it('exports the same names from both trees, apart from the HTTP request values', async () => {
        const { inProcess, http } = await generate([
            { file: 'a.graphql', text: 'query productPage($id: ID!) { product(id: $id) { id ...F } }' },
            { file: 'b.graphql', text: 'fragment F on Product { name }' },
            { file: 'c.graphql', text: 'query add_item { products(ids: []) { id } }' },
        ]);
        const names = (text: string) =>
            [...text.matchAll(/^export (?:type|const) (\w+)/gm)].map((match) => match[1] as string);
        for (const file of ['productPage.ts', 'add_item.ts']) {
            const shared = names(inProcess?.files[file] as string);
            const generated = names(http?.files[file] as string);
            // Beyond the shared names the HTTP tree has the request values and the types and documents Codegen adds.
            const httpOnly = /(?:Fetch|Id|Persisted)$|^Incremental$|Fragment(?:Doc)?$/;
            expect(generated.filter((name) => !httpOnly.test(name)).sort()).toEqual([...shared].sort());
        }
        expect(names(inProcess?.files['productPage.ts'] as string)).toEqual([
            'ProductPageQuery',
            'ProductPageQueryVariables',
            'ProductPageDocument',
        ]);
        expect(names(http?.files['add_item.ts'] as string).sort()).toEqual([
            'Add_ItemDocument',
            'Add_ItemFetch',
            'Add_ItemId',
            'Add_ItemPersisted',
            'Add_ItemQuery',
            'Add_ItemQueryVariables',
            'Incremental',
        ]);
    });

    it('lists the operations sorted and puts every one of them in the manifest', async () => {
        const result = await generate([
            { file: 'b.graphql', text: 'fragment P on Product { id name }' },
            { file: 'c.graphql', text: 'query C($id: ID!) { product(id: $id) { price } }' },
            { file: 'a.graphql', text: 'query A($ids: [String!]!) { products(ids: $ids) { ...P } }' },
        ]);
        expect(result.operations).toEqual(['A', 'C']);
        const entries = JSON.parse(result.http?.manifest ?? '[]') as Array<{ name: string; document: string }>;
        const document = (name: string) => entries.find((entry) => entry.name === name)?.document;
        expect(entries.map((entry) => entry.name).sort()).toEqual(['A', 'C']);
        expect(document('A')).toContain('fragment P on Product');
        expect(document('C')).not.toContain('fragment');
    });

    it('keeps the manifest complete when the in-process tree skips an operation', async () => {
        const unions = buildSchema('union U = A | B type A { a: Int } type B { b: Int } type Query { u: U }');
        const result = await generateOperations({
            schema: unions,
            sources: [{ file: 'u.graphql', text: 'query U { u { ... on A { a } } }' }],
            copyrightYear: 2026,
            ...both,
        });
        expect(result.inProcess?.skipped.map((skipped) => skipped.name)).toEqual(['U']);
        expect(result.inProcess?.files['U.ts']).toBeUndefined();
        expect(result.http?.files['U.ts']).toContain('export type UQuery');
        expect(result.http?.manifest).toContain('"name": "U"');
    });

    it('produces an empty manifest and indexes without operations', async () => {
        const { inProcess, http } = await generate([{ file: 'a.graphql', text: 'fragment P on Product { id }' }]);
        expect(inProcess?.files['index.ts']).toContain('export {};');
        expect(http?.files['index.ts']).toContain('export {};');
        expect(http?.manifest).toBe('[]\n');
    });

    it('keeps IDs independent of the header year', async () => {
        const sources = [{ file: 'a.graphql', text: 'query A { products(ids: []) { id } }' }];
        const first = await generateOperations({ schema, sources, http: {}, copyrightYear: 2026 });
        const second = await generateOperations({ schema, sources, http: {}, copyrightYear: 2040 });
        expect(first.http?.manifest).toBe(second.http?.manifest);
    });

    it('defaults the year, and the module the in-process types are read from', async () => {
        const sources = [{ file: 'a.graphql', text: operationText('A') }];
        const { inProcess } = await generateOperations({ schema, sources, inProcess: {} });
        expect(inProcess?.files['A.ts']).toContain(`Copyright ${new Date().getFullYear()} Salesforce, Inc.`);
        expect(inProcess?.files['A.ts']).toContain('from "@salesforce/storefront-next-runtime/graphql";');
        const custom = await generateOperations({ schema, sources, inProcess: { typesModule: '@/types' } });
        expect(custom.inProcess?.files['A.ts']).toContain('from "@/types";');
    });

    it('assigns each inline operation to the gql module of its tree', async () => {
        const inline = (module: string, text: string) => ({ file: 'src/p.ts', line: 1, text, inline: true, module });
        const { inProcess, http } = await generate(
            [inline('@/in-process/gql', operationText('Loader')), inline('@/http/gql', operationText('Client'))],
            { inProcess: { graphqlModule: '@/in-process/gql' }, http: { graphqlModule: '@/http/gql' } }
        );
        expect(inProcess?.files['gql.ts']).toContain('typeof LoaderDocument');
        expect(inProcess?.files['gql.ts']).not.toContain('ClientDocument');
        expect(http?.files['gql.ts']).toContain('typeof ClientDocument');
        expect(http?.files['gql.ts']).not.toContain('LoaderDocument');
    });
});

describe('generateOperations scalar map', () => {
    const custom = buildSchema(`
        scalar Money
        scalar JSON
        type Query { price(id: ID!): Money! raw: JSON! name: String! }
    `);
    const text = 'query Q($id: ID!) { price(id: $id) raw name }';
    const moduleFor = async (scalars?: Record<string, string>) =>
        await generateOperations({
            schema: custom,
            sources: [{ file: 'q.graphql', text }],
            scalars,
            inProcess: {},
            http: {},
            copyrightYear: 2026,
        });

    it('adds the given scalars to the defaults and hands them to both trees', async () => {
        const { inProcess, http } = await moduleFor({ Money: 'string' });
        expect(inProcess?.files['Q.ts']).toContain(
            'export type QQuery = { price: string; raw: unknown; name: string; };'
        );
        expect(inProcess?.files['Q.ts']).toContain('export type QQueryVariables = { id: string; };');
        expect(http?.files['Q.ts']).toContain('price: string');
    });

    it('lets a given scalar win over a default of the same name', async () => {
        const { inProcess } = await moduleFor({ Money: 'number', ID: 'Id', JSON: 'Json' });
        expect(inProcess?.files['Q.ts']).toContain('export type QQuery = { price: number; raw: Json; name: string; };');
        expect(inProcess?.files['Q.ts']).toContain('export type QQueryVariables = { id: Id; };');
    });

    it('rejects a custom scalar that is not mapped', async () => {
        await expect(moduleFor()).rejects.toThrow(/q\.graphql: Q: The scalar "Money" has no TypeScript type/);
    });

    it('rejects scalar names that Object.prototype also has as unmapped', async () => {
        const inherited = buildSchema('scalar constructor scalar toString type Query { a: constructor! b: toString! }');
        const generateInherited = (scalars?: Record<string, string>) =>
            generateOperations({
                schema: inherited,
                sources: [{ file: 'q.graphql', text: 'query Q { a b }' }],
                scalars,
                inProcess: {},
                copyrightYear: 2026,
            });
        await expect(generateInherited()).rejects.toThrow(
            /q\.graphql: Q: The scalar "constructor" has no TypeScript type/
        );
        expect(
            (await generateInherited({ constructor: 'string', toString: 'number' })).inProcess?.files['Q.ts']
        ).toContain('export type QQuery = { a: string; b: number; };');
    });
});

describe('generateOperations @defer rules the executor enforces', () => {
    const outside =
        'query A { products(ids: []) { id } product(id: "1") { id } ... @defer { product(id: "1") { name } } }';
    const unrelated =
        'query A { product(id: "1") { id ... @defer { name } ... @defer { price ... @defer { name } } } }';

    it.each([
        [
            'an object selected outside and inside a @defer',
            outside,
            /"product" is selected outside and inside a @defer\./,
        ],
        [
            'a leaf selected by @defer fragments that do not share a parent',
            unrelated,
            /"name" is selected in @defer fragments that neither contain each other nor have the same parent\./,
        ],
    ])('skips %s in the in-process tree and keeps it in the HTTP tree', async (_name, text, reason) => {
        const { inProcess, http } = await generate([{ file: 'a.graphql', text }]);
        expect(inProcess?.files['A.ts']).toBeUndefined();
        expect(inProcess?.skipped).toEqual([{ name: 'A', file: 'a.graphql', reason: expect.stringMatching(reason) }]);
        expect(http?.files['A.ts']).toContain('export type AQuery');
        expect(http?.manifest).toContain('"name": "A"');
    });

    it('fails for an inline operation of the in-process gql module', async () => {
        const inline = { file: 'src/p.ts', line: 4, text: outside, inline: true, module: '@/in-process/gql' };
        await expect(generate([inline], { inProcess: { graphqlModule: '@/in-process/gql' } })).rejects.toThrow(
            /^src\/p\.ts:4: A: "product" is selected outside and inside a @defer\./
        );
    });
});

describe('generateOperations analysis errors', () => {
    it.each([
        ['an anonymous operation', 'query { products(ids: []) { id } }', /needs a name/],
        ['a reserved name', 'query index { products(ids: []) { id } }', /"index" is reserved/],
        ['a schema violation', 'query A { products(ids: []) { nope } }', /a.graphql: A: .*nope/],
        ['a syntax error', 'query A {', /a.graphql: /],
        ['an unknown fragment', 'query A { products(ids: []) { ...Missing } }', /Unknown fragment "Missing"/],
    ])('rejects %s', async (_name, text, error) => {
        await expect(generate([{ file: 'a.graphql', text }])).rejects.toThrow(error);
    });

    it('rejects duplicate operations, case clashes and duplicate fragments across files', async () => {
        await expect(
            generate([
                { file: 'a.graphql', text: operationText('A') },
                { file: 'b.graphql', text: operationText('A') },
            ])
        ).rejects.toThrow(/"A" is defined in a.graphql and b.graphql/);
        await expect(
            generate([
                { file: 'a.graphql', text: operationText('Abc') },
                { file: 'b.graphql', text: operationText('ABC') },
            ])
        ).rejects.toThrow(/differ only in case/);
        const fragment = 'fragment F on Product { id }';
        await expect(
            generate([
                { file: 'a.graphql', text: fragment },
                { file: 'b.graphql', text: fragment },
            ])
        ).rejects.toThrow(/fragment "F" is defined in a.graphql and b.graphql/);
    });

    it('rejects operation names that cannot form a portable filename', async () => {
        await expect(generate([{ file: 'a.graphql', text: operationText('CON') }])).rejects.toThrow(
            /portable module filename/
        );
    });
});

describe('generateOperations against a schema with project extensions', () => {
    const extended = buildSchema(`
        type Product { id: ID! }
        type Query { product(id: ID!): Product }
        extend type Query { loyaltyPoints: Int! }
    `);

    it('types an operation that selects an extension field', async () => {
        const { inProcess } = await generateOperations({
            schema: extended,
            sources: [{ file: 'a.graphql', text: 'query Points { loyaltyPoints }' }],
            inProcess: {},
            copyrightYear: 2026,
        });
        expect(inProcess?.files['Points.ts']).toContain('export type PointsQuery = { loyaltyPoints: number; };');
    });

    it('rejects the same operation when the schema lacks the extension', async () => {
        await expect(
            generateOperations({
                schema,
                sources: [{ file: 'a.graphql', text: 'query Points { loyaltyPoints }' }],
                inProcess: {},
                copyrightYear: 2026,
            })
        ).rejects.toThrow(/loyaltyPoints/);
    });
});

const CONSUMER_SCHEMA = buildSchema(`
    directive @defer(if: Boolean! = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT
    directive @stream(if: Boolean! = true, label: String, initialCount: Int = 0) on FIELD
    type Product { id: ID! name: String! reviews: [String!]! }
    type Query { product(id: ID!): Product }
    type Mutation { rename(id: ID!, name: String!): Product }
`);

const INLINE_TEXT = 'query Inline { product(id: "1") { id } }';

const CONSUMER_SOURCES = [
    {
        file: 'a.graphql',
        text: 'query productPage($id: ID!) { product(id: $id) { id ... @defer { name } reviews @stream } }',
    },
    {
        file: 'b.graphql',
        text: 'mutation rename_product($id: ID!, $name: String!) { rename(id: $id, name: $name) { id name } }',
    },
    { file: 'src/p.ts', line: 3, text: INLINE_TEXT, inline: true, module: '@/in-process/gql' },
    { file: 'src/q.ts', line: 3, text: INLINE_TEXT.replace('Inline', 'Remote'), inline: true, module: '@/http/gql' },
];

const COMPILER_OPTIONS: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
};

let directory: string;

/** The compile errors of the consumer module, which imports the generated trees next to it. */
function diagnostics(consumer: string): string[] {
    const file = join(directory, 'consumer.ts');
    writeFileSync(file, consumer);
    return ts
        .getPreEmitDiagnostics(ts.createProgram([file], COMPILER_OPTIONS))
        .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
}

const PRELUDE = `
import type { Deferred, InProcessDeferredOf, InProcessDocument, InProcessResultOf, InProcessVariablesOf, Streamed } from '@salesforce/storefront-next-runtime/graphql';
import type { ResultOf, TypedDocumentNode, VariablesOf } from '@graphql-typed-document-node/core';
import type { DocumentNode } from 'graphql';
import { ProductPageDocument as InProcessProductPage, type ProductPageQuery as InProcessProductPageQuery, type ProductPageQueryVariables as InProcessProductPageVariables } from './in-process';
import { ProductPageDocument as HttpProductPage, ProductPageFetch, ProductPagePersisted, type ProductPageQuery as HttpProductPageQuery, type ProductPageQueryVariables as HttpProductPageVariables } from './http';
import { Rename_ProductDocument as InProcessRename, type Rename_ProductMutation as InProcessRenameMutation } from './in-process';
import { Rename_ProductDocument as HttpRename, type Rename_ProductMutation as HttpRenameMutation } from './http';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
declare function execute<R, V, D>(operation: { query: InProcessDocument<R, V, D>; variables?: V }): R;
declare const plain: DocumentNode;
`;

beforeAll(async () => {
    const cache = join(import.meta.dirname, '../../node_modules/.cache');
    mkdirSync(cache, { recursive: true });
    directory = mkdtempSync(join(cache, 'transport-types-'));
    const { inProcess, http } = await generateOperations({
        schema: CONSUMER_SCHEMA,
        sources: CONSUMER_SOURCES,
        copyrightYear: 2026,
        inProcess: { graphqlModule: '@/in-process/gql' },
        http: { graphqlModule: '@/http/gql' },
    });
    for (const [name, tree] of [
        ['in-process', inProcess],
        ['http', http],
    ] as const) {
        mkdirSync(join(directory, name));
        for (const [file, text] of Object.entries(tree?.files ?? {})) writeFileSync(join(directory, name, file), text);
    }
});

afterAll(() => rmSync(directory, { recursive: true, force: true }));

// The first compile loads the TypeScript libraries from disk, which takes longer than the default on a cold Windows run
// and on a loaded CI runner.
describe('generateOperations trees as seen by their consumers', { timeout: 30_000 }, () => {
    it('compile on their own, with the same export names', () => {
        expect(diagnostics(PRELUDE)).toEqual([]);
    });

    it('type each document with the model of its transport', () => {
        expect(
            diagnostics(`${PRELUDE}
            const inProcessResult: Equal<InProcessResultOf<typeof InProcessProductPage>, InProcessProductPageQuery> = true;
            const inProcessVariables: Equal<InProcessVariablesOf<typeof InProcessProductPage>, InProcessProductPageVariables> = true;
            const httpResult: Equal<ResultOf<typeof HttpProductPage>, HttpProductPageQuery> = true;
            const httpVariables: Equal<VariablesOf<typeof HttpProductPage>, HttpProductPageVariables> = true;
            const fetchResult: Equal<ResultOf<typeof ProductPageFetch>, HttpProductPageQuery> = true;
            const persistedResult: Equal<ResultOf<typeof ProductPagePersisted>, HttpProductPageQuery> = true;
            const typed: TypedDocumentNode<HttpProductPageQuery, HttpProductPageVariables> = HttpProductPage;
            const modelsDiffer: Equal<InProcessProductPageQuery, HttpProductPageQuery> = false;
            const streamedInProcess: Equal<NonNullable<InProcessDeferredOf<typeof InProcessProductPage>['product']>['reviews'], Streamed<string>> = true;
            const streamedHttp: Equal<NonNullable<HttpProductPageQuery['product']>['reviews'], Array<string>> = true;
            const deferredInProcess: Equal<NonNullable<InProcessDeferredOf<typeof InProcessProductPage>['product']>['__defer_0'], Deferred<{name:string}>> = true;
            const mutation: Equal<InProcessRenameMutation, HttpRenameMutation> = true;
            void [inProcessResult, inProcessVariables, httpResult, httpVariables, fetchResult, persistedResult, typed, modelsDiffer, streamedInProcess, streamedHttp, deferredInProcess, mutation];
        `)
        ).toEqual([]);
    });

    it('lets execute run in-process documents only', () => {
        expect(
            diagnostics(`${PRELUDE}
            const accepted: InProcessProductPageQuery = execute({ query: InProcessProductPage, variables: { id: '1' } });
            const mutation: InProcessRenameMutation = execute({ query: InProcessRename, variables: { id: '1', name: 'n' } });
            // @ts-expect-error A document of the HTTP tree has no in-process result model.
            execute({ query: HttpProductPage });
            // @ts-expect-error A document of the HTTP tree has no in-process result model.
            execute({ query: HttpRename });
            // @ts-expect-error A plain DocumentNode has no result model.
            execute({ query: plain });
            // @ts-expect-error The variables must match the operation.
            execute({ query: InProcessProductPage, variables: { id: 1 } });
            void [accepted, mutation];
        `)
        ).toEqual([]);
    });

    it('gives an in-process document no result type for an HTTP client', () => {
        expect(
            diagnostics(`${PRELUDE}
            const noResult: Equal<ResultOf<typeof InProcessProductPage>, never> = true;
            void noResult;
        `)
        ).toEqual([]);
    });

    it('types an inline call through the gql module of its tree, and rejects any other text', () => {
        expect(
            diagnostics(`${PRELUDE}
            import { gql as inProcessGql } from './in-process/gql';
            import { gql as httpGql } from './http/gql';
            import { InlineDocument } from './in-process';
            import { RemoteDocument } from './http';
            const document = inProcessGql('${INLINE_TEXT}');
            const sameDocument: Equal<typeof document, typeof InlineDocument> = true;
            const remote = httpGql('${INLINE_TEXT.replace('Inline', 'Remote')}');
            const sameRemote: Equal<typeof remote, typeof RemoteDocument> = true;
            // @ts-expect-error Only the exact text of an inline operation of the tree is accepted.
            inProcessGql('query Other { product(id: "1") { id } }');
            // @ts-expect-error The in-process tree has no overload for an operation of the HTTP tree.
            inProcessGql('${INLINE_TEXT.replace('Inline', 'Remote')}');
            void [sameDocument, sameRemote];
        `)
        ).toEqual([]);
    });
});
