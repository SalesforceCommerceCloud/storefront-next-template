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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { analyzeOperationSources, type OperationSource } from './analyze-operation-sources';
import { loadCodegen, renderHttpTree } from './generate-http';
import { generatedHeader } from './generated-header';
import { DEFAULT_SCALAR_TYPES } from './operation-shape';

/** What the mocked `codegen` throws; unset, it runs the real one. */
const failure = vi.hoisted(() => ({ thrown: undefined as { value: unknown } | undefined }));

vi.mock('@graphql-codegen/core', async (importOriginal) => {
    const original = await importOriginal<typeof import('@graphql-codegen/core')>();
    return {
        ...original,
        codegen: (options: Parameters<typeof original.codegen>[0]) => {
            // A thrown non-Error value is a case under test.
            if (failure.thrown) throw failure.thrown.value;
            return original.codegen(options);
        },
    };
});

beforeEach(() => {
    failure.thrown = undefined;
});

const schema = buildSchema(`
    directive @defer(if: Boolean! = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT
    directive @stream(if: Boolean! = true, label: String, initialCount: Int = 0) on FIELD
    scalar Money
    enum Color { RED GREEN }
    input Filter { color: Color }
    type Product { id: ID! name: String price: Money color: Color }
    union Result = Product
    type Query { product(id: ID!, filter: Filter): Product products(ids: [String!]!): [Product!]! result: Result }
    type Mutation { rename(id: ID!, name: String!): Product }
`);

const render = (
    sources: OperationSource[],
    options: { scalars?: Record<string, string>; graphqlModule?: string | readonly string[] } = {}
) =>
    renderHttpTree({
        operations: analyzeOperationSources({ schema, sources }),
        schema,
        scalars: { Money: 'string', ...DEFAULT_SCALAR_TYPES, ...options.scalars },
        header: generatedHeader(2026),
        graphqlModule: options.graphqlModule,
    });

const operationText = (name: string) => `query ${name} { products(ids: []) { id } }`;

