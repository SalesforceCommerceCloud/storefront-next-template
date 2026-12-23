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
import { buildSchema, parse, GraphQLEnumType, GraphQLObjectType, GraphQLSchema } from 'graphql';
import { describe, expect, test } from 'vitest';
import {
    deliveryShapes,
    describeOperation,
    findOperation,
    scalarTs,
    UnsupportedOperationError,
} from './operation-shape';
import { printShape, printVariables } from './print-types';

export const schema = buildSchema(`
    directive @defer(if: Boolean! = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT
    directive @stream(if: Boolean! = true, label: String, initialCount: Int = 0) on FIELD
    scalar JSON
    enum Color { RED GREEN }
    input Filter { color: Color! limit: Int = 10 tags: [String!] }
    type Review { text: String! stars: Int }
    type Product {
        id: ID!
        name: String!
        color: Color
        rating: Float
        reviews: [Review!]!
        tags: [String]
        related: [Product!]
        matrix: [[Int!]!]
        meta: JSON
    }
    type Query {
        product(id: ID): Product
        products(filter: Filter): [Product!]!
        ping: Boolean!
    }
    interface Node { id: ID! }
    type Order implements Node { id: ID! }
    extend type Query { node: Node }
`);

const shapeOf = (query: string, operationName?: string) =>
    printShape(describeOperation({ schema, document: parse(query), operationName }));

