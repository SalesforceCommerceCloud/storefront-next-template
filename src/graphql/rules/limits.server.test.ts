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
 * spreads and fragment cycles; introspection counts under the regular limits unless it has a budget of its own; a
 * limit may be a function of the operation.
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
import { createMutationRules } from './mutations.server';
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
    test('charges deferred and streamed selections to the whole query per spread', () => {
        const incrementalErrors = (document: string, options: LimitsOptions) =>
            validate(schema, parse(document), [createLimitsRule(options)]);
        const source =
            '{ b @include(if: true) ...F @defer ...F } fragment F on Query { ... @defer(if: false) { a @stream(if: false) { x: n } } }';
        const operation = {
            maxDeferCount: 3,
            maxStreamCount: 2,
            maxDepth: 2,
            maxFieldCount: 5,
            maxAliasCount: 2,
        };
        expect(incrementalErrors(source, { operation })).toEqual([]);
        for (const key of Object.keys(operation) as (keyof typeof operation)[]) {
            expect(incrementalErrors(source, { operation: { ...operation, [key]: operation[key] - 1 } })).toHaveLength(
                1
            );
        }
        const disabled = { operation: { maxStreamCount: 0 }, introspection: {} };
        // Other validation rules reject a missing selection set. The limit must still handle it.
        expect(incrementalErrors('{ __schema }', disabled)).toEqual([]);
        const errors = incrementalErrors('{ __schema { types @stream { name } } }', disabled);
        expect(errors.map((error) => error.message)).toEqual(['@stream count is 1, the limit is 0.']);
    });

    test('counts deferred introspection selections against the operation limit', () => {
        const document = parse('{ __schema { ... @defer { queryType { name } } } }');
        const rule = createLimitsRule({ operation: { maxDeferCount: 0 }, introspection: {} });
        expect(validate(schema, document, [rule]).map((error) => error.message)).toEqual([
            '@defer count is 1, the limit is 0.',
        ]);
    });

    test.each(['maxDeferCount', 'maxStreamCount'] as const)('enforces %s alone', (key) => {
        const document = parse('{ ... @defer { a @stream { n } } }');
        const errors = (limit: number) =>
            validate(schema, document, [createLimitsRule({ operation: { [key]: limit } })]);
        expect(errors(1)).toEqual([]);
        expect(errors(0)).toHaveLength(1);
    });

    test.each([true, false])('keeps directive limits independent of allowIncremental=%s', (allowIncremental) => {
        const document = parse('mutation { m { ... @defer { n @stream } } }');
        const rules = createMutationRules({ allowIncremental });
        const limits = createLimitsRule({ operation: { maxDeferCount: 0, maxStreamCount: 0 } });
        const policyErrors = validate(schema, document, rules);
        expect(policyErrors).toHaveLength(allowIncremental ? 0 : 2);
        const errors = validate(schema, document, [limits, ...rules]);
        expect(errors).toHaveLength(policyErrors.length + 2);
        expect(errors.map((error) => error.message)).toEqual(
            expect.arrayContaining(['@defer count is 1, the limit is 0.', '@stream count is 1, the limit is 0.'])
        );
    });

    test('enforces nothing when no limit is given', () => {
        expect(messages('{ x: b y: b a { b { c } } }', {})).toEqual([]);
    });

    test('rejects an operation deeper than maxDepth only', () => {
        expect(messages('{ a { b { c } } }', { operation: { maxDepth: 2 } })).toEqual([
            'Operation depth 3 exceeds the limit of 2.',
        ]);
        expect(messages('{ a { b { c } } }', { operation: { maxDepth: 3 } })).toEqual([]);
    });

    test('counts aliases through inline fragments and spreads', () => {
        const source = '{ x: b ... { y: b } ...F } fragment F on Query { z: b }';

        expect(messages(source, { operation: { maxAliasCount: 2 } })).toEqual([
            'Operation has 3 aliases, the limit is 2.',
        ]);
        expect(messages(source, { operation: { maxAliasCount: 3 } })).toEqual([]);
    });

    test('counts fields once per spread', () => {
        const source = '{ ...F ...F } fragment F on Query { b a { n } }';

        expect(messages(source, { operation: { maxFieldCount: 5 } })).toEqual([
            'Operation selects 6 fields, the limit is 5.',
        ]);
        expect(messages(source, { operation: { maxFieldCount: 6 } })).toEqual([]);
    });

    test('reports each exceeded limit', () => {
        expect(
            messages('{ x: a { b { c } } }', { operation: { maxDepth: 1, maxAliasCount: 0, maxFieldCount: 1 } })
        ).toHaveLength(3);
    });

    test('terminates on fragment cycles', () => {
        const source = '{ a { ...F } } fragment F on A { b { c } ...G } fragment G on A { ...F }';

        expect(
            messages(source, { operation: { maxDepth: 9 } }).filter((message) => message.startsWith('Operation'))
        ).toEqual([]);
    });

    describe('introspection', () => {
        const introspectionSchema = buildSchema('type Query { a: Int }');
        const standard = getIntrospectionQuery();
        // The standard query: depth 15 and 220 fields, counted from and including `__schema`.
        const budget = { maxDepth: 15, maxFieldCount: 220, maxRootCount: 1 };
        const introspectionMessages = (source: string, limits: LimitsOptions) =>
            validate(introspectionSchema, parse(source), [...specifiedRules, createLimitsRule(limits)]).map(
                (error) => error.message
            );

        test('counts under the regular limits when it has no budget of its own', () => {
            expect(introspectionMessages(standard, { operation: { maxDepth: 2, maxFieldCount: 3 } })).toEqual([
                'Operation depth 15 exceeds the limit of 2.',
                'Operation selects 220 fields, the limit is 3.',
            ]);
            expect(introspectionMessages(standard, { operation: { maxDepth: 15, maxFieldCount: 220 } })).toEqual([]);
        });

        test('leaves the regular limits alone once it has a budget', () => {
            const limits = { operation: { maxDepth: 2, maxAliasCount: 1, maxFieldCount: 3 }, introspection: budget };

            expect(introspectionMessages(standard, limits)).toEqual([]);
        });

        test('still counts the root as a field, an alias and one level of depth', () => {
            const source = '{ s: __schema { queryType { name } } }';

            expect(introspectionMessages(source, { operation: { maxAliasCount: 0 }, introspection: budget })).toEqual([
                'Operation has 1 aliases, the limit is 0.',
            ]);
            expect(introspectionMessages(source, { operation: { maxFieldCount: 0 }, introspection: budget })).toEqual([
                'Operation selects 1 fields, the limit is 0.',
            ]);
            expect(introspectionMessages(source, { operation: { maxDepth: 1 }, introspection: budget })).toEqual([]);
        });

        test('leaves the aliases inside a root to the introspection field budget', () => {
            const source = '{ __schema { x: types { name } } }';

            expect(introspectionMessages(source, { operation: { maxAliasCount: 0 }, introspection: budget })).toEqual(
                []
            );
            expect(introspectionMessages(source, { introspection: { maxFieldCount: 2 } })).toEqual([
                'Introspection selects 3 fields, the limit is 2.',
            ]);
        });

        test('counts a root without a selection set as one field and one level', () => {
            const limitMessages = (limits: LimitsOptions) =>
                introspectionMessages('{ __schema }', limits).filter((message) => message.startsWith('Introspection'));

            expect(limitMessages({ introspection: { maxFieldCount: 0 } })).toEqual([
                'Introspection selects 1 fields, the limit is 0.',
            ]);
            expect(limitMessages({ introspection: { maxDepth: 0 } })).toEqual([
                'Introspection depth 1 exceeds the limit of 0.',
            ]);
            expect(limitMessages({ introspection: budget })).toEqual([]);
        });

        test('rejects an introspection selection deeper than its maxDepth', () => {
            expect(introspectionMessages(standard, { introspection: { maxDepth: 14 } })).toEqual([
                'Introspection depth 15 exceeds the limit of 14.',
            ]);
            expect(introspectionMessages(standard, { introspection: { maxDepth: 15 } })).toEqual([]);
        });

        test('rejects an introspection selection with more fields than its maxFieldCount', () => {
            expect(introspectionMessages(standard, { introspection: { maxFieldCount: 219 } })).toEqual([
                'Introspection selects 220 fields, the limit is 219.',
            ]);
            expect(introspectionMessages(standard, { introspection: { maxFieldCount: 220 } })).toEqual([]);
        });

        test('rejects more introspection roots than maxRootCount, aliases included', () => {
            const source =
                '{ a: __schema { queryType { name } } b: __schema { queryType { name } } t: __type(name: "Query") { name } }';

            expect(introspectionMessages(source, { introspection: { maxRootCount: 2 } })).toEqual([
                'Operation has 3 introspection roots, the limit is 2.',
            ]);
            expect(introspectionMessages(source, { introspection: { maxRootCount: 3 } })).toEqual([]);
        });

        test('sums the fields of all roots and takes the deepest root for the depth', () => {
            const source = '{ a: __schema { queryType { name } } t: __type(name: "Query") { fields { name } } }';

            expect(introspectionMessages(source, { introspection: { maxDepth: 2, maxFieldCount: 5 } })).toEqual([
                'Introspection depth 3 exceeds the limit of 2.',
                'Introspection selects 6 fields, the limit is 5.',
            ]);
        });

        test('counts a root inside a fragment where the fragment is spread', () => {
            const source = '{ ...F ...F } fragment F on Query { __schema { types { name } } }';

            expect(introspectionMessages(source, { introspection: { maxRootCount: 1 } })).toEqual([
                'Operation has 2 introspection roots, the limit is 1.',
            ]);
            expect(introspectionMessages(source, { introspection: { maxFieldCount: 5 } })).toEqual([
                'Introspection selects 6 fields, the limit is 5.',
            ]);
            expect(introspectionMessages(source, { introspection: { maxDepth: 2 } })).toEqual([
                'Introspection depth 3 exceeds the limit of 2.',
            ]);
        });

        test('counts a root inside an inline fragment toward the depth and the fields', () => {
            const source = '{ ... on Query { __schema { types { name } } } }';

            expect(introspectionMessages(source, { introspection: { maxDepth: 2 } })).toEqual([
                'Introspection depth 3 exceeds the limit of 2.',
            ]);
            expect(introspectionMessages(source, { introspection: { maxDepth: 3, maxFieldCount: 3 } })).toEqual([]);
            expect(introspectionMessages(source, { introspection: { maxFieldCount: 2 } })).toEqual([
                'Introspection selects 3 fields, the limit is 2.',
            ]);
        });

        test('bounds a fragment that fans out inside introspection', () => {
            const levels = 12;
            const fragments = Array.from({ length: levels }, (_, level) =>
                level < levels - 1
                    ? `fragment F${level} on __Type { name fields { type { ...F${level + 1} ofType { ...F${level + 1} } } } }`
                    : `fragment F${level} on __Type { name }`
            ).join('\n');
            const source = `{ __schema { types { ...F0 } } }\n${fragments}`;

            const ours = introspectionMessages(source, { introspection: budget }).filter((message) =>
                message.startsWith('Introspection')
            );

            expect(ours).toEqual([
                'Introspection depth 36 exceeds the limit of 15.',
                expect.stringMatching(/^Introspection selects \d+ fields, the limit is 220\.$/),
            ]);
        });

        test('leaves operations without introspection roots alone', () => {
            const tight = { maxDepth: 0, maxFieldCount: 0, maxRootCount: 0 };

            expect(introspectionMessages('{ __typename }', { introspection: tight })).toEqual([]);
            expect(messages('{ a { b { c } } }', { introspection: tight })).toEqual([]);
        });

        test('takes each limit as a function of the operation, like the regular limits', () => {
            const limits: LimitsOptions = {
                introspection: {
                    maxDepth: (operation) => (operation.name?.value === 'Explorer' ? 15 : 1),
                    maxFieldCount: () => undefined,
                    maxRootCount: () => Infinity,
                },
            };

            expect(introspectionMessages(standard.replace('IntrospectionQuery', 'Explorer'), limits)).toEqual([]);
            expect(introspectionMessages(standard, limits)).toEqual(['Introspection depth 15 exceeds the limit of 1.']);
        });

        test.each([
            ['a negative number', -1],
            ['a fraction', 1.5],
            ['NaN', Number.NaN],
            ['a string', '3'],
            ['null', null],
        ])('throws a RangeError for %s, as a fixed number or as a function result', (_label, value) => {
            for (const name of ['maxDepth', 'maxFieldCount', 'maxRootCount'] as const) {
                const fixed = { introspection: { [name]: value } } as unknown as LimitsOptions;
                const computed = { introspection: { [name]: () => value } } as unknown as LimitsOptions;

                expect(() => createLimitsRule(fixed)).toThrow(
                    new RegExp(`createLimitsRule: introspection.${name} must be`)
                );
                expect(() => introspectionMessages(standard, computed)).toThrow(
                    new RegExp(`createLimitsRule: introspection.${name} must return`)
                );
            }
        });

        test('treats Infinity and undefined as no limit', () => {
            const limits = { introspection: { maxDepth: Infinity, maxFieldCount: undefined, maxRootCount: Infinity } };

            expect(introspectionMessages(standard, limits)).toEqual([]);
        });
    });

    describe('with an option it does not know', () => {
        test.each([
            ['at the top level, such as a limit outside operation', { maxDepth: 5 }, 'maxDepth'],
            ['in operation', { operation: { maxDeph: 5 } }, 'operation.maxDeph'],
            ['in introspection', { introspection: { maxDepth: 5, maxRoots: 1 } }, 'introspection.maxRoots'],
        ])('throws a RangeError for one %s', (_label, options, name) => {
            expect(() => createLimitsRule(options as unknown as LimitsOptions)).toThrow(RangeError);
            expect(() => createLimitsRule(options as unknown as LimitsOptions)).toThrow(
                `createLimitsRule: unknown option ${name}; limits go in operation: { maxDepth, maxAliasCount, maxFieldCount, maxDeferCount, maxStreamCount } or introspection: { maxDepth, maxFieldCount, maxRootCount }`
            );
        });

        test('accepts the known options', () => {
            expect(() =>
                createLimitsRule({ operation: { maxDepth: 1 }, introspection: { maxRootCount: 1 } })
            ).not.toThrow();
        });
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
            for (const name of [
                'maxDepth',
                'maxAliasCount',
                'maxFieldCount',
                'maxDeferCount',
                'maxStreamCount',
            ] as const) {
                const limits = { operation: { [name]: value } } as unknown as LimitsOptions;

                expect(() => createLimitsRule(limits)).toThrow(RangeError);
                expect(() => createLimitsRule(limits)).toThrow(
                    new RegExp(`createLimitsRule: operation.${name} must be`)
                );
            }
        });

        test('treats Infinity as no limit', () => {
            const many = '{ a { b { c } } x: b y: b z: b }';

            expect(
                messages(many, { operation: { maxDepth: Infinity, maxAliasCount: Infinity, maxFieldCount: Infinity } })
            ).toEqual([]);
            expect(messages(many, { operation: { maxDepth: Infinity, maxAliasCount: 2 } })).toEqual([
                'Operation has 3 aliases, the limit is 2.',
            ]);
        });

        test('accepts zero and leaves an omitted limit alone', () => {
            expect(messages('{ b }', { operation: { maxDepth: 0 } })).toEqual([
                'Operation depth 1 exceeds the limit of 0.',
            ]);
            expect(() => createLimitsRule({ operation: { maxDepth: undefined } })).not.toThrow();
        });
    });

    describe('with a function as limit', () => {
        const deepQuery = (name: string) => `query ${name} { a { b { c } } }`;

        test('chooses the limit by operation name', () => {
            const limits: LimitsOptions = {
                operation: { maxDepth: (operation) => (operation.name?.value === 'Navigation' ? 3 : 2) },
            };

            expect(messages(deepQuery('Navigation'), limits)).toEqual([]);
            expect(messages(deepQuery('Menu'), limits)).toEqual(['Operation depth 3 exceeds the limit of 2.']);
        });

        test('chooses the limit by operation type', () => {
            const limits: LimitsOptions = {
                operation: {
                    maxFieldCount: (operation) => (operation.operation === 'mutation' ? 1 : 3),
                },
            };

            expect(messages('mutation { m { n } }', limits)).toEqual(['Operation selects 2 fields, the limit is 1.']);
            expect(messages('query { a { n } }', limits)).toEqual([]);
        });

        test('chooses the alias limit by operation type', () => {
            const limits: LimitsOptions = {
                operation: {
                    maxAliasCount: (operation) => (operation.operation === 'mutation' ? 0 : 1),
                },
            };

            expect(messages('mutation { x: m { n } }', limits)).toEqual(['Operation has 1 aliases, the limit is 0.']);
            expect(messages('query { x: b }', limits)).toEqual([]);
        });

        test('treats undefined as no limit for that operation', () => {
            const limits: LimitsOptions = {
                operation: {
                    maxDepth: (operation) => (operation.name?.value === 'Trusted' ? undefined : 1),
                },
            };

            expect(messages(deepQuery('Trusted'), limits)).toEqual([]);
            expect(messages(deepQuery('Plain'), limits)).toEqual(['Operation depth 3 exceeds the limit of 1.']);
        });

        test('applies to every operation of a document, each with its own limit', () => {
            const source = `${deepQuery('Trusted')} ${deepQuery('Plain')}`;
            const limits: LimitsOptions = {
                operation: { maxDepth: (operation) => (operation.name?.value === 'Trusted' ? 3 : 1) },
            };

            expect(messages(source, limits)).toEqual(['Operation depth 3 exceeds the limit of 1.']);
        });

        test('passes an anonymous operation with an undefined name', () => {
            const names: (string | undefined)[] = [];
            messages('{ b }', {
                operation: {
                    maxDepth: (operation) => {
                        names.push(operation.name?.value);
                        return 5;
                    },
                },
            });

            expect(names).toEqual([undefined]);
        });

        test('chooses the limit by the root fields, resolving fragments through the context', () => {
            const limits: LimitsOptions = {
                operation: {
                    maxDepth: (operation, context) => (rootFields(operation.selectionSet, context).has('a') ? 3 : 1),
                },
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
                operation: {
                    maxDepth: (operation, context) => rootFields(operation.selectionSet, context).size,
                },
            };

            expect(messages(source, limits).filter((message) => message.startsWith('Operation'))).toEqual([]);
        });

        test('mixes fixed numbers and functions', () => {
            const limits: LimitsOptions = { operation: { maxDepth: 1, maxFieldCount: () => 1 } };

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
            for (const name of [
                'maxDepth',
                'maxAliasCount',
                'maxFieldCount',
                'maxDeferCount',
                'maxStreamCount',
            ] as const) {
                const limits = { operation: { [name]: () => value } } as unknown as LimitsOptions;

                expect(() => messages('{ b }', limits)).toThrow(RangeError);
                expect(() => messages('{ b }', limits)).toThrow(new RegExp(`createLimitsRule: operation.${name} must`));
            }
        });

        test('treats Infinity as no limit for that operation', () => {
            const limit = (operation: OperationDefinitionNode) => (operation.name?.value === 'Free' ? Infinity : 1);

            expect(
                messages('query Free { a { b { c } } } query Capped { a { b { c } } }', {
                    operation: {
                        maxDepth: limit,
                        maxAliasCount: Infinity,
                        maxFieldCount: () => Infinity,
                    },
                })
            ).toEqual(['Operation depth 3 exceeds the limit of 1.']);
        });

        test('accepts zero', () => {
            expect(messages('{ b }', { operation: { maxDepth: () => 0 } })).toEqual([
                'Operation depth 1 exceeds the limit of 0.',
            ]);
        });
    });
});