describe('renderHttpTree', () => {
    it('exports the Codegen names plus the HTTP request values', async () => {
        const { files } = await render([
            { file: 'a.graphql', text: 'query GetProduct($id: ID!) { product(id: $id) { id name } }' },
        ]);
        expect(Object.keys(files).sort()).toEqual(['GetProduct.ts', 'gql.ts', 'index.ts']);
        const module = files['GetProduct.ts'] as string;
        expect(module).toContain('Generated from the GraphQL operation documents');
        expect(module).toContain('export type GetProductQuery = ');
        expect(module).toContain('export type GetProductQueryVariables = ');
        expect(module).toContain('export const GetProductDocument = {"kind":"Document"');
        expect(module).toContain('import type { DocumentTypeDecoration } from "@graphql-typed-document-node/core";');
        expect(module).toMatch(
            /import type \{ TypedDocumentNode as DocumentNode \} from '@graphql-typed-document-node\/core';/
        );
        expect(module).toContain(
            'export const GetProductFetch = { query: "query GetProduct($id: ID!) {\\n  product(id: $id) {\\n    id\\n    name\\n  }\\n}" } as DocumentTypeDecoration<GetProductQuery, GetProductQueryVariables> & { readonly query: string };'
        );
        expect(module).toMatch(/export const GetProductId = "[0-9a-f]{64}";/);
        expect(module).toContain(
            'export const GetProductPersisted = { extensions: { persistedQuery: { version: 1, sha256Hash: GetProductId } } } as DocumentTypeDecoration<GetProductQuery, GetProductQueryVariables> & { readonly extensions: { readonly persistedQuery: { readonly version: 1; readonly sha256Hash: string } } };'
        );
        expect(module.endsWith('\n')).toBe(true);
        expect(module.endsWith('\n\n')).toBe(false);
    });

    it('models @defer as a union of the present and the absent fields and keeps @stream an array', async () => {
        const module = (
            await render([
                {
                    file: 'a.graphql',
                    text: 'query D($id: ID!) { product(id: $id) { id ... @defer { name } } products(ids: []) @stream { id } }',
                },
            ])
        ).files['D.ts'] as string;
        expect(module).toContain('({ name: string | null } | { name?: never })');
        expect(module).toContain('products: Array<{ id: string }>');
        expect(module).not.toContain('Deferred');
        expect(module).not.toContain('Streamed');
    });

    it('names mutations, pascal-cases the names and keeps the module file name', async () => {
        const { files } = await render([
            {
                file: 'a.graphql',
                text: 'mutation renameIt($id: ID!, $name: String!) { rename(id: $id, name: $name) { id } }',
            },
        ]);
        const module = files['renameIt.ts'] as string;
        expect(module).toContain('export type RenameItMutation = ');
        expect(module).toContain('export type RenameItMutationVariables = ');
        expect(module).toContain('export const RenameItDocument = ');
        expect(module).toContain('export const RenameItFetch = ');
        expect(files['index.ts']).toContain('"./renameIt"');
    });

    it('applies the scalar map', async () => {
        const module = (
            await render([{ file: 'a.graphql', text: 'query Q($id: ID!) { product(id: $id) { price } }' }], {
                scalars: { Money: 'Cents' },
            })
        ).files['Q.ts'] as string;
        expect(module).toContain('price: Cents | null');
        expect(module).toContain('id: string');
    });

    it('types a scalar without a mapping as unknown, like Codegen', async () => {
        const module = renderHttpTree({
            operations: analyzeOperationSources({
                schema,
                sources: [{ file: 'q.graphql', text: 'query Q($id: ID!) { product(id: $id) { price } }' }],
            }),
            schema,
            scalars: { ...DEFAULT_SCALAR_TYPES },
            header: generatedHeader(2026),
        });
        expect((await module).files['Q.ts']).toContain('price: unknown');
    });

    it.each([
        ['an error', new Error('plugin failed'), /^q\.graphql: Q: plugin failed$/],
        ['a value that is not an error', 'plugin failed', /^q\.graphql: Q: plugin failed$/],
    ])('fails with the source file when Codegen throws %s', async (_name, thrown, message) => {
        failure.thrown = { value: thrown };
        const failing = renderHttpTree({
            operations: analyzeOperationSources({
                schema,
                sources: [{ file: 'q.graphql', text: operationText('Q') }],
            }),
            schema,
            scalars: { ...DEFAULT_SCALAR_TYPES },
            header: generatedHeader(2026),
        });
        await expect(failing).rejects.toMatchObject({ message: expect.stringMatching(message), cause: thrown });
    });

    it('generates the operations the in-process executor rejects', async () => {
        const { files } = await render([{ file: 'a.graphql', text: 'query R { result { ... on Product { id } } }' }]);
        expect(files['R.ts']).toContain('export const RDocument = ');
    });

    it('keeps the types of fragments and enums in the module and out of the index', async () => {
        const { files } = await render([
            { file: 'f.graphql', text: 'fragment P on Product { id color }' },
            { file: 'a.graphql', text: 'query A($f: Filter) { product(id: "1", filter: $f) { ...P } }' },
            { file: 'b.graphql', text: 'query B { product(id: "2") { ...P } }' },
        ]);
        expect(files['A.ts']).toContain('export type PFragment = ');
        expect(files['B.ts']).toContain('export type PFragment = ');
        expect(files['index.ts']).not.toContain('export *');
        expect(files['index.ts']).not.toContain('PFragment');
        expect(files['index.ts']).toBe(
            `${generatedHeader(2026)}export { type AQuery, type AQueryVariables, ADocument, AFetch, AId, APersisted } from "./A";\nexport { type BQuery, type BQueryVariables, BDocument, BFetch, BId, BPersisted } from "./B";\n`
        );
    });

    it('produces an empty index without operations', async () => {
        expect(
            (await render([{ file: 'a.graphql', text: 'fragment P on Product { id }' }])).files['index.ts']
        ).toContain('export {};');
    });

    it('declares gql overloads for the inline operations of the tree only', async () => {
        const { files } = await render(
            [
                { file: 'src/a.ts', line: 3, text: operationText('InHttp'), inline: true, module: '@/http/gql' },
                { file: 'src/b.ts', line: 3, text: operationText('Other'), inline: true, module: '@/in-process/gql' },
                { file: 'c.graphql', text: operationText('FromFile') },
            ],
            { graphqlModule: '@/http/gql' }
        );
        const module = files['gql.ts'] as string;
        expect(module).toContain('import type { InHttpDocument } from "./InHttp";');
        expect(module).not.toContain('Other');
        expect(module).not.toContain('FromFile');
    });

    it('declares gql overloads for the inline operations of every listed module', async () => {
        const { files } = await render(
            [
                { file: 'src/a.ts', line: 3, text: operationText('Alias'), inline: true, module: '@/http/gql' },
                { file: 'src/b.ts', line: 3, text: operationText('Relative'), inline: true, module: './src/http/gql' },
                { file: 'src/c.ts', line: 3, text: operationText('Other'), inline: true, module: '@/in-process/gql' },
            ],
            { graphqlModule: ['@/http/gql', './src/http/gql'] }
        );
        const module = files['gql.ts'] as string;
        expect(module).toContain('import type { AliasDocument } from "./Alias";');
        expect(module).toContain('import type { RelativeDocument } from "./Relative";');
        expect(module).not.toContain('Other');
    });

    it('keeps the identity independent of the header year', async () => {
        const sources = [{ file: 'a.graphql', text: operationText('A') }];
        const id = (module: string) => /export const AId = "([0-9a-f]+)"/.exec(module)?.[1];
        const a = await render(sources);
        const operations = analyzeOperationSources({ schema, sources });
        const b = await renderHttpTree({
            operations,
            schema,
            scalars: { ...DEFAULT_SCALAR_TYPES },
            header: generatedHeader(2040),
        });
        expect(id(a.files['A.ts'] as string)).toBe(id(b.files['A.ts'] as string));
    });
});