describe('describeOperation', () => {
    test('rejects fragment-only documents when no operation name is supplied', () => {
        expect(() => findOperation(parse('fragment F on Query { ping }'))).toThrow('Unknown operation "".');
    });
    test('represents an empty enum as never when analyzing an unvalidated schema', () => {
        const empty = new GraphQLEnumType({ name: 'Empty', values: {} });
        const emptySchema = new GraphQLSchema({
            query: new GraphQLObjectType({ name: 'Query', fields: { value: { type: empty } } }),
        });
        expect(printShape(describeOperation({ schema: emptySchema, document: parse('{ value }') }))).toBe(
            '{ value: never | null; }'
        );
    });
    test('analyzes an unvalidated object field without a selection set as an empty backing shape', () => {
        expect(shapeOf('{ product }')).toBe('{ product: Record<string, never> | null; }');
    });
    test.each(['mutation', 'subscription'])('reports absent %s roots', (operation) => {
        expect(() => describeOperation({ schema, document: parse(`${operation} Missing { ping }`) })).toThrow(
            `The schema has no ${operation} type.`
        );
    });
    test('uses a replacement custom scalar mapping rather than silently merging defaults', () => {
        const custom = buildSchema('scalar Money type Query { price: Money! name: String! }');
        expect(
            printShape(
                describeOperation({
                    schema: custom,
                    document: parse('{ price }'),
                    scalars: { Money: 'string | number' },
                })
            )
        ).toBe('{ price: (string | number); }');
        expect(() =>
            describeOperation({ schema: custom, document: parse('{ name }'), scalars: { Money: 'number' } })
        ).toThrow(/scalar "String" has no TypeScript type/);
    });
    test('definite exclusion wins over a variable directive without making the remaining fields optional', () => {
        expect(
            shapeOf(
                'query Q($show: Boolean!) { ping @skip(if: true) @include(if: $show) product @skip(if: $show) @include(if: false) { id } }'
            )
        ).toBe('Record<string, never>');
        expect(shapeOf('{ ping @skip(if: false) @include(if: true) }')).toBe('{ ping: boolean; }');
    });
    test('inherits variable conditions through named and inline fragments', () => {
        expect(
            shapeOf('query Q($show: Boolean!) { ...F @include(if: $show) } fragment F on Query { ... { ping } }')
        ).toBe('{ ping?: boolean; }');
    });
    test('types a @defer under a variable @skip / @include as an optional Deferred', () => {
        expect(shapeOf('query Q($show: Boolean!) { ... @include(if: $show) { ... @defer { ping } } }')).toBe(
            '{ ping?: Deferred<boolean>; }'
        );
        expect(shapeOf('query Q($s: Boolean!) { ... @defer @skip(if: $s) { product { id } } }')).toBe(
            '{ product?: Deferred<{ id: string; } | null>; }'
        );
    });
    test('types @defer(if: $variable) as the plain value or a Deferred', () => {
        expect(shapeOf('query Q($d: Boolean!) { ... @defer(if: $d) { ping } }')).toBe(
            '{ ping: boolean | Deferred<boolean>; }'
        );
        expect(shapeOf('query Q($d: Boolean!) { ... @defer(if: $d) { product { id } } }')).toBe(
            '{ product: { id: string; } | null | Deferred<{ id: string; } | null>; }'
        );
        expect(shapeOf('query Q($d: Boolean! = true) { ...F @defer(if: $d) } fragment F on Query { ping }')).toBe(
            '{ ping: boolean | Deferred<boolean>; }'
        );
    });
    test('combines a variable @defer(if:) with a variable @include', () => {
        expect(shapeOf('query Q($d: Boolean!, $s: Boolean!) { ... @defer(if: $d) @include(if: $s) { ping } }')).toBe(
            '{ ping?: boolean | Deferred<boolean>; }'
        );
    });
    test('keeps a field plain when a variable @defer(if:) only repeats it', () => {
        expect(shapeOf('query Q($d: Boolean!) { ping ... @defer(if: $d) { ping } }')).toBe('{ ping: boolean; }');
    });
    test('rejects conflicting aliased fields even without a validation pass', () => {
        expect(() => shapeOf('{ same: ping same: product { id } }')).toThrow(
            '"same" selects different fields under one response key.'
        );
    });
    test('rejects non-boolean directive literals in standalone shape analysis', () => {
        expect(() => shapeOf('{ ping @include(if: 1) }')).toThrow(
            '@include: the "if" argument must be a boolean or a variable.'
        );
    });
    test('types scalars, enums, custom scalars and nullability', () => {
        expect(shapeOf('{ ping product { id name color meta tags } }')).toBe(
            '{ ping: boolean; product: { id: string; name: string; color: ("RED" | "GREEN") | null; meta: unknown | null; tags: Array<string | null> | null; } | null; }'
        );
    });

    test('types lists of objects and nested lists', () => {
        expect(shapeOf('{ products { reviews { text stars } matrix } }')).toBe(
            '{ products: Array<{ reviews: Array<{ text: string; stars: number | null; }>; matrix: Array<Array<number>> | null; }>; }'
        );
    });

    test('uses the alias as the key and types __typename as the type name', () => {
        expect(shapeOf('{ p: product { kind: __typename title: name } }')).toBe(
            '{ p: { kind: "Product"; title: string; } | null; }'
        );
    });

    test('flattens fragments on the same type', () => {
        expect(shapeOf('{ product { ...F ... on Product { rating } } } fragment F on Product { id }')).toBe(
            '{ product: { id: string; rating: number | null; } | null; }'
        );
    });

    test('merges the same key selected twice', () => {
        expect(shapeOf('{ product { reviews { text } } product { reviews { stars } } }')).toBe(
            '{ product: { reviews: Array<{ text: string; stars: number | null; }>; } | null; }'
        );
    });

    test('is a Deferred for a field that only exists in a @defer fragment', () => {
        expect(shapeOf('{ ping ... @defer { product { id } } }')).toBe(
            '{ ping: boolean; product: Deferred<{ id: string; } | null>; }'
        );
    });

    test('defers a named fragment spread', () => {
        expect(shapeOf('{ ...F @defer } fragment F on Query { ping }')).toBe('{ ping: Deferred<boolean>; }');
    });

    test('treats @defer(if: false) as plain and @defer(if: true) as deferred', () => {
        expect(shapeOf('{ ... @defer(if: false) { ping } }')).toBe('{ ping: boolean; }');
        expect(shapeOf('{ ... @defer(if: true) { ping } }')).toBe('{ ping: Deferred<boolean>; }');
    });

    test('is Streamed for the outermost list of a @stream field only', () => {
        expect(shapeOf('{ products @stream(initialCount: 1) { id } }')).toBe(
            '{ products: Streamed<{ id: string; }>; }'
        );
        expect(shapeOf('{ product { matrix @stream } }')).toBe(
            '{ product: { matrix: Streamed<Array<number>> | null; } | null; }'
        );
    });

    test('ignores @stream(if: false)', () => {
        expect(shapeOf('{ products @stream(if: false) { id } }')).toBe('{ products: Array<{ id: string; }>; }');
    });

    test('is a plain list or Streamed for @stream(if: $variable)', () => {
        expect(shapeOf('query ($s: Boolean!) { products @stream(if: $s) { id } }')).toBe(
            '{ products: Array<{ id: string; }> | Streamed<{ id: string; }>; }'
        );
        expect(shapeOf('query ($s: Boolean!) { product { matrix @stream(if: $s) } }')).toBe(
            '{ product: { matrix: Array<Array<number>> | Streamed<Array<number>> | null; } | null; }'
        );
    });

    test('is Streamed when one of several nodes of the key streams unconditionally', () => {
        expect(shapeOf('query ($s: Boolean!) { products @stream(if: $s) { id } products @stream { id } }')).toBe(
            '{ products: Streamed<{ id: string; }>; }'
        );
        expect(
            shapeOf('query ($s: Boolean!) { products @stream(if: false) { id } products @stream(if: $s) { id } }')
        ).toBe('{ products: Array<{ id: string; }> | Streamed<{ id: string; }>; }');
    });

    test('combines a variable @stream with @defer', () => {
        expect(shapeOf('query ($s: Boolean!) { ... @defer { products @stream(if: $s) { id } } }')).toBe(
            '{ products: Deferred<Array<{ id: string; }> | Streamed<{ id: string; }>>; }'
        );
    });

    test('combines @defer and @stream', () => {
        expect(shapeOf('{ ... @defer { products @stream(initialCount: 1) { id } } }')).toBe(
            '{ products: Deferred<Streamed<{ id: string; }>>; }'
        );
    });

    test('keeps branch-specific fields optional when conditional spreads merge a list', () => {
        const document = parse(`query Alternate($show: Boolean!) {
            ... @include(if: $show) { products { name ... @defer(label: "info") { rating } } }
            ... @skip(if: $show) { products { id } }
        }`);
        const { data, deferred } = deliveryShapes(describeOperation({ schema, document }));
        expect(printShape(data)).toBe('{ products?: Array<{ name?: string; id?: string; }>; }');
        expect(deferred && printShape(deferred)).toContain('products?: Array<{ info?: Deferred<');
    });

    test('keeps a shared eager key required when an alternative also defers it', () => {
        const document = parse(`query Shared($show: Boolean!) {
            product @include(if: $show) { id ... @defer(label: "info") { id name } }
            product @skip(if: $show) { id }
        }`);
        const { data, deferred } = deliveryShapes(describeOperation({ schema, document }));
        expect(printShape(data)).toBe('{ product?: { id: string; } | null; }');
        expect(deferred && printShape(deferred)).toBe(
            '{ product?: { info?: Deferred<{ id: string; name: string; }>; } | null; }'
        );
    });

    test('makes nested deferred paths optional when a different branch supplies the parent', () => {
        const document = parse(`query Alternate($show: Boolean!) {
            product @include(if: $show) {
                id
                ... @defer(label: "info") {
                    reviews { stars ... @defer(label: "details") { text } }
                    tags @stream(initialCount: 1)
                }
            }
            product @skip(if: $show) { id }
        }`);
        const { deferred } = deliveryShapes(describeOperation({ schema, document }));
        const output = deferred && printShape(deferred);
        expect(output).toContain('reviews?: Deferred<Array<{ details: Deferred<{ text: string; }>; }>>;');
        expect(output).toContain('tags?: Deferred<Streamed<string | null> | null>;');
        expect(output).toContain('info?: Deferred<{ reviews: Array<{ stars: number | null; }>; }>;');
    });

    test('keeps nested labels required once a single conditional parent is present', () => {
        const document = parse(`query Single($show: Boolean!) {
            product @include(if: $show) { id ... @defer(label: "info") { name } }
        }`);
        const { deferred } = deliveryShapes(describeOperation({ schema, document }));
        expect(deferred && printShape(deferred)).toBe('{ product?: { info: Deferred<{ name: string; }>; } | null; }');
    });

    test('makes a field optional under a variable @skip / @include', () => {
        expect(shapeOf('query ($s: Boolean!) { ping product @skip(if: $s) { id } }')).toBe(
            '{ ping: boolean; product?: { id: string; } | null; }'
        );
        expect(shapeOf('{ ping @skip(if: true) product { id } }')).toBe('{ product: { id: string; } | null; }');
    });

    test('resolves a nested @defer below the deferred object', () => {
        expect(shapeOf('{ ... @defer { product { id ... @defer { rating } } } }')).toBe(
            '{ product: Deferred<{ id: string; rating: Deferred<number | null>; } | null>; }'
        );
    });

    test('types the fields of a @defer nested at the same object level as Deferred', () => {
        expect(shapeOf('{ ... @defer { ping ... @defer { product { id } } } }')).toBe(
            '{ ping: Deferred<boolean>; product: Deferred<{ id: string; } | null>; }'
        );
        expect(shapeOf('query ($d: Boolean!) { ... @defer { ping ... @defer(if: $d) { product { id } } } }')).toBe(
            '{ ping: Deferred<boolean>; product: { id: string; } | null | Deferred<{ id: string; } | null>; }'
        );
    });

    test('types a leaf field that only exists in several @defer fragments as Deferred', () => {
        expect(shapeOf('{ ... @defer { ping } ... @defer { ping } }')).toBe('{ ping: Deferred<boolean>; }');
        expect(shapeOf('{ ... @defer { ping ... @defer { ping } } }')).toBe('{ ping: Deferred<boolean>; }');
    });

    test('types a leaf field of several fragments as plain-or-Deferred when one @defer(if:) is a variable', () => {
        expect(shapeOf('query ($d: Boolean!) { ... @defer { ping } ... @defer(if: $d) { ping } }')).toBe(
            '{ ping: boolean | Deferred<boolean>; }'
        );
        expect(shapeOf('query ($d: Boolean!) { ... @defer(if: $d) { ping } ... @defer(if: $d) { ping } }')).toBe(
            '{ ping: boolean | Deferred<boolean>; }'
        );
    });

    test('selects an operation by name', () => {
        expect(shapeOf('query A { ping } query B { product { id } }', 'B')).toBe(
            '{ product: { id: string; } | null; }'
        );
    });

    describe('rejects what the document does not determine', () => {
        const cases: Array<[string, string]> = [
            ['an interface selection', '{ node { id } }'],
            ['a fragment on another type', '{ product { ... on Review { text } } }'],
            [
                'an object field only in several @defer fragments',
                '{ ... @defer { product { id } } ... @defer { product { name } } }',
            ],
            [
                'a @stream list in several @defer fragments',
                '{ product { ... @defer { matrix @stream } ... @defer { matrix @stream } } }',
            ],
            [
                'an object selected outside and inside a @defer',
                '{ product { name } ... @defer { product { rating } } }',
            ],
            [
                'an object selected outside and inside a @defer with a nested @defer',
                '{ product { id } ... @defer { product { ... @defer { name } } } }',
            ],
            [
                'an object selected outside and inside a @defer(if: $variable)',
                'query Q($d: Boolean!) { product { name } ... @defer(if: $d) { product { rating } } }',
            ],
            [
                'an object selected outside and inside a @defer through a fragment',
                '{ product { name } ...F } fragment F on Query { ... @defer { product { rating } } }',
            ],
            [
                'an object selected under variable conditions outside and inside a @defer',
                'query ($a: Boolean!, $b: Boolean!) { product @include(if: $a) { id } ... @defer { product @include(if: $b) { id } } }',
            ],
            [
                'a list selected under variable conditions outside and inside a @defer',
                'query ($s: Boolean!, $i: Boolean!) { product { related @skip(if: $s) { id } ... @defer @include(if: $i) { related { name } } } }',
            ],
            ['a mixed conditional key', 'query ($s: Boolean!) { ping ping @skip(if: $s) }'],
            ['introspection fields', '{ __schema { queryType { name } } }'],
            ['an unknown field', '{ nope }'],
            ['an unknown fragment', '{ ...Missing }'],
            ['an unknown operation', '{ ping }'],
        ];
        test.each(cases)('%s', (name, query) => {
            const run = () =>
                describeOperation({
                    schema,
                    document: parse(query),
                    operationName: name === 'an unknown operation' ? 'Nope' : undefined,
                });
            expect(run).toThrow(UnsupportedOperationError);
        });

        test.each(
            cases.filter(([name]) => name.includes('outside and inside a @defer'))
        )('%s: names the field and the way out', (_name, query) => {
            expect(() => describeOperation({ schema, document: parse(query) })).toThrow(
                /^"(product|related)" is selected outside and inside a @defer\. Select all its fields outside the @defer, or move the whole selection into it\.$/
            );
        });

        test('a custom scalar without a type mapping', () => {
            const custom = buildSchema('scalar Money type Query { price: Money }');
            expect(() => describeOperation({ schema: custom, document: parse('{ price }') })).toThrow(
                /no TypeScript type/
            );
        });
    });
});

