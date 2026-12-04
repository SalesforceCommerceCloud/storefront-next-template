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
 * Limits rule tests: each limit is optional; depth, alias and field counting through inline fragments, fragment
 * spreads and fragment cycles; introspection is exempt; a limit may be a function of the operation.
 */
import {
    buildSchema,
    getIntrospectionQuery,
    Kind,
    parse,
    specifiedRules,
    validate,
    type OperationDefinitionNode,
    type SelectionSetNode,
    type ValidationContext,
} from 'graphql';
import { describe, expect, test } from 'vitest';
import { createLimitsRule } from './limits.server';
import type { LimitsOptions } from './types';

const schema = buildSchema(
    'type Query { a: A b: Int } type Mutation { m: A } type A { b: B n: Int } type B { c: Int }'
);

/** The names of the fields a selection set selects at its root, through inline fragments and fragment spreads. */
function rootFields(set: SelectionSetNode, context: ValidationContext, seen = new Set<string>()): Set<string> {
    const names = new Set<string>();
    for (const selection of set.selections) {
        if (selection.kind === Kind.FIELD) {
            names.add(selection.name.value);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
            rootFields(selection.selectionSet, context, seen).forEach((name) => names.add(name));
        } else if (!seen.has(selection.name.value)) {
            seen.add(selection.name.value);
            const fragment = context.getFragment(selection.name.value);
            if (fragment) rootFields(fragment.selectionSet, context, seen).forEach((name) => names.add(name));
        }
    }
    return names;
}

const messages = (source: string, limits: LimitsOptions) =>
    validate(schema, parse(source), [...specifiedRules, createLimitsRule(limits)]).map((error) => error.message);

