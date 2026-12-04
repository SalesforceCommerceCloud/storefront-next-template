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
import { buildSchema, type DocumentNode, Kind, parse, print } from 'graphql';
import { describe, expect, it } from 'vitest';
import { analyzeOperationSources, failOperationSource } from './analyze-operation-sources';
import { identifyOperation } from './operations-manifest';

const schema = buildSchema(`
    type Product { id: ID! name: String price: Float }
    type Query { product(id: ID!): Product products(ids: [String!]!): [Product!]! }
`);

const analyze = (sources: Array<{ file: string; text: string }>) => analyzeOperationSources({ schema, sources });

const analyzeSources = (sources: Parameters<typeof analyzeOperationSources>[0]['sources']) =>
    analyzeOperationSources({ schema, sources });

describe('failOperationSource', () => {
    it('prefixes the message with the source file', () => {
        expect(() => failOperationSource({ file: 'ops/a.graphql', text: '' }, 'broken')).toThrow(
            new Error('ops/a.graphql: broken')
        );
    });

    it('adds the line of an inline call', () => {
        expect(() => failOperationSource({ file: 'src/a.ts', text: '', line: 7, inline: true }, 'broken')).toThrow(
            new Error('src/a.ts:7: broken')
        );
    });
});

describe('analyzeOperationSources', () => {
    it('returns each operation with its assembled document and identity', () => {
        const [operation] = analyze([{ file: 'a.graphql', text: 'query A { products(ids: []) { id } }' }]);
        if (!operation) throw new Error('expected one operation');

        expect(operation.name).toBe('A');
        expect(operation.source.file).toBe('a.graphql');
        expect(print(operation.document)).toContain('products(ids: [])');
        expect(operation.identity).toEqual(identifyOperation('A', operation.document));
    });

    it('returns nothing for no sources or for sources without operations', () => {
        expect(analyze([])).toEqual([]);
        expect(analyze([{ file: 'a.graphql', text: 'fragment F on Product { id }' }])).toEqual([]);
    });

    it('includes exactly the transitive fragments, deduplicated and sorted by name', () => {
        const [operation] = analyze([
            { file: 'frags.graphql', text: 'fragment Z on Product { ...M } fragment M on Product { name } ' },
            { file: 'unused.graphql', text: 'fragment Unused on Product { price }' },
            {
                file: 'a.graphql',
                text: 'fragment B on Product { id ...M } query A { products(ids: []) { ...Z ...B } }',
            },
        ]);

        if (!operation) throw new Error('expected one operation');

        const names = operation.document.definitions.map((d) => ('name' in d ? d.name?.value : undefined));
        expect(names).toEqual(['A', 'B', 'M', 'Z']);
    });

    it('resolves fragments defined in other files regardless of the source order', () => {
        const sources = [
            { file: 'b.graphql', text: 'fragment P on Product { id }' },
            { file: 'a.graphql', text: 'query A { products(ids: []) { ...P } }' },
        ];

        expect(analyze(sources)[0]?.identity).toEqual(analyze([...sources].reverse())[0]?.identity);
    });

    it('orders operations by source file without mutating the input', () => {
        const sources = [
            { file: 'b.graphql', text: 'query B { products(ids: []) { id } }' },
            { file: 'a.graphql', text: 'query A { products(ids: []) { id } }' },
        ];

        expect(analyze(sources).map((o) => o.name)).toEqual(['A', 'B']);
        expect(sources.map((s) => s.file)).toEqual(['b.graphql', 'a.graphql']);
    });

    it('accepts operations that use @defer and @stream', () => {
        const withIncremental = buildSchema(`
            directive @defer(if: Boolean! = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT
            directive @stream(if: Boolean! = true, label: String, initialCount: Int = 0) on FIELD
            type Product { id: ID! name: String }
            type Query { products(ids: [String!]!): [Product!]! }
        `);

        const result = analyzeOperationSources({
            schema: withIncremental,
            sources: [{ file: 'a.graphql', text: 'query A { products(ids: []) @stream { id ... @defer { name } } }' }],
        });

        expect(result.map((o) => o.name)).toEqual(['A']);
    });

    it('reports syntax errors with the source file', () => {
        expect(() => analyze([{ file: 'bad.graphql', text: 'query A {' }])).toThrow(/^bad\.graphql: Syntax Error/);
    });

    it('rethrows a failure that is not a GraphQL syntax error unchanged', () => {
        const source = { file: 'bad.graphql', text: undefined as unknown as string };

        const failure = (() => {
            try {
                analyze([source]);
            } catch (error) {
                return error;
            }
        })();

        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).not.toContain('bad.graphql');
    });

    it('rejects an anonymous operation', () => {
        expect(() => analyze([{ file: 'a.graphql', text: '{ products(ids: []) { id } }' }])).toThrow(
            'a.graphql: Every operation needs a name; the name is the generated module.'
        );
    });

    it.each(['index', 'Index', 'INDEX'])('rejects the reserved operation name %s', (name) => {
        expect(() => analyze([{ file: 'a.graphql', text: `query ${name} { products(ids: []) { id } }` }])).toThrow(
            `a.graphql: The operation name "${name}" is reserved.`
        );
    });

    it('rejects an operation name that cannot form a portable module filename', () => {
        expect(() => analyze([{ file: 'a.graphql', text: 'query CON { products(ids: []) { id } }' }])).toThrow(
            'a.graphql: The operation name "CON" cannot form a portable module filename.'
        );
    });

    it('rejects an operation name whose module filename exceeds the file system limit', () => {
        const longest = 'N'.repeat(252);
        expect(analyze([{ file: 'a.graphql', text: `query ${longest} { products(ids: []) { id } }` }])).toHaveLength(1);
        const name = 'N'.repeat(253);
        expect(() => analyze([{ file: 'a.graphql', text: `query ${name} { products(ids: []) { id } }` }])).toThrow(
            `a.graphql: The operation name "${name}" cannot form a portable module filename.`
        );
    });

    it('rejects an operation defined in two files', () => {
        expect(() =>
            analyze([
                { file: 'a.graphql', text: 'query A { products(ids: []) { id } }' },
                { file: 'b.graphql', text: 'query A { products(ids: []) { name } }' },
            ])
        ).toThrow('The operation "A" is defined in a.graphql and b.graphql.');
    });

    it('rejects operation names that differ only in case', () => {
        expect(() =>
            analyze([
                { file: 'a.graphql', text: 'query Abc { products(ids: []) { id } }' },
                { file: 'b.graphql', text: 'query ABC { products(ids: []) { id } }' },
            ])
        ).toThrow('The operations "Abc" (a.graphql) and "ABC" (b.graphql) differ only in case and would share a file.');
    });

    it('rejects a fragment defined in two files', () => {
        const fragment = 'fragment F on Product { id }';

        expect(() =>
            analyze([
                { file: 'a.graphql', text: fragment },
                { file: 'b.graphql', text: fragment },
            ])
        ).toThrow('The fragment "F" is defined in a.graphql and b.graphql.');
    });

    it('rejects a spread of an unknown fragment, including one reached through another fragment', () => {
        expect(() => analyze([{ file: 'a.graphql', text: 'query A { products(ids: []) { ...Missing } }' }])).toThrow(
            'a.graphql: Unknown fragment "Missing".'
        );
        expect(() =>
            analyze([
                {
                    file: 'a.graphql',
                    text: 'fragment F on Product { ...Gone } query A { products(ids: []) { ...F } }',
                },
            ])
        ).toThrow('a.graphql: Unknown fragment "Gone".');
    });

    it('terminates on fragments that spread each other', () => {
        expect(() =>
            analyze([
                {
                    file: 'a.graphql',
                    text: 'fragment F on Product { ...G } fragment G on Product { ...F } query A { products(ids: []) { ...F } }',
                },
            ])
        ).toThrow(/^a\.graphql: A: .*Cannot spread fragment/);
    });

    it('reports schema validation errors with the file and operation name', () => {
        expect(() => analyze([{ file: 'a.graphql', text: 'query A { products(ids: []) { nope missing } }' }])).toThrow(
            /^a\.graphql: A: .*nope.*; .*missing/
        );
    });
});

