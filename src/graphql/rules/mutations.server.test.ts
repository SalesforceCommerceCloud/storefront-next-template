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
/**
 * Mutation rules tests: exclusive root fields (aliases, fragments, inline fragments, queries) and the default denial of
 * `@defer` / `@stream` in mutations, including fragments spread by a mutation.
 */
import { buildSchema, parse, specifiedRules, validate, type GraphQLError } from 'graphql';
import { describe, expect, test } from 'vitest';
import { createMutationRules } from './mutations.server';
import type { MutationRulesOptions } from './types';

const schema = buildSchema(`
    directive @defer(label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT
    directive @stream(initialCount: Int) on FIELD
    type Query { a: A items: [Int] }
    type A { n: Int }
    type Mutation { register: R other: Int third: Int items: [Int] }
    type R { id: Int ids: [Int] }
`);

const errors = (source: string, options?: MutationRulesOptions): readonly GraphQLError[] =>
    validate(schema, parse(source), [...specifiedRules, ...createMutationRules(options)]);

const messages = (source: string, options?: MutationRulesOptions) =>
    errors(source, options)
        .map((error) => error.message)
        .filter((message) => /only root field|not allowed in a mutation/.test(message));

const EXCLUSIVE: MutationRulesOptions = { exclusive: ['Mutation.register'] };

describe('createMutationRules exclusive', () => {
    test('accepts an exclusive field on its own', () => {
        expect(messages('mutation { register { id } }', EXCLUSIVE)).toEqual([]);
        expect(messages('mutation { register { id } }', { ...EXCLUSIVE, allowIncremental: true })).toEqual([]);
    });

    test('rejects a sibling root field with BAD_USER_INPUT', () => {
        const [error, ...rest] = errors('mutation { register { id } other }', EXCLUSIVE);

        expect(rest).toEqual([]);
        expect(error?.message).toBe('register must be the only root field in its operation');
        expect(error?.extensions.code).toBe('BAD_USER_INPUT');
    });

    test('rejects an aliased field and a sibling before it', () => {
        expect(messages('mutation { other r: register { id } }', EXCLUSIVE)).toHaveLength(1);
    });

    test('rejects the field selected twice', () => {
        expect(messages('mutation { register { id } again: register { id } }', EXCLUSIVE)).toHaveLength(1);
    });

    test('rejects siblings reached through fragments and inline fragments', () => {
        expect(messages('mutation { ...F other } fragment F on Mutation { register { id } }', EXCLUSIVE)).toHaveLength(
            1
        );
        expect(messages('mutation { ... { register { id } } other }', EXCLUSIVE)).toHaveLength(1);
        expect(messages('mutation { ...F } fragment F on Mutation { register { id } other }', EXCLUSIVE)).toHaveLength(
            1
        );
    });

    test('accepts an exclusive field behind a fragment on its own', () => {
        expect(messages('mutation { ...F } fragment F on Mutation { register { id } }', EXCLUSIVE)).toEqual([]);
    });

    test('rejects __typename as a sibling', () => {
        expect(messages('mutation { register { id } __typename }', EXCLUSIVE)).toHaveLength(1);
    });

    test('leaves non-exclusive fields and queries alone', () => {
        expect(messages('mutation { other third }', EXCLUSIVE)).toEqual([]);
        expect(messages('{ items a { n } }', { exclusive: ['Mutation.items'] })).toEqual([]);
    });

    test('reports each exclusive field', () => {
        expect(
            messages('mutation { register { id } other }', { exclusive: ['Mutation.register', 'Mutation.other'] })
        ).toHaveLength(2);
    });

    test('terminates on fragment cycles', () => {
        expect(
            messages(
                'mutation { ...F } fragment F on Mutation { ...G other } fragment G on Mutation { ...F register { id } }',
                EXCLUSIVE
            )
        ).toHaveLength(1);
    });

    test('has no exclusive fields by default', () => {
        expect(messages('mutation { register { id } other }', { allowIncremental: true })).toEqual([]);
    });
});

describe('createMutationRules incremental', () => {
    test('rejects @defer and @stream in a mutation by default', () => {
        expect(messages('mutation { register { ... @defer { id } } }')).toEqual([
            '@defer is not allowed in a mutation',
        ]);
        expect(messages('mutation { register { ids @stream(initialCount: 1) } }')).toEqual([
            '@stream is not allowed in a mutation',
        ]);
        expect(errors('mutation { register { ids @stream } }')[0]?.extensions.code).toBe('BAD_USER_INPUT');
    });

    test('rejects a directive inside a fragment a mutation spreads, transitively', () => {
        expect(
            messages('mutation { register { ...F } } fragment F on R { ...G } fragment G on R { ... @defer { id } }')
        ).toEqual(['@defer is not allowed in a mutation']);
    });

    test('reports a fragment spread by two paths once', () => {
        expect(
            messages('mutation { a: register { ...F } b: register { ...F } } fragment F on R { ... @defer { id } }')
        ).toHaveLength(1);
    });

    test('terminates on fragment cycles', () => {
        expect(
            messages(
                'mutation { register { ...F } } fragment F on R { ...G } fragment G on R { ...F ... @defer { id } }'
            )
        ).toHaveLength(1);
    });

    test('ignores directives other than @defer and @stream in a mutation', () => {
        expect(messages('mutation ($on: Boolean!) { register @include(if: $on) { id } }')).toEqual([]);
    });

    test('allows them with allowIncremental', () => {
        expect(messages('mutation { register { ... @defer { id } } }', { allowIncremental: true })).toEqual([]);
    });

    test('never affects queries or fragments no mutation spreads', () => {
        expect(messages('{ a { ... @defer { n } } items @stream }')).toEqual([]);
        expect(messages('{ a { ...F } } fragment F on A { ... @defer { n } }')).toEqual([]);
    });

    test('does not flag a mutation for a query fragment', () => {
        expect(messages('query Q { a { ...F } } mutation M { other } fragment F on A { ... @defer { n } }')).toEqual(
            []
        );
    });
});

describe('createMutationRules composition', () => {
    test('returns no rules when nothing is enforced', () => {
        expect(createMutationRules({ allowIncremental: true })).toEqual([]);
    });

    test('returns the incremental rule alone by default', () => {
        expect(createMutationRules()).toHaveLength(1);
        expect(createMutationRules({ exclusive: ['Mutation.register'] })).toHaveLength(2);
    });
});

describe('createMutationRules on a schema without a mutation type', () => {
    test('leaves a mutation operation to the standard validation rules', () => {
        const queryOnly = buildSchema('type Query { a: Int }');
        const result = validate(queryOnly, parse('mutation { a }'), [
            ...specifiedRules,
            ...createMutationRules({ exclusive: ['Mutation.register'] }),
        ]);

        expect(result.map((error) => error.message).filter((message) => /only root field/.test(message))).toEqual([]);
    });
});