describe('createLimitsRule', () => {
    test('enforces nothing when no limit is given', () => {
        expect(messages('{ x: b y: b a { b { c } } }', {})).toEqual([]);
    });

    test('rejects an operation deeper than maxDepth only', () => {
        expect(messages('{ a { b { c } } }', { maxDepth: 2 })).toEqual(['Operation depth 3 exceeds the limit of 2.']);
        expect(messages('{ a { b { c } } }', { maxDepth: 3 })).toEqual([]);
    });

    test('counts aliases through inline fragments and spreads', () => {
        const source = '{ x: b ... { y: b } ...F } fragment F on Query { z: b }';

        expect(messages(source, { maxAliasCount: 2 })).toEqual(['Operation has 3 aliases, the limit is 2.']);
        expect(messages(source, { maxAliasCount: 3 })).toEqual([]);
    });

    test('counts fields once per spread', () => {
        const source = '{ ...F ...F } fragment F on Query { b a { n } }';

        expect(messages(source, { maxFieldCount: 5 })).toEqual(['Operation selects 6 fields, the limit is 5.']);
        expect(messages(source, { maxFieldCount: 6 })).toEqual([]);
    });

    test('reports each exceeded limit', () => {
        expect(messages('{ x: a { b { c } } }', { maxDepth: 1, maxAliasCount: 0, maxFieldCount: 1 })).toHaveLength(3);
    });

    test('terminates on fragment cycles', () => {
        const source = '{ a { ...F } } fragment F on A { b { c } ...G } fragment G on A { ...F }';

        expect(messages(source, { maxDepth: 9 }).filter((message) => message.startsWith('Operation'))).toEqual([]);
    });

    test('counts an aliased introspection root as an alias and a field', () => {
        const source = '{ s: __schema { queryType { name } } }';

        expect(messages(source, { maxAliasCount: 0 })).toEqual(['Operation has 1 aliases, the limit is 0.']);
        expect(messages(source, { maxFieldCount: 0 })).toEqual(['Operation selects 1 fields, the limit is 0.']);
        expect(messages(source, { maxAliasCount: 1, maxFieldCount: 1, maxDepth: 1 })).toEqual([]);
    });

    test('exempts the inside of introspection', () => {
        const introspection = buildSchema('type Query { a: Int }');
        const errors = validate(introspection, parse(getIntrospectionQuery()), [
            ...specifiedRules,
            createLimitsRule({ maxDepth: 2, maxAliasCount: 1, maxFieldCount: 3 }),
        ]);

        expect(errors).toEqual([]);
    });

    describe('with a fixed number as limit', () => {
        test.each([
            ['a negative number', -1],
            ['a fraction', 1.5],
            ['NaN', Number.NaN],
            ['-Infinity', Number.NEGATIVE_INFINITY],
            ['a string', '3'],
            ['null', null],
        ])('throws a RangeError when creating the rule with %s', (_label, value) => {
            for (const name of ['maxDepth', 'maxAliasCount', 'maxFieldCount'] as const) {
                const limits = { [name]: value } as unknown as LimitsOptions;

                expect(() => createLimitsRule(limits)).toThrow(RangeError);
                expect(() => createLimitsRule(limits)).toThrow(new RegExp(`createLimitsRule: ${name} must be`));
            }
        });

        test('treats Infinity as no limit', () => {
            const many = '{ a { b { c } } x: b y: b z: b }';

            expect(messages(many, { maxDepth: Infinity, maxAliasCount: Infinity, maxFieldCount: Infinity })).toEqual(
                []
            );
            expect(messages(many, { maxDepth: Infinity, maxAliasCount: 2 })).toEqual([
                'Operation has 3 aliases, the limit is 2.',
            ]);
        });

        test('accepts zero and leaves an omitted limit alone', () => {
            expect(messages('{ b }', { maxDepth: 0 })).toEqual(['Operation depth 1 exceeds the limit of 0.']);
            expect(() => createLimitsRule({ maxDepth: undefined })).not.toThrow();
        });
    });

    describe('with a function as limit', () => {
        const deepQuery = (name: string) => `query ${name} { a { b { c } } }`;

        test('chooses the limit by operation name', () => {
            const limits: LimitsOptions = { maxDepth: (operation) => (operation.name?.value === 'Navigation' ? 3 : 2) };

            expect(messages(deepQuery('Navigation'), limits)).toEqual([]);
            expect(messages(deepQuery('Menu'), limits)).toEqual(['Operation depth 3 exceeds the limit of 2.']);
        });

        test('chooses the limit by operation type', () => {
            const limits: LimitsOptions = {
                maxFieldCount: (operation) => (operation.operation === 'mutation' ? 1 : 3),
            };

            expect(messages('mutation { m { n } }', limits)).toEqual(['Operation selects 2 fields, the limit is 1.']);
            expect(messages('query { a { n } }', limits)).toEqual([]);
        });

        test('chooses the alias limit by operation type', () => {
            const limits: LimitsOptions = {
                maxAliasCount: (operation) => (operation.operation === 'mutation' ? 0 : 1),
            };

            expect(messages('mutation { x: m { n } }', limits)).toEqual(['Operation has 1 aliases, the limit is 0.']);
            expect(messages('query { x: b }', limits)).toEqual([]);
        });

        test('treats undefined as no limit for that operation', () => {
            const limits: LimitsOptions = {
                maxDepth: (operation) => (operation.name?.value === 'Trusted' ? undefined : 1),
            };

            expect(messages(deepQuery('Trusted'), limits)).toEqual([]);
            expect(messages(deepQuery('Plain'), limits)).toEqual(['Operation depth 3 exceeds the limit of 1.']);
        });

        test('applies to every operation of a document, each with its own limit', () => {
            const source = `${deepQuery('Trusted')} ${deepQuery('Plain')}`;
            const limits: LimitsOptions = { maxDepth: (operation) => (operation.name?.value === 'Trusted' ? 3 : 1) };

            expect(messages(source, limits)).toEqual(['Operation depth 3 exceeds the limit of 1.']);
        });

        test('passes an anonymous operation with an undefined name', () => {
            const names: (string | undefined)[] = [];
            messages('{ b }', {
                maxDepth: (operation) => {
                    names.push(operation.name?.value);
                    return 5;
                },
            });

            expect(names).toEqual([undefined]);
        });

        test('chooses the limit by the root fields, resolving fragments through the context', () => {
            const limits: LimitsOptions = {
                maxDepth: (operation, context) => (rootFields(operation.selectionSet, context).has('a') ? 3 : 1),
            };

            expect(messages('{ a { b { c } } }', limits)).toEqual([]);
            expect(messages('{ ...F } fragment F on Query { a { b { c } } }', limits)).toEqual([]);
            expect(messages('{ ... { ...F } } fragment F on Query { ... { x: a { b { c } } } }', limits)).toEqual([]);
            expect(messages('mutation { m { b { c } } }', limits)).toEqual([
                'Operation depth 3 exceeds the limit of 1.',
            ]);
        });

        test('lets a root field helper terminate on fragment cycles', () => {
            const source = '{ ...F } fragment F on Query { ...G } fragment G on Query { ...F }';
            const limits: LimitsOptions = {
                maxDepth: (operation, context) => rootFields(operation.selectionSet, context).size,
            };

            expect(messages(source, limits).filter((message) => message.startsWith('Operation'))).toEqual([]);
        });

        test('mixes fixed numbers and functions', () => {
            const limits: LimitsOptions = { maxDepth: 1, maxFieldCount: () => 1 };

            expect(messages('{ a { b { c } } }', limits)).toEqual([
                'Operation depth 3 exceeds the limit of 1.',
                'Operation selects 3 fields, the limit is 1.',
            ]);
        });

        test.each([
            ['a negative number', -1],
            ['a fraction', 1.5],
            ['NaN', Number.NaN],
            ['-Infinity', Number.NEGATIVE_INFINITY],
            ['a string', '3'],
            ['null', null],
        ])('throws a RangeError when the function returns %s', (_label, value) => {
            for (const name of ['maxDepth', 'maxAliasCount', 'maxFieldCount'] as const) {
                const limits = { [name]: () => value } as unknown as LimitsOptions;

                expect(() => messages('{ b }', limits)).toThrow(RangeError);
                expect(() => messages('{ b }', limits)).toThrow(new RegExp(`createLimitsRule: ${name} must`));
            }
        });

        test('treats Infinity as no limit for that operation', () => {
            const limit = (operation: OperationDefinitionNode) => (operation.name?.value === 'Free' ? Infinity : 1);

            expect(
                messages('query Free { a { b { c } } } query Capped { a { b { c } } }', {
                    maxDepth: limit,
                    maxAliasCount: Infinity,
                    maxFieldCount: () => Infinity,
                })
            ).toEqual(['Operation depth 3 exceeds the limit of 1.']);
        });

        test('accepts zero', () => {
            expect(messages('{ b }', { maxDepth: () => 0 })).toEqual(['Operation depth 1 exceeds the limit of 0.']);
        });
    });
});