describe('inline sources', () => {
    const inline = (file: string, line: number, text: string) => ({ file, line, text, inline: true });

    it('analyzes an inline operation next to file sources and shares fragments with them', () => {
        const operations = analyzeSources([
            { file: 'frags.graphql', text: 'fragment F on Product { name }' },
            inline('src/page.ts', 12, 'query A { products(ids: []) { id ...F } }'),
        ]);
        expect(operations.map((operation) => operation.name)).toEqual(['A']);
        expect(operations[0]?.source).toMatchObject({ file: 'src/page.ts', line: 12, inline: true });
        expect(print(operations[0]?.document as never)).toContain('fragment F on Product');
    });

    it('accepts fragments defined inside an inline text', () => {
        const operations = analyzeSources([
            inline('src/page.ts', 3, 'fragment F on Product { id } query A { products(ids: []) { ...F } }'),
        ]);
        expect(operations.map((operation) => operation.name)).toEqual(['A']);
    });

    it.each([
        ['no operation', 'fragment F on Product { id }', 0],
        ['two operations', 'query A { products(ids: []) { id } } query B { products(ids: []) { id } }', 2],
    ])('rejects an inline text with %s', (_, text, found) => {
        expect(() => analyzeSources([inline('src/page.ts', 4, text)])).toThrow(
            `src/page.ts:4: An inline GraphQL text must contain exactly one operation, found ${found}.`
        );
    });

    it('does not apply the single-operation rule to files', () => {
        expect(
            analyzeSources([
                {
                    file: 'a.graphql',
                    text: 'query A { products(ids: []) { id } } query B { products(ids: []) { id } }',
                },
            ]).map((operation) => operation.name)
        ).toEqual(['A', 'B']);
    });

    it('rejects an anonymous inline operation with its location', () => {
        expect(() => analyzeSources([inline('src/page.ts', 2, '{ products(ids: []) { id } }')])).toThrow(
            'src/page.ts:2: Every operation needs a name; the name is the generated module.'
        );
    });

    it('reports a syntax error with the location of the inline call', () => {
        expect(() => analyzeSources([inline('src/page.ts', 9, 'query A {')])).toThrow(/^src\/page\.ts:9: Syntax Error/);
    });

    it('rejects a duplicate operation name across inline calls and files with their locations', () => {
        expect(() =>
            analyzeSources([
                inline('src/page.ts', 5, 'query A { products(ids: []) { id } }'),
                inline('src/page.ts', 20, 'query A { products(ids: []) { name } }'),
            ])
        ).toThrow('The operation "A" is defined in src/page.ts:5 and src/page.ts:20.');
        expect(() =>
            analyzeSources([
                { file: 'a.graphql', text: 'query A { products(ids: []) { id } }' },
                inline('src/page.ts', 5, 'query A { products(ids: []) { name } }'),
            ])
        ).toThrow('The operation "A" is defined in a.graphql and src/page.ts:5.');
    });

    it('orders sources of one file by line and reports a fragment defined twice with locations', () => {
        const text = 'fragment F on Product { id } query Q%s { products(ids: []) { ...F } }';
        expect(() =>
            analyzeSources([
                inline('src/page.ts', 30, text.replace('%s', 'B')),
                inline('src/page.ts', 10, text.replace('%s', 'A')),
            ])
        ).toThrow('The fragment "F" is defined in src/page.ts:10 and src/page.ts:30.');
    });

    it('reserves the name of the generated gql module in any case', () => {
        expect(() => analyzeSources([inline('src/page.ts', 1, 'query Gql { products(ids: []) { id } }')])).toThrow(
            'src/page.ts:1: The operation name "Gql" is reserved.'
        );
        expect(() => analyze([{ file: 'a.graphql', text: 'query gql { products(ids: []) { id } }' }])).toThrow(
            'a.graphql: The operation name "gql" is reserved.'
        );
    });

    it('keeps sources of one file in order when they carry no lines, and orders inline ones by line', () => {
        const names = analyzeSources([
            inline('src/page.ts', 8, 'query B { products(ids: []) { id } }'),
            inline('src/page.ts', 2, 'query A { products(ids: []) { id } }'),
        ]).map((operation) => operation.name);
        expect(names).toEqual(['A', 'B']);
        expect(
            analyzeSources([
                { file: 'a.graphql', text: 'query B { products(ids: []) { id } }' },
                { file: 'a.graphql', text: 'query A { products(ids: []) { id } }' },
            ]).map((operation) => operation.name)
        ).toEqual(['B', 'A']);
    });
});