describe('printVariables', () => {
    const variables = (query: string) => printVariables({ schema, document: parse(query) });

    test('has no variables', () => {
        expect(variables('{ ping }')).toBe('Record<string, never>');
    });

    test('requires non-null variables without a default and makes the others optional', () => {
        expect(variables('query ($id: ID!, $n: ID, $d: Boolean! = true) { ping }')).toBe(
            '{ id: string; n?: string | null; d?: boolean; }'
        );
    });

    test('expands input objects and enums', () => {
        expect(variables('query ($f: Filter) { products(filter: $f) { id } }')).toBe(
            '{ f?: { color: ("RED" | "GREEN"); limit?: number | null; tags?: Array<string> | null; } | null; }'
        );
    });

    test('rejects a self-referencing input type', () => {
        const recursive = buildSchema('input Tree { child: Tree } type Query { f(t: Tree): Int }');
        expect(() => printVariables({ schema: recursive, document: parse('query ($t: Tree) { f(t: $t) }') })).toThrow(
            /refers to itself/
        );
    });
});

describe('describeOperation: leaves that arrive by @defer', () => {
    test('types __typename that only a @defer fragment selects as Deferred, as the loader delivers it', () => {
        expect(shapeOf('{ product { id ... @defer { __typename } } }')).toBe(
            '{ product: { id: string; __typename: Deferred<"Product">; } | null; }'
        );
    });

    test('types a variable @defer(if:) of __typename as plain-or-Deferred', () => {
        expect(shapeOf('query ($d: Boolean!) { product { id ... @defer(if: $d) { __typename } } }')).toBe(
            '{ product: { id: string; __typename: "Product" | Deferred<"Product">; } | null; }'
        );
    });

    test('keeps __typename plain when it is also selected outside the @defer', () => {
        expect(shapeOf('{ product { __typename ... @defer { __typename } } }')).toBe(
            '{ product: { __typename: "Product"; } | null; }'
        );
    });

    test('types a leaf selected outside and inside a @defer, all under variable conditions, as plain-or-Deferred', () => {
        expect(
            shapeOf(
                'query ($s: Boolean!, $i: Boolean!) { product { id name @skip(if: $s) ... @defer @include(if: $i) { name } } }'
            )
        ).toBe('{ product: { id: string; name?: string | Deferred<string>; } | null; }');
        expect(
            shapeOf(
                'query ($s: Boolean!, $i: Boolean!) { product { __typename @skip(if: $s) ... @defer @include(if: $i) { __typename } } }'
            )
        ).toBe('{ product: { __typename?: "Product" | Deferred<"Product">; } | null; }');
    });
});

