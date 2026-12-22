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
import {
    buildSchema,
    GraphQLBoolean,
    GraphQLInputObjectType,
    GraphQLInt,
    GraphQLNonNull,
    GraphQLObjectType,
    GraphQLSchema,
    parse,
    parseConstValue,
} from 'graphql';
import { normalize, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { DEFAULT_SCALAR_TYPES, describeOperation, UnsupportedOperationError } from './operation-shape';
import { printShape, printVariables } from './print-types';

const compilerOptions: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    noUnusedLocals: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
};

function diagnostics(source: string): string[] {
    const filename = resolve('src/graphql/type-consumer.ts');
    const host = ts.createCompilerHost(compilerOptions);
    const readFile = host.readFile.bind(host);
    host.readFile = (path) => (normalize(path) === normalize(filename) ? source : readFile(path));
    return ts
        .getPreEmitDiagnostics(ts.createProgram([filename], compilerOptions, host))
        .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
}

// The first compile loads the TypeScript libraries from disk, which takes longer than the default on a cold Windows run.
describe('printed type consumers', { timeout: 30_000 }, () => {
    test('accepts operation defaults and nested nullable lists while rejecting missing inputs, nulls and invalid enums', () => {
        const schema = buildSchema(`
            scalar Date
            enum Mode { FAST SLOW }
            input Leaf { id: ID! count: Int! = 1 mode: Mode! date: Date }
            input Filter { first: Leaf! second: Leaf matrix: [[Int]!]! }
            type Query { ping: Boolean! }
        `);
        const variables = printVariables({
            schema,
            document: parse(
                'query Q($filter: Filter!, $count: Int! = 0, $flag: Boolean! = false, $label: String = "x") { ping }'
            ),
            scalars: { ...DEFAULT_SCALAR_TYPES, Date: 'string' },
        });
        expect(
            diagnostics(`
            type Variables = ${variables};
            const minimal: Variables = { filter: { first: { id: 'x', mode: 'FAST', count: 1 }, matrix: [[1, null]] } };
            const full: Variables = { filter: { first: { id: 'x', mode: 'SLOW', count: 2, date: null }, second: null, matrix: [] }, count: 3, flag: true, label: null };
            // @ts-expect-error A required operation variable cannot be omitted.
            const missing: Variables = {};
            // @ts-expect-error Non-null variables with defaults permit omission, not null.
            const nullDefault: Variables = { ...minimal, count: null };
            // @ts-expect-error A required input object field cannot be omitted.
            const missingInput: Variables = { filter: { first: { mode: 'FAST' }, matrix: [] } };
            // @ts-expect-error Enum values must come from the schema.
            const badEnum: Variables = { filter: { first: { id: 'x', mode: 'OTHER' }, matrix: [] } };
            // @ts-expect-error Inner lists are non-null even though their elements are nullable.
            const nullList: Variables = { filter: { first: { id: 'x', mode: 'FAST' }, matrix: [null] } };
        `)
        ).toEqual([]);
    });

    test('permits omitting a non-null input field with a schema default', () => {
        const schema = buildSchema('input Options { count: Int! = 1 } type Query { ping(options: Options): Boolean }');
        const variables = printVariables({
            schema,
            document: parse('query Q($options: Options!) { ping(options: $options) }'),
        });
        expect(diagnostics(`type Variables = ${variables}; const value: Variables = { options: {} };`)).toEqual([]);
    });

    test.each([
        'SDL',
        'value',
        'literal',
        'legacy',
    ] as const)('permits omitting non-null false/zero input defaults but rejects null (%s)', (representation) => {
        let schema = buildSchema(`
                input Options { count: Int! = 0 flag: Boolean! = false required: Int! }
                type Query { ping(options: Options): Boolean }
            `);
        if (representation !== 'SDL') {
            const options = new GraphQLInputObjectType({
                name: 'Options',
                fields: {
                    count: {
                        type: new GraphQLNonNull(GraphQLInt),
                        ...(representation === 'legacy'
                            ? { defaultValue: 0 }
                            : {
                                  default:
                                      representation === 'value' ? { value: 0 } : { literal: parseConstValue('0') },
                              }),
                    },
                    flag: {
                        type: new GraphQLNonNull(GraphQLBoolean),
                        ...(representation === 'legacy'
                            ? { defaultValue: false }
                            : {
                                  default:
                                      representation === 'value'
                                          ? { value: false }
                                          : { literal: parseConstValue('false') },
                              }),
                    },
                    required: { type: new GraphQLNonNull(GraphQLInt) },
                },
            });
            schema = new GraphQLSchema({
                query: new GraphQLObjectType({
                    name: 'Query',
                    fields: { ping: { type: GraphQLBoolean, args: { options: { type: options } } } },
                }),
            });
        }
        const variables = printVariables({
            schema,
            document: parse('query Q($options: Options!) { ping(options: $options) }'),
        });
        expect(
            diagnostics(`
                    type Variables = ${variables};
                    const omitted: Variables = { options: { required: 1 } };
                    const supplied: Variables = { options: { required: 1, count: 0, flag: false } };
                    // @ts-expect-error A default permits omission, not null.
                    const nullCount: Variables = { options: { required: 1, count: null } };
                    // @ts-expect-error A default permits omission, not null.
                    const nullFlag: Variables = { options: { required: 1, flag: null } };
                    // @ts-expect-error A non-null field without a default remains required.
                    const missing: Variables = { options: {} };
                `)
        ).toEqual([]);
    });

    test('preserves custom scalar union input elements and nullability', () => {
        const schema = buildSchema('scalar Value type Query { ping(values: [Value]): Boolean }');
        const variables = printVariables({
            schema,
            document: parse('query Q($values: [Value!]!, $optional: [Value]) { ping }'),
            scalars: { Value: 'string | number' },
        });
        expect(
            diagnostics(`
            type Variables = ${variables};
            const value: Variables = { values: ['x', 1], optional: [null, 'x'] };
            // @ts-expect-error A non-null list element cannot be null.
            const invalid: Variables = { values: [null] };
        `)
        ).toEqual([]);
    });

    test('preserves custom scalar unions inside nullable and non-null result lists', () => {
        const schema = buildSchema('scalar Value type Query { values: [Value!]! optional: [Value] }');
        const data = printShape(
            describeOperation({
                schema,
                document: parse('{ values optional }'),
                scalars: { Value: 'string | number' },
            })
        );
        expect(
            diagnostics(`
            type Data = ${data};
            const value: Data = { values: ['x', 1], optional: [null, 2] };
            // @ts-expect-error Non-null scalar elements cannot be null.
            const invalid: Data = { values: [null], optional: null };
        `)
        ).toEqual([]);
    });

    test('prints quoted property keys, optional fields and empty objects for shape consumers', () => {
        const shape = printShape({
            kind: 'object',
            fields: [
                { key: 'not-an-identifier', optional: true, shape: { kind: 'scalar', ts: 'string | number' } },
                { key: '$valid', optional: false, shape: { kind: 'object', fields: [] } },
            ],
        });
        expect(shape).toBe('{ "not-an-identifier"?: (string | number); $valid: Record<string, never>; }');
        expect(diagnostics(`type Data = ${shape}; const value: Data = { $valid: {} };`)).toEqual([]);
    });

    test('selects named variables and rejects unknown or output-only variable types', () => {
        const schema = buildSchema('type Query { ping(id: ID): Boolean }');
        const document = parse('query A { ping } query B($id: ID!) { ping }');
        expect(printVariables({ schema, document, operationName: 'B' })).toBe('{ id: string; }');
        expect(printVariables({ schema, document })).toBe('Record<string, never>');
        expect(() => printVariables({ schema, document: parse('query Q($x: Missing) { ping }') })).toThrow(
            'Unknown variable type on $x.'
        );
        expect(() => printVariables({ schema, document: parse('query Q($x: Query) { ping }') })).toThrow(
            'Unsupported input type.'
        );
    });

    test('does not take a scalar named like an Object.prototype member as mapped, but maps it when listed', () => {
        const schema = buildSchema('scalar constructor type Query { a(x: constructor): Boolean }');
        const document = parse('query Q($x: constructor) { a(x: $x) }');
        expect(() => printVariables({ schema, document })).toThrow(
            'The scalar "constructor" has no TypeScript type; add it to the scalar map.'
        );
        expect(printVariables({ schema, document, scalars: { constructor: 'string' } })).toBe('{ x?: string | null; }');
    });

    test('rejects unmapped input scalars', () => {
        const schema = buildSchema('scalar Money type Query { ping: Boolean }');
        expect(() => printVariables({ schema, document: parse('query Q($money: Money) { ping }') })).toThrow(
            'The scalar "Money" has no TypeScript type'
        );
    });

    test.each([
        'input A { next: A }',
        'input A { next: [A!] }',
        'input A { next: B } input B { next: A }',
    ])('rejects ancestor recursion without overflowing: %s', (inputs) => {
        const schema = buildSchema(`${inputs} type Query { ping: Boolean }`);
        expect(() => printVariables({ schema, document: parse('query Q($input: A) { ping }') })).toThrow(
            UnsupportedOperationError
        );
    });
});