describe('definitions other than operations and fragments', () => {
    it.each([
        ['an object type', 'type X { a: Int }', 'ObjectTypeDefinition "X"'],
        ['a type extension', 'extend type Product { extra: Int }', 'ObjectTypeExtension "Product"'],
        ['a schema definition', 'schema { query: Query }', 'SchemaDefinition'],
        ['a schema extension', 'extend schema @foo', 'SchemaExtension'],
        ['a directive definition', 'directive @x on FIELD', 'DirectiveDefinition "x"'],
        ['a scalar', 'scalar Date', 'ScalarTypeDefinition "Date"'],
        ['an enum', 'enum E { A }', 'EnumTypeDefinition "E"'],
        ['an input', 'input I { a: Int }', 'InputObjectTypeDefinition "I"'],
        ['an interface', 'interface N { id: ID }', 'InterfaceTypeDefinition "N"'],
        ['a union', 'union U = Product', 'UnionTypeDefinition "U"'],
    ])('rejects %s', (_, text, found) => {
        expect(() => analyze([{ file: 'a.graphql', text }])).toThrow(
            `a.graphql: Only operations and fragments can be defined, found ${found}. (line 1, column 1)`
        );
    });

    it('rejects a stray type definition next to an operation and reports its position', () => {
        const text = 'query A { products(ids: []) { id } }\n\n  type X { a: Int }';

        expect(() => analyze([{ file: 'a.graphql', text }])).toThrow(
            'a.graphql: Only operations and fragments can be defined, found ObjectTypeDefinition "X". (line 3, column 3)'
        );
    });

    it('maps the position of a stray definition in an inline text to the file', () => {
        const text = 'query A { products(ids: []) { id } }\ntype X { a: Int }';

        expect(() => analyzeSources([{ file: 'src/page.ts', line: 10, text, inline: true }])).toThrow(
            'src/page.ts:10: Only operations and fragments can be defined, found ObjectTypeDefinition "X". (line 11, column 1)'
        );
    });
});

