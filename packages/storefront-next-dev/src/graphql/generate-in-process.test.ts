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
import { describe, expect, it } from 'vitest';
import { analyzeOperationSources, type OperationSource } from './analyze-operation-sources';
import { DEFAULT_TYPES_MODULE, renderInProcessTree, skippedOperationWarning } from './generate-in-process';
import { generatedHeader } from './generated-header';
import { DEFAULT_SCALAR_TYPES } from './operation-shape';

const schema = buildSchema(`
    directive @defer(if: Boolean! = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT
    directive @stream(if: Boolean! = true, label: String, initialCount: Int = 0) on FIELD
    type Product { id: ID! name: String price: Float }
    union Result = Product
    type Query { sparse: [Product]! product(id: ID!): Product products(ids: [String!]!): [Product!]! result: Result }
    type Mutation { rename(id: ID!, name: String!): Product }
`);

const render = (
    sources: OperationSource[],
    options: {
        schema?: typeof schema;
        scalars?: Record<string, string>;
        graphqlModule?: string | readonly string[];
        typesModule?: string;
    } = {}
) => {
    const target = options.schema ?? schema;
    return renderInProcessTree({
        operations: analyzeOperationSources({ schema: target, sources }),
        schema: target,
        scalars: { ...DEFAULT_SCALAR_TYPES, ...options.scalars },
        header: generatedHeader(2026),
        typesModule: options.typesModule ?? DEFAULT_TYPES_MODULE,
        graphqlModule: options.graphqlModule,
    });
};

const operationText = (name: string) => `query ${name} { products(ids: []) { id } }`;

describe('skippedOperationWarning', () => {
    it('names the operation, its file and the reason', () => {
        expect(skippedOperationWarning({ name: 'A', file: 'src/a.graphql', reason: 'is an abstract type' })).toBe(
            'GraphQL operations: A (src/a.graphql) is not in the in-process output: is an abstract type'
        );
    });
});