describe('describeOperation: a leaf delivered by several @defer fragments', () => {
    const SAME_PARENT_ONLY =
        /^"(name|__typename)" is selected in @defer fragments that neither contain each other nor have the same parent\. Select it in one fragment, or in fragments with the same parent\.$/;

    test.each([
        [
            'one fragment nested below a sibling',
            '{ product { id ... @defer { name } ... @defer { rating ... @defer { name } } } }',
        ],
        [
            'fragments nested below different siblings',
            '{ product { id ... @defer { rating ... @defer { name } } ... @defer { rating ... @defer { name } } } }',
        ],
        [
            'a fragment nested several levels below a sibling',
            '{ product { id ... @defer { name } ... @defer { rating ... @defer { id ... @defer { name } } } } }',
        ],
        ['__typename', '{ product { id ... @defer { __typename } ... @defer { rating ... @defer { __typename } } } }'],
    ])('rejects %s', (_name, query) => {
        expect(() => describeOperation({ schema, document: parse(query) })).toThrow(SAME_PARENT_ONLY);
    });

    test('accepts fragments with the same parent, however deep, and fragments that contain each other', () => {
        expect(shapeOf('{ product { id ... @defer { rating ... @defer { name } ... @defer { name } } } }')).toBe(
            '{ product: { id: string; rating: Deferred<number | null>; name: Deferred<string>; } | null; }'
        );
        expect(shapeOf('{ product { id ... @defer { name ... @defer { id ... @defer { name } } } } }')).toBe(
            '{ product: { id: string; name: Deferred<string>; } | null; }'
        );
    });

    test.each([
        [
            'a leaf',
            'query A($s: Boolean!, $i: Boolean!) { product(id: "1") { id name @skip(if: $s) ... @defer @include(if: $i) { name } ... @defer @include(if: $i) { rating ... @defer { name } } } }',
        ],
        [
            '__typename',
            'query A($s: Boolean!, $i: Boolean!) { product(id: "1") { id __typename @skip(if: $s) ... @defer @include(if: $i) { __typename } ... @defer @include(if: $i) { rating ... @defer { __typename } } } }',
        ],
    ])('rejects %s whose eager selection may be skipped by a variable', (_name, query) => {
        expect(() => describeOperation({ schema, document: parse(query) })).toThrow(SAME_PARENT_ONLY);
    });

    test('accepts any fragments when the leaf is also selected outside a @defer', () => {
        expect(shapeOf('{ product { name ... @defer { name } ... @defer { rating ... @defer { name } } } }')).toBe(
            '{ product: { name: string; rating: Deferred<number | null>; } | null; }'
        );
    });
});

describe('scalarTs', () => {
    test('returns the type text mapped to the scalar name', () => {
        expect(scalarTs('Money', { Money: 'string | number' })).toBe('string | number');
    });

    test('throws for a name without a mapping, naming the scalar and the way out', () => {
        expect(() => scalarTs('Money', { String: 'string' })).toThrow(UnsupportedOperationError);
        expect(() => scalarTs('Money', { String: 'string' })).toThrow(
            'The scalar "Money" has no TypeScript type; add it to the scalar map.'
        );
    });

    test.each([
        'constructor',
        'toString',
        'hasOwnProperty',
        'valueOf',
    ])('does not read the %s every object inherits as a mapping', (name) => {
        expect(() => scalarTs(name, {})).toThrow(`The scalar "${name}" has no TypeScript type`);
    });

    test('maps a name that Object.prototype also has once it is listed', () => {
        expect(scalarTs('constructor', { constructor: 'string' })).toBe('string');
    });
});