describe('unused fragments', () => {
    it('rejects an unused fragment with an unknown field and names it', () => {
        expect(() => analyze([{ file: 'a.graphql', text: 'fragment Orphan on Product { nope }' }])).toThrow(
            /^a\.graphql: Fragment "Orphan": .*nope.* \(line 1, column 30\)$/
        );
    });

    it('rejects an unused fragment with an unknown type condition', () => {
        expect(() => analyze([{ file: 'a.graphql', text: 'fragment Orphan on Nope { id }' }])).toThrow(
            /^a\.graphql: Fragment "Orphan": .*Nope.* \(line 1, column 20\)/
        );
    });

    it('does not reject an unused fragment that is valid', () => {
        expect(analyze([{ file: 'a.graphql', text: 'fragment F on Product { id name }' }])).toEqual([]);
        expect(
            analyze([
                { file: 'a.graphql', text: 'fragment F on Product { ...G } fragment G on Product { id }' },
                { file: 'b.graphql', text: 'query A { products(ids: []) { id } }' },
            ]).map((o) => o.name)
        ).toEqual(['A']);
    });

    it('validates an unused fragment together with the fragments it spreads, including from other files', () => {
        expect(() =>
            analyze([
                { file: 'a.graphql', text: 'fragment Orphan on Product { ...Inner }' },
                { file: 'b.graphql', text: 'fragment Inner on Product { gone }' },
            ])
        ).toThrow(/^a\.graphql: Fragment "Orphan": .*gone.* \(in b\.graphql, line 1, column 29\)$/);
    });

    it('rejects an unused fragment that spreads an unknown fragment', () => {
        expect(() => analyze([{ file: 'a.graphql', text: 'fragment Orphan on Product { ...Gone }' }])).toThrow(
            'a.graphql: Unknown fragment "Gone".'
        );
    });

    it('rejects unused fragments that spread themselves or each other', () => {
        expect(() => analyze([{ file: 'a.graphql', text: 'fragment F on Product { ...F }' }])).toThrow(
            /^a\.graphql: Fragment "F": Cannot spread fragment "F" within itself\. \(line 1, column 25\)$/
        );
        expect(() =>
            analyze([{ file: 'a.graphql', text: 'fragment F on Product { ...G } fragment G on Product { ...F }' }])
        ).toThrow(
            /^a\.graphql: Fragment "F": Cannot spread fragment "F" within itself via "G"\. \(line 1, column 25\)$/
        );
    });

    it('does not validate a used fragment twice and keeps the emitted documents free of locations', () => {
        const [operation] = analyze([
            { file: 'a.graphql', text: 'fragment F on Product { id } query A { products(ids: []) { ...F } }' },
            { file: 'b.graphql', text: 'fragment Unused on Product { name }' },
        ]);

        expect(JSON.stringify(operation?.document)).not.toContain('"loc"');
        expect(operation?.document.definitions).toHaveLength(2);
    });

    it('names an unused fragment of an inline text with the call line', () => {
        expect(() =>
            analyzeSources([
                {
                    file: 'src/page.ts',
                    line: 6,
                    inline: true,
                    text: 'fragment Orphan on Product {\n  nope\n}\nquery A { products(ids: []) { id } }',
                },
            ])
        ).toThrow(/^src\/page\.ts:6: Fragment "Orphan": .*nope.* \(line 7, column 3\)$/);
    });
});