describe('renderInProcessTree', () => {
    it('exports result, variables and document under the names of GraphQL Code Generator', () => {
        const { files } = render([
            { file: 'a.graphql', text: 'query GetProduct($id: ID!) { product(id: $id) { id name } }' },
        ]);
        expect(Object.keys(files).sort()).toEqual(['GetProduct.ts', 'gql.ts', 'index.ts']);
        const module = files['GetProduct.ts'] as string;
        expect(module).toContain('Generated from the GraphQL operation documents');
        expect(module).toContain(
            'import type { InProcessDocument } from "@salesforce/storefront-next-runtime/graphql";'
        );
        expect(module).toContain(
            'export type GetProductQuery = { product: { id: string; name: string | null; } | null; };'
        );
        expect(module).toContain('export type GetProductQueryVariables = { id: string; };');
        expect(module).toContain('export const GetProductDocument = {"kind":"Document"');
        expect(module).toContain('as unknown as InProcessDocument<GetProductQuery, GetProductQueryVariables>;');
        expect(files['index.ts']).toContain('export * from "./GetProduct";');
    });

    it('has no HTTP exports', () => {
        const module = render([{ file: 'a.graphql', text: operationText('A') }]).files['A.ts'] as string;
        expect(module).not.toMatch(/Fetch|Persisted|AId\b/);
    });

    it('names a mutation with the Mutation suffix', () => {
        const module = render([
            {
                file: 'a.graphql',
                text: 'mutation Rename($id: ID!, $name: String!) { rename(id: $id, name: $name) { id } }',
            },
        ]).files['Rename.ts'] as string;
        expect(module).toContain('export type RenameMutation = ');
        expect(module).toContain('export type RenameMutationVariables = { id: string; name: string; };');
        expect(module).toContain('InProcessDocument<RenameMutation, RenameMutationVariables>');
    });

    it('pascal-cases a lowercase operation name but keeps its module file name', () => {
        const { files } = render([{ file: 'a.graphql', text: operationText('productPage') }]);
        expect(Object.keys(files)).toContain('productPage.ts');
        expect(files['productPage.ts']).toContain('export type ProductPageQuery = ');
        expect(files['productPage.ts']).toContain('export const ProductPageDocument = ');
        expect(files['index.ts']).toContain('export * from "./productPage";');
    });

    it('uses response paths and one promise per fragment, including aliases, list items and root labels', () => {
        const { files } = render([
            {
                file: 'product.graphql',
                text: `query Page {
            primary: product(id:"1") {id ... @defer(label:"pricing"){ amount:price name }}
            rows: products(ids:[]) {id ... @defer(label:"display"){ name }}
            ... @defer(label:"secondary"){ other: product(id:"2"){id} }
        }`,
            },
        ]);
        const page = files['Page.ts'];
        expect(page).toContain(
            'export type PageQuery = { primary: { id: string; } | null; rows: Array<{ id: string; }>; };'
        );
        expect(page).toContain(
            'primary: { pricing: Deferred<{ amount: number | null; name: string | null; }>; } | null;'
        );
        expect(page).toContain('rows: Array<{ display: Deferred<{ name: string | null; }>; }>;');
        expect(page).toContain('secondary: Deferred<{ other: { id: string; } | null; }>;');
        expect(page).toContain('InProcessDocument<PageQuery, PageQueryVariables, PageQueryDeferred>');
    });

    it('includes fields inherited across disabled defers up to the nearest active boundary', () => {
        const { files } = render([
            {
                file: 'nested.graphql',
                text: `query Nested($later: Boolean!) {
                    product(id:"1") {
                        ... @defer(label:"outer") {
                            id
                            ... @defer(label:"middle", if:$later) {
                                name
                                ... @defer(label:"inner", if:$later) {
                                    price
                                    ... @defer(label:"fixed") { other:name }
                                }
                            }
                        }
                    }
                }`,
            },
        ]);
        expect(files['Nested.ts']).toContain(
            'outer: Deferred<{ id: string; name?: string | null; price?: number | null; }>;'
        );
    });

    it('groups a defer reached through two fragment spreads once per response path', () => {
        const { files } = render([
            {
                file: 'reuse.graphql',
                text: `query Reuse($show:Boolean!) { product(id:"1") { id ...A @include(if:$show) ...B } other: product(id:"2") { ...B ...A @include(if:$show) } }
                    fragment A on Product { ...F }
                    fragment B on Product { ...F }
                    fragment F on Product { ... @defer(label:"pricing") { price } }`,
            },
        ]);
        const pricing = '{ pricing: Deferred<{ price: number | null; }>; } | null;';
        expect(files['Reuse.ts']).toContain(`product: ${pricing} other: ${pricing}`);
    });

    it('types deferred stream handles, nullable items and the disabled stream alternative', () => {
        const { files } = render([
            {
                file: 'lists.graphql',
                text: `query Lists($stream: Boolean!) {
                    sparse @stream(if:$stream) { id ... @defer(label:"info") { name } }
                    ... @defer(label:"more") {
                        products(ids:[]) @stream { id ... @defer(label:"cost") { price } }
                    }
                }`,
            },
        ]);
        const lists = files['Lists.ts'];
        expect(lists).toContain('sparse?: Array<{ id: string; } | null>;');
        expect(lists).toContain('sparse?: Array<{ info: Deferred<{ name: string | null; }>; } | null> | Streamed<');
        expect(lists).toContain(
            'products: Deferred<Streamed<{ data: { id: string; }; deferred: { cost: Deferred<{ price: number | null; }>; }; }>>;'
        );
        expect(lists).toContain('more: Deferred<Record<string, never>>;');
    });

    it('keeps a shared field required when conditional sibling fragments also select it', () => {
        const { files } = render([
            {
                file: 'siblings.graphql',
                text: `query Siblings($later:Boolean!) {
                product(id:"1") { ... @defer(label:"outer") {
                    id
                    ... @defer(label:"first",if:$later) { id name }
                    ... @defer(label:"second",if:$later) { price }
                } }
            }`,
            },
        ]);
        expect(files['Siblings.ts']).toContain(
            'outer: Deferred<{ id: string; name?: string | null; price?: number | null; }>;'
        );
    });

    it('makes a label optional when another selection can supply the same parent without it', () => {
        const { files } = render([
            {
                file: 'alternate.graphql',
                text: `query Alternate($show: Boolean!) {
                item: product(id:"1") @include(if:$show) { id ... @defer(label:"info") { title:name } }
                item: product(id:"1") @skip(if:$show) { id }
            }`,
            },
        ]);
        expect(files['Alternate.ts']).toContain('export type AlternateQuery = { item?: { id: string; } | null; };');
        expect(files['Alternate.ts']).toContain(
            'export type AlternateQueryDeferred = { item?: { info?: Deferred<{ title: string | null; }>; } | null; };'
        );
    });

    it('rejects a label that would replace a deferred child path', () => {
        const { skipped } = render([
            {
                file: 'bad.graphql',
                text: `query Bad {
            product(id:"1") {id ... @defer(label:"details"){name}}
            ... @defer(label:"product"){ products(ids:[]){id} }
        }`,
            },
        ]);
        expect(skipped[0]?.reason).toContain('conflicts with a deferred response path');
    });

    it('imports Deferred and Streamed for the operations that use them', () => {
        const { files } = render([
            {
                file: 'a.graphql',
                text: 'query D($id: ID!) { product(id: $id) { id ... @defer { name } } products(ids: []) @stream { id } }',
            },
            { file: 'b.graphql', text: 'query P { products(ids: []) { id } }' },
        ]);
        expect(files['D.ts']).toContain('import type { Deferred, Streamed, InProcessDocument } from');
        expect(files['P.ts']).not.toContain('Deferred');
    });

    it('generates optional initial fields and a fragment promise for a variable @defer(if:)', () => {
        const module = render([
            {
                file: 'a.graphql',
                text: 'query V($id: ID!, $d: Boolean!) { product(id: $id) { id ... @defer(if: $d) { name } } }',
            },
        ]).files['V.ts'] as string;
        expect(module).toContain('import type { Deferred, InProcessDocument } from');
        expect(module).toContain('name?: string | null;');
        expect(module).toContain('__defer_0?: Deferred<{ name: string | null; }>;');
    });

    it('generates optional initial and streamed branches for a variable @stream(if:)', () => {
        const module = render([
            { file: 'a.graphql', text: 'query S($s: Boolean!) { products(ids: []) @stream(if: $s) { id } }' },
        ]).files['S.ts'] as string;
        expect(module).toContain('import type { Streamed, InProcessDocument } from');
        expect(module).toContain('products?: Array<{ id: string; }>;');
        expect(module).toContain('products?: Streamed<{ id: string; }>;');
    });

    it('reads the type imports from the given module', () => {
        const module = render([{ file: 'a.graphql', text: operationText('A') }], { typesModule: '@/types' }).files[
            'A.ts'
        ] as string;
        expect(module).toContain('from "@/types";');
    });

    it('lists the modules by code unit: an upper-case name before a lower-case one', () => {
        const index = render([
            { file: 'a.graphql', text: operationText('a') },
            { file: 'b.graphql', text: operationText('B') },
        ]).files['index.ts'] as string;
        expect(index.indexOf('"./B"')).toBeLessThan(index.indexOf('"./a"'));
    });

    it('produces an empty index without operations', () => {
        expect(render([{ file: 'a.graphql', text: 'fragment P on Product { id }' }]).files['index.ts']).toContain(
            'export {};'
        );
    });

    it('applies the scalar map: added to the defaults, an entry wins over a default', () => {
        const custom = buildSchema(
            'scalar Money scalar JSON type Query { price(id: ID!): Money! raw: JSON! name: String! }'
        );
        const sources = [{ file: 'q.graphql', text: 'query Q($id: ID!) { price(id: $id) raw name }' }];
        const added = render(sources, { schema: custom, scalars: { Money: 'string' } }).files['Q.ts'];
        expect(added).toContain('export type QQuery = { price: string; raw: unknown; name: string; };');
        const replaced = render(sources, { schema: custom, scalars: { Money: 'number', ID: 'Id', JSON: 'Json' } })
            .files['Q.ts'];
        expect(replaced).toContain('export type QQuery = { price: number; raw: Json; name: string; };');
        expect(replaced).toContain('export type QQueryVariables = { id: Id; };');
        expect(() => render(sources, { schema: custom })).toThrow(
            /q\.graphql: Q: The scalar "Money" has no TypeScript type/
        );
    });

    it('rethrows a failure that is not an unsupported shape', () => {
        const failing = Object.assign(new String('string'), {
            includes() {
                throw new TypeError('scalar map unavailable');
            },
        }) as unknown as string;
        expect(() => render([{ file: 'a.graphql', text: operationText('A') }], { scalars: { ID: failing } })).toThrow(
            new TypeError('scalar map unavailable')
        );
    });
});