describe('renderHttpTree index', () => {
    it('lists the modules by code unit, the order the in-process tree uses: an upper-case name before a lower-case one', async () => {
        const { files } = await render([
            { file: 'a.graphql', text: operationText('a') },
            { file: 'b.graphql', text: operationText('B') },
        ]);
        const index = files['index.ts'] as string;
        expect(index.indexOf('"./B"')).toBeGreaterThan(-1);
        expect(index.indexOf('"./B"')).toBeLessThan(index.indexOf('"./a"'));
    });
});

describe('loadCodegen', () => {
    it('loads the Codegen packages', async () => {
        const { codegen, operations, typedDocumentNode } = await loadCodegen();
        expect(typeof codegen).toBe('function');
        expect(typeof operations.plugin).toBe('function');
        expect(typeof typedDocumentNode.plugin).toBe('function');
    });

    it('names the missing package and how to install it', async () => {
        const missing = Object.assign(new Error('Cannot find package'), { code: 'ERR_MODULE_NOT_FOUND' });
        await expect(
            loadCodegen((specifier) =>
                specifier === '@graphql-codegen/typed-document-node' ? Promise.reject(missing) : import(specifier)
            )
        ).rejects.toMatchObject({
            message: expect.stringMatching(/@graphql-codegen\/typed-document-node.*pnpm add -D/s),
            cause: missing,
        });
    });

    it('lists every package the generated output needs in the install command', async () => {
        const missing = Object.assign(new Error('Cannot find package'), { code: 'ERR_MODULE_NOT_FOUND' });
        const hint = await loadCodegen(() => Promise.reject(missing)).catch((error: Error) => error.message);
        for (const name of [
            '@graphql-codegen/core',
            '@graphql-codegen/typescript-operations',
            '@graphql-codegen/typed-document-node',
            '@graphql-codegen/visitor-plugin-common',
            '@graphql-typed-document-node/core',
        ])
            expect(hint).toContain(name);
    });

    it('rethrows any other failure of an import', async () => {
        const broken = new SyntaxError('broken module');
        await expect(loadCodegen(() => Promise.reject(broken))).rejects.toBe(broken);
    });
});