describe('diagnostic positions', () => {
    it('adds line and column to a syntax error', () => {
        expect(() => analyze([{ file: 'bad.graphql', text: 'query A {' }])).toThrow(
            'bad.graphql: Syntax Error: Expected Name, found <EOF>. (line 1, column 10)'
        );
    });

    it('reports a syntax error on a later line of a multi-line source', () => {
        const text = 'query A {\n  products(ids: []) {\n    id\n  }\n}\n\nquery B { ) }';

        expect(() => analyze([{ file: 'bad.graphql', text }])).toThrow(
            /^bad\.graphql: Syntax Error: .* \(line 7, column 11\)$/
        );
    });

    it('maps the position of a syntax error in an inline call to the file line', () => {
        expect(() =>
            analyzeSources([{ file: 'src/page.ts', line: 9, inline: true, text: 'query A {\n  ) }' }])
        ).toThrow(/^src\/page\.ts:9: Syntax Error: .* \(line 10, column 3\)$/);
    });

    it('adds line and column to a validation error', () => {
        const text = 'query A {\n  products(ids: []) {\n    id\n    nope\n  }\n}';

        expect(() => analyze([{ file: 'a.graphql', text }])).toThrow(
            /^a\.graphql: A: Cannot query field "nope" on type "Product"\..* \(line 4, column 5\)$/
        );
    });

    it('adds a position to every validation error', () => {
        expect(() => analyze([{ file: 'a.graphql', text: 'query A { products(ids: []) { nope missing } }' }])).toThrow(
            /^a\.graphql: A: .*nope.* \(line 1, column 31\); .*missing.* \(line 1, column 36\)$/
        );
    });

    it('reports the abort message of graphql-js, which has no position, after the first 100 errors', () => {
        const fields = Array.from({ length: 101 }, (_, index) => `nope${index}`).join(' ');
        let message = '';
        try {
            analyze([{ file: 'a.graphql', text: `query A { products(ids: []) { ${fields} } }` }]);
        } catch (error) {
            message = (error as Error).message;
        }

        const parts = message.split('; ');
        expect(parts).toHaveLength(101);
        expect(parts[0]).toMatch(/^a\.graphql: A: .*nope0.* \(line 1, column 31\)$/);
        expect(parts[100]).toBe('Too many validation errors, error limit reached. Validation aborted.');
    });

    it('maps the position of a validation error in an inline call to the file line', () => {
        expect(() =>
            analyzeSources([
                { file: 'src/page.ts', line: 20, inline: true, text: 'query A {\n  products(ids: []) { nope }\n}' },
            ])
        ).toThrow(/^src\/page\.ts:20: A: .*nope.* \(line 21, column 23\)$/);
    });

    it('names the file of a fragment defined elsewhere when the error lies in it', () => {
        expect(() =>
            analyze([
                { file: 'a.graphql', text: 'query A { products(ids: []) { ...F } }' },
                { file: 'b.graphql', text: '\nfragment F on Product { nope }' },
            ])
        ).toThrow(/^a\.graphql: A: .*nope.* \(in b\.graphql, line 2, column 25\)$/);
        expect(() =>
            analyzeSources([
                { file: 'a.graphql', text: 'query A { products(ids: []) { ...F } }' },
                {
                    file: 'src/page.ts',
                    line: 30,
                    inline: true,
                    text: 'fragment F on Product {\n nope\n}\nquery B { products(ids: []) { ...F } }',
                },
            ])
        ).toThrow(/^a\.graphql: A: .*nope.* \(in src\/page\.ts, line 31, column 2\)$/);
    });

    it('keeps the generated documents identical to documents parsed without locations', () => {
        const [operation] = analyze([
            { file: 'a.graphql', text: 'fragment F on Product { id }\nquery A { products(ids: []) { ...F } }' },
        ]);

        expect(JSON.stringify(operation?.document)).toBe(
            JSON.stringify(
                parse('query A { products(ids: []) { ...F } } fragment F on Product { id }', { noLocation: true })
            )
        );
    });
});