describe('renderInProcessTree against an operation the executor rejects', () => {
    const rejected = 'query R { result { ... on Product { id } } }';

    it('leaves the operation out of the tree and reports why', () => {
        const { files, skipped } = render([
            { file: 'a.graphql', text: rejected },
            { file: 'b.graphql', text: operationText('Fine') },
        ]);
        expect(Object.keys(files).sort()).toEqual(['Fine.ts', 'gql.ts', 'index.ts']);
        expect(files['index.ts']).not.toContain('"./R"');
        expect(skipped).toHaveLength(1);
        expect(skipped[0]).toMatchObject({ name: 'R', file: 'a.graphql' });
        expect(skipped[0]?.reason).toMatch(/\S/);
    });

    it('fails the generation for an inline call of the tree, naming the file, line and reason', () => {
        const source = { file: 'src/page.ts', line: 4, text: rejected, inline: true, module: '@/gql' };
        expect(() => render([source], { graphqlModule: '@/gql' })).toThrow(/^src\/page\.ts:4: R: /);
    });

    it('only reports an inline call that carries no module, the way Codegen supplies them, and keeps it out of gql.ts', () => {
        const source = { file: 'src/page.ts', line: 4, text: rejected, inline: true };
        const { skipped, files } = render([source], { graphqlModule: '@/gql' });
        expect(skipped.map((s) => s.name)).toEqual(['R']);
        expect(files['gql.ts']).not.toContain('RDocument');
    });

    it('only reports an inline call of the other tree', () => {
        const source = { file: 'src/page.ts', line: 4, text: rejected, inline: true, module: '@/http/gql' };
        const { skipped } = render([source], { graphqlModule: '@/in-process/gql' });
        expect(skipped.map((s) => s.name)).toEqual(['R']);
    });

    it('treats an inline call of any listed module as its own', () => {
        const source = { file: 'src/page.ts', line: 4, text: rejected, inline: true, module: './src/in-process/gql' };
        expect(() => render([source], { graphqlModule: ['@/in-process/gql', './src/in-process/gql'] })).toThrow(
            /^src\/page\.ts:4: R: /
        );
    });
});