describe('odd inputs', () => {
    it.each([
        ['empty text', '', 1, 1],
        ['only a comment', '# nothing', 1, 10],
        ['only whitespace and commas', ' ,\n, ', 2, 3],
        ['only a byte order mark', '\uFEFF', 1, 2],
    ])('reports a syntax error for %s', (_, text, line, column) => {
        expect(() => analyze([{ file: 'a.graphql', text }])).toThrow(
            `a.graphql: Syntax Error: Unexpected <EOF>. (line ${line}, column ${column})`
        );
    });

    it('reports an empty inline text as a syntax error at the call line', () => {
        expect(() => analyzeSources([{ file: 'src/page.ts', line: 3, inline: true, text: '' }])).toThrow(
            'src/page.ts:3: Syntax Error: Unexpected <EOF>. (line 3, column 1)'
        );
    });

    it('accepts text that starts with a byte order mark', () => {
        expect(
            analyze([{ file: 'a.graphql', text: '\uFEFFquery A { products(ids: []) { id } }' }]).map((o) => o.name)
        ).toEqual(['A']);
    });
});

describe('sources with a transformed document', () => {
    const text = 'query A { products(ids: []) { id local @client } }';
    const transformed = 'query A { products(ids: []) { id } }';

    it('analyzes the document instead of the text and keeps the text on the source', () => {
        const [operation] = analyzeSources([{ file: 'a.graphql', text, document: parse(transformed) }]);
        if (!operation) throw new Error('expected one operation');

        expect(print(operation.document)).toBe(print(parse(transformed)));
        expect(operation.document.definitions.every((definition) => definition.loc === undefined)).toBe(true);
        expect(operation.source.text).toBe(text);
        expect(operation.identity).toEqual(identifyOperation('A', parse(transformed)));
    });

    it('shares the fragments of a transformed document with other sources', () => {
        const [operation] = analyzeSources([
            { file: 'a.graphql', text: 'query A { product(id: "1") { ...F } }' },
            {
                file: 'f.graphql',
                text: 'fragment F on Product { id local @client }',
                document: parse('fragment F on Product { id }'),
            },
        ]);

        if (!operation) throw new Error('expected one operation');
        expect(print(operation.document)).toContain('fragment F on Product');
        expect(print(operation.document)).not.toContain('local');
    });

    it('validates the document and names the file and the operation, without a position when the nodes have none', () => {
        const document = parse('query A { products(ids: []) { zzz } }', { noLocation: true });

        expect(() => analyzeSources([{ file: 'a.graphql', text, document }])).toThrow(
            /^a\.graphql: A: Cannot query field "zzz" on type "Product"\.$/
        );
    });

    it('reports the position of a node that carries one', () => {
        const document = parse('query A { products(ids: []) { zzz } }');

        expect(() => analyzeSources([{ file: 'a.graphql', text, document }])).toThrow(
            /^a\.graphql: A: Cannot query field "zzz" on type "Product"\. \(line 1, column 31\)$/
        );
    });

    it('rejects a definition other than an operation or fragment without a position when the nodes have none', () => {
        const document = parse('query A { products(ids: []) { id } } type X { a: Int }', { noLocation: true });

        expect(() => analyzeSources([{ file: 'a.graphql', text, document }])).toThrow(
            /^a\.graphql: Only operations and fragments can be defined, found ObjectTypeDefinition "X"\.$/
        );
    });

    it('still requires exactly one operation in an inline document', () => {
        const document = parse('query A { products(ids: []) { id } } query B { products(ids: []) { id } }');

        expect(() => analyzeSources([{ file: 'src/page.ts', line: 4, inline: true, text, document }])).toThrow(
            'src/page.ts:4: An inline GraphQL text must contain exactly one operation, found 2.'
        );
    });

    it('names the file of a transformed fragment when an error lies in it', () => {
        const document = parse('fragment F on Product { zzz }');

        expect(() =>
            analyzeSources([
                { file: 'a.graphql', text: 'query A { product(id: "1") { ...F } }' },
                { file: 'f.graphql', text: 'fragment F on Product { local @client }', document },
            ])
        ).toThrow(/^a\.graphql: A: Cannot query field "zzz" on type "Product"\. \(in f\.graphql, line 1, column 25\)$/);
    });

    it('accepts a document a transform emptied', () => {
        const document: DocumentNode = { kind: Kind.DOCUMENT, definitions: [] };

        expect(
            analyzeSources([{ file: 'f.graphql', text: 'fragment F on Product { local @client }', document }])
        ).toEqual([]);
    });
});