describe('renderInProcessTree against a schema with project extensions', () => {
    const extended = buildSchema(`
        type Product { id: ID! }
        type Query { product(id: ID!): Product }
        extend type Query { loyaltyPoints: Int! }
    `);

    it('types an operation that selects an extension field', () => {
        const { files } = render([{ file: 'a.graphql', text: 'query Points { loyaltyPoints }' }], { schema: extended });
        expect(files['Points.ts']).toContain('export type PointsQuery = { loyaltyPoints: number; };');
    });
});

describe('renderInProcessTree gql module', () => {
    const inline = (line: number, text: string, module?: string) => ({
        file: 'src/page.ts',
        line,
        text,
        inline: true,
        module,
    });

    it('declares an overload per inline operation of the tree, typed as the document of the operation', () => {
        const { files } = render(
            [
                { file: 'a.graphql', text: 'query FromFile { products(ids: []) { id } }' },
                inline(9, 'query zed { products(ids: []) { id } }', '@/gql'),
                inline(3, 'query Alpha { product(id: "1") { id name } }', '@/gql'),
                inline(12, 'query Other { products(ids: []) { id } }', '@/http/gql'),
            ],
            { graphqlModule: '@/gql' }
        );
        const module = files['gql.ts'] as string;
        expect(module).toContain(
            'import type { AlphaDocument } from "./Alpha";\nimport type { ZedDocument } from "./zed";'
        );
        expect(module).toContain('(source: "query zed { products(ids: []) { id } }"): typeof ZedDocument;');
        expect(module).not.toContain('FromFile');
        expect(module).not.toContain('Other');
        expect(files['index.ts']).not.toContain('gql');
    });

    it('still generates the module of an inline operation', () => {
        const { files } = render([inline(3, 'query Alpha { products(ids: []) { id } }', '@/gql')], {
            graphqlModule: '@/gql',
        });
        expect(files['Alpha.ts']).toContain('export const AlphaDocument = ');
    });
});
