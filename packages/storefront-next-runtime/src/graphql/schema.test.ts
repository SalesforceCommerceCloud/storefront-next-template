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
// @vitest-environment node
/**
 * Schema composition tests: merging, resolver-conflict detection and the `@defer` / `@stream` directive declarations.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
    GraphQLScalarType,
    experimentalExecuteIncrementally,
    parse,
    printSchema,
    type ExecutionResult,
    type GraphQLResolveInfo,
    type GraphQLSchema,
} from 'graphql';
import { SUBSCRIPTIONS_EXTENSION } from './assert';
import { composeSchema, type SchemaExtension } from './schema';

// SDL alone never yields schema extensions, so a test that needs some seeds them onto the built schema.
const seeded = vi.hoisted(() => ({ extensions: undefined as Record<string, unknown> | undefined }));
vi.mock('@graphql-tools/schema', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@graphql-tools/schema')>();
    return {
        ...actual,
        makeExecutableSchema: (...args: Parameters<typeof actual.makeExecutableSchema>) => {
            const schema = actual.makeExecutableSchema(...args);
            if (seeded.extensions) (schema as { extensions: unknown }).extensions = seeded.extensions;
            return schema;
        },
    };
});
afterEach(() => {
    seeded.extensions = undefined;
});

/** Runs a query on the composed schema; `@defer` / `@stream` need the incremental executor. */
async function run(schema: GraphQLSchema, source: string) {
    return experimentalExecuteIncrementally({ schema, document: parse(source) });
}

const base: SchemaExtension = {
    typeDefs: 'type Query { a: Int }',
    resolvers: { Query: { a: () => 1 } },
};

describe('composeSchema', () => {
    test('merges extensions into the base', () => {
        const schema = composeSchema(base, [
            { typeDefs: 'extend type Query { b: Int }', resolvers: { Query: { b: () => 2 } } },
            { typeDefs: 'extend type Query { c: Int }' },
        ]);

        expect(Object.keys(schema.getQueryType()?.getFields() ?? {})).toEqual(['a', 'b', 'c']);
    });

    test('works without extensions', () => {
        expect(composeSchema(base).getQueryType()?.getFields()).toHaveProperty('a');
    });

    test('declares @defer and @stream', () => {
        const printed = printSchema(composeSchema(base));

        expect(printed).toContain('directive @defer');
        expect(printed).toContain('directive @stream');
    });

    test('names both sources and the field of a resolver conflict', () => {
        const reviews = (name?: string): SchemaExtension => ({
            ...(name && { name }),
            typeDefs: 'extend type Query { r: String }',
            resolvers: { Query: { r: () => 'x' } },
        });

        expect(() => composeSchema(base, [reviews('first'), reviews('second')])).toThrow(
            'Resolver conflict: Query.r is implemented by both "first" and "second".'
        );
        expect(() => composeSchema(base, [reviews(), reviews()])).toThrow(/"extension #1" and "extension #2"/);
    });

    test('does not let an extension override a base resolver', () => {
        const override: SchemaExtension = {
            name: 'override',
            typeDefs: 'extend type Query { b: Int }',
            resolvers: { Query: { a: () => 9 } },
        };

        expect(() => composeSchema(base, [override])).toThrow(/Query\.a.*"base".*"override"/);
    });

    test('ignores scalar resolvers and double-underscore keys when looking for conflicts', () => {
        const scalar = new GraphQLScalarType({ name: 'Thing', coerceOutputValue: (value) => value });
        const first: SchemaExtension = {
            typeDefs:
                'scalar Thing interface Node { id: ID } type Foo implements Node { id: ID } extend type Query { n: Node }',
            resolvers: { Thing: scalar, Node: { __resolveType: () => 'Foo' }, Query: { n: () => ({ id: '1' }) } },
        };
        const second: SchemaExtension = {
            typeDefs: 'extend type Query { m: Node }',
            resolvers: { Node: { __resolveType: () => 'Foo' }, Query: { m: () => ({ id: '2' }) } },
        };

        expect(() => composeSchema(base, [first, second])).not.toThrow();
    });
});

describe('composeSchema resolver ownership', () => {
    test('rejects a resolver for a field that only another extension defines', () => {
        const owner: SchemaExtension = {
            name: 'owner',
            typeDefs: 'extend type Query { b: Int }',
        };
        const intruder: SchemaExtension = {
            name: 'intruder',
            typeDefs: 'extend type Query { c: Int }',
            resolvers: { Query: { b: () => 2, c: () => 3 } },
        };

        expect(() => composeSchema(base, [owner, intruder])).toThrow(
            'Resolver ownership: "intruder" resolves Query.b, but its SDL neither defines nor extends it.'
        );
    });

    test('applies to the base like to every extension', () => {
        const core: SchemaExtension = {
            name: 'core',
            typeDefs: 'type Query { a: Int }',
            resolvers: { Query: { a: () => 1, stray: () => 0 } },
        };

        expect(() => composeSchema(core)).toThrow(
            'Resolver ownership: "core" resolves Query.stray, but its SDL neither defines nor extends it.'
        );
    });

    test('names an unnamed extension by its position', () => {
        const unnamed: SchemaExtension = {
            typeDefs: 'extend type Query { b: Int }',
            resolvers: { Query: { c: () => 3 } },
        };

        expect(() => composeSchema(base, [unnamed])).toThrow(/"extension #1" resolves Query\.c/);
    });

    test('accepts fields an extension defines in its own types and extensions', () => {
        const catalog: SchemaExtension = {
            name: 'catalog',
            typeDefs: 'type Product { id: ID name: String } extend type Query { product: Product }',
            resolvers: { Product: { name: () => 'n' }, Query: { product: () => ({ id: '1' }) } },
        };
        const reviews: SchemaExtension = {
            name: 'reviews',
            typeDefs: 'extend type Product { rating: Int }',
            resolvers: { Product: { rating: () => 5 } },
        };

        expect(() => composeSchema(base, [catalog, reviews])).not.toThrow();
    });

    test('accepts fields of an interface the extension defines or extends', () => {
        const nodes: SchemaExtension = {
            name: 'nodes',
            typeDefs: 'interface Node { id: ID }',
            resolvers: { Node: { id: () => '1' } },
        };
        const more: SchemaExtension = {
            name: 'more',
            typeDefs: 'extend interface Node { label: String }',
            resolvers: { Node: { label: () => 'l' } },
        };

        expect(() => composeSchema(base, [nodes, more])).not.toThrow();
    });

    test('accepts value maps of enums the extension defines or extends', () => {
        const defines: SchemaExtension = {
            name: 'defines',
            typeDefs: 'enum Color { RED } extend type Query { color: Color }',
            resolvers: { Color: { RED: 'red' }, Query: { color: () => 'red' } },
        };
        const extendsEnum: SchemaExtension = {
            name: 'extends',
            typeDefs: 'extend enum Color { BLUE }',
            resolvers: { Color: { BLUE: 'blue' } },
        };

        expect(() => composeSchema(base, [defines, extendsEnum])).not.toThrow();
    });

    test('maps the values of an enum another extension defines, in both directions, across extensions', async () => {
        const declares: SchemaExtension = {
            name: 'declares',
            typeDefs: 'enum Color { RED BLUE } extend type Query { color: Color label(color: Color!): String }',
            resolvers: { Query: { color: () => 'red', label: (_: unknown, { color }: { color: string }) => color } },
        };
        const red: SchemaExtension = {
            name: 'red',
            typeDefs: 'extend type Query { r: Int }',
            resolvers: { Color: { RED: 'red' } },
        };
        const blue: SchemaExtension = {
            name: 'blue',
            typeDefs: 'extend type Query { b: Int }',
            resolvers: { Color: { BLUE: 'blue' } },
        };

        const result = await run(composeSchema(base, [declares, red, blue]), '{ color label(color: BLUE) }');

        expect(result).toEqual({ data: { color: 'RED', label: 'blue' } });
    });

    test('reports the same enum value mapped by two extensions as a conflict', () => {
        const declares: SchemaExtension = {
            name: 'declares',
            typeDefs: 'enum Color { RED } extend type Query { c: Color }',
        };
        const mapping = (name: string, field: string): SchemaExtension => ({
            name,
            typeDefs: `extend type Query { ${field}: Int }`,
            resolvers: { Color: { RED: name } },
        });

        expect(() => composeSchema(base, [declares, mapping('one', 'x'), mapping('two', 'y')])).toThrow(
            'Resolver conflict: Color.RED is implemented by both "one" and "two".'
        );
    });

    test('leaves a value no extension declares on the enum to the schema builder', () => {
        const declares: SchemaExtension = {
            name: 'declares',
            typeDefs: 'enum Color { RED } extend type Query { c: Color }',
        };
        const mapping: SchemaExtension = {
            name: 'mapping',
            typeDefs: 'extend type Query { n: Int }',
            resolvers: { Color: { PURPLE: 'purple' } },
        };

        expect(() => composeSchema(base, [declares, mapping])).toThrow(/PURPLE/);
    });

    test('accepts scalar resolvers and double-underscore keys, including for types declared elsewhere', () => {
        const scalar = new GraphQLScalarType({ name: 'Thing', coerceOutputValue: (value) => value });
        const own: SchemaExtension = {
            name: 'own',
            typeDefs: 'scalar Thing interface Node { id: ID } type Foo implements Node { id: ID }',
            resolvers: { Thing: scalar, Node: { __resolveType: () => 'Foo' } },
        };
        const elsewhere: SchemaExtension = {
            name: 'elsewhere',
            typeDefs: 'extend type Query { n: Node }',
            resolvers: { Node: { __resolveType: () => 'Foo' }, Foo: { __isTypeOf: () => true } },
        };

        expect(() => composeSchema(base, [own, elsewhere])).not.toThrow();
    });

    test('serializes through a plain-object scalar, declared in the same or another extension', async () => {
        const same: SchemaExtension = {
            name: 'same',
            typeDefs: 'scalar Date extend type Query { now: Date }',
            resolvers: { Date: { serialize: String }, Query: { now: () => 5 } },
        };
        const declares: SchemaExtension = {
            name: 'declares',
            typeDefs: 'scalar Money extend type Query { m: Money }',
            resolvers: { Query: { m: () => 7 } },
        };
        const provider: SchemaExtension = {
            name: 'provider',
            typeDefs: 'extend type Query { n: Int }',
            resolvers: { Money: { serialize: (value: unknown) => `$${String(value)}` } },
        };

        expect(await run(composeSchema(base, [same]), '{ now }')).toEqual({
            data: { now: '5' },
        });
        expect(await run(composeSchema(base, [declares, provider]), '{ m }')).toEqual({
            data: { m: '$7' },
        });
    });

    test.each([
        { RED: 'red' },
        { serialize: String },
    ])('rejects a resolver map for a type no extension declares as an enum or scalar: %j', (map) => {
        const intruder: SchemaExtension = {
            name: 'intruder',
            typeDefs: 'extend type Query { n: Int }',
            resolvers: { Ghost: map },
        };

        expect(() => composeSchema(base, [intruder])).toThrow(/"intruder" resolves Ghost\./);
    });

    test('keeps checking the types that follow a scalar or an enum', () => {
        const scalar = new GraphQLScalarType({ name: 'Thing', coerceOutputValue: (value) => value });
        const mixed: SchemaExtension = {
            name: 'mixed',
            typeDefs: 'scalar Thing enum Color { RED } extend type Query { n: Int }',
            resolvers: { Thing: scalar, Color: { RED: 'red' }, Query: { stray: () => 1 } },
        };

        expect(() => composeSchema(base, [mixed])).toThrow(/"mixed" resolves Query\.stray/);
    });

    test('matches the field to the type it is resolved on', () => {
        const catalog: SchemaExtension = {
            name: 'catalog',
            typeDefs: 'type Product { name: String } extend type Query { p: Product }',
            resolvers: { Query: { name: () => 'n' } },
        };

        expect(() => composeSchema(base, [catalog])).toThrow(/"catalog" resolves Query\.name/);
    });

    test.each(['_stray', 'a__b'])('exempts only keys that start with a double underscore: %s', (field) => {
        const intruder: SchemaExtension = {
            name: 'intruder',
            typeDefs: 'extend type Query { b: Int }',
            resolvers: { Query: { [field]: () => 1 } },
        };

        expect(() => composeSchema(base, [intruder])).toThrow(`"intruder" resolves Query.${field}`);
    });

    test('reports the first offending field of the first offending source', () => {
        const offender = (name: string): SchemaExtension => ({
            name,
            typeDefs: `extend type Query { ${name}: Int }`,
            resolvers: { Query: { [`${name}1`]: () => 1, [`${name}2`]: () => 2 } },
        });

        expect(() => composeSchema(base, [offender('one'), offender('two')])).toThrow('"one" resolves Query.one1');
    });

    test('accepts a source without SDL text', () => {
        expect(() => composeSchema(base, [{ name: 'empty', typeDefs: '' }])).not.toThrow();
    });

    test('reports a shared field as a conflict, not as a missing declaration', () => {
        const intruder: SchemaExtension = {
            name: 'intruder',
            typeDefs: 'extend type Query { b: Int }',
            resolvers: { Query: { a: () => 9 } },
        };

        expect(() => composeSchema(base, [intruder])).toThrow(/Resolver conflict: Query\.a/);
    });
});

describe('composeSchema redeclarations', () => {
    const catalog: SchemaExtension = {
        name: 'catalog',
        typeDefs: /* GraphQL */ `
            interface Node {
                id: ID
            }
            type Product implements Node {
                id: ID
                name: String
            }
            enum Color {
                RED
            }
            input Filter {
                q: String
            }
            union Hit = Product
            scalar Money
            directive @tag on FIELD_DEFINITION
            extend type Query {
                product: Product
            }
        `,
        resolvers: { Query: { product: () => ({ id: '1' }) } },
    };

    test.each([
        ['an object type', 'type Product { points: Int }', 'type named "Product"'],
        ['an enum', 'enum Color { BLUE }', 'type named "Color"'],
        ['an input type', 'input Filter { z: Int }', 'type named "Filter"'],
        ['an interface', 'interface Node { extra: Int }', 'type named "Node"'],
        ['a union', 'type Other { id: ID } union Hit = Other', 'type named "Hit"'],
        ['a scalar', 'scalar Money', 'type named "Money"'],
    ])('rejects %s that a second extension declares again', (_kind, typeDefs, named) => {
        const reviews: SchemaExtension = { name: 'reviews', typeDefs };

        expect(() => composeSchema(base, [catalog, reviews])).toThrow(
            `Redeclaration: There can be only one ${named}. "catalog" and "reviews" both declare it; use \`extend\` to add to it.`
        );
    });

    test('rejects a type that the base declares again', () => {
        expect(() => composeSchema(base, [{ typeDefs: 'type Query { b: Int }' }])).toThrow(
            'Redeclaration: There can be only one type named "Query". "base" and "extension #1" both declare it; use `extend` to add to it.'
        );
    });

    test.each([
        [
            'a built-in scalar',
            'scalar Int',
            'Type "Int" already exists in the schema. It cannot also be defined in this type definition.',
        ],
        [
            'a built-in directive',
            'directive @skip(foo: Int) on FIELD',
            'Directive "@skip" already exists in the schema. It cannot be redefined.',
        ],
        [
            'a directive that composeSchema adds',
            'directive @defer on FIELD',
            'Directive "@defer" already exists in the schema. It cannot be redefined.',
        ],
    ])('rejects %s that an extension declares again', (_kind, typeDefs, message) => {
        expect(() => composeSchema(base, [{ name: 'mine', typeDefs }])).toThrow(
            `Redeclaration: ${message} "mine" redeclares it.`
        );
    });

    test('reports a redeclared type before the schema merge reports its fields', () => {
        const reviews: SchemaExtension = { name: 'reviews', typeDefs: 'type Product { name: Int }' };

        expect(() => composeSchema(base, [catalog, reviews])).toThrow(/^Redeclaration: .*"Product"/);
    });

    test('rejects a type that one source declares twice', () => {
        expect(() =>
            composeSchema(base, [{ name: 'twice', typeDefs: 'type Brand { a: Int } type Brand { b: Int }' }])
        ).toThrow(
            'Redeclaration: There can be only one type named "Brand". "twice" declares it twice; use `extend` to add to it.'
        );
    });

    test('rejects a directive that a second extension declares again', () => {
        const reviews: SchemaExtension = { name: 'reviews', typeDefs: 'directive @tag on FIELD_DEFINITION' };

        expect(() => composeSchema(base, [catalog, reviews])).toThrow(
            'Redeclaration: There can be only one directive named "@tag". "catalog" and "reviews" both declare it.'
        );
    });

    test('accepts what `extend` adds to a type the framework declares', () => {
        const reviews: SchemaExtension = {
            name: 'reviews',
            typeDefs: 'extend type Product { rating: Int } extend enum Color { BLUE } type Review { id: ID }',
            resolvers: { Product: { rating: () => 5 } },
        };

        const schema = composeSchema(base, [catalog, reviews]);

        expect(printSchema(schema)).toContain('rating: Int');
    });

    test('accepts a field that an extension repeats in order to resolve it', () => {
        const override: SchemaExtension = {
            name: 'override',
            typeDefs: 'extend type Product { name: String }',
            resolvers: { Product: { name: () => 'customer' } },
        };

        expect(() => composeSchema(base, [catalog, override])).not.toThrow();
    });
});

describe('composeSchema unresolved root fields', () => {
    const sdlOnly: SchemaExtension = {
        name: 'sdl-only',
        typeDefs: /* GraphQL */ `
            type Query {
                a: Int
                pending: String
                required: Int!
                parent: Parent
            }
            type Mutation {
                pendingMutation: Boolean
            }
            type Parent {
                label: String
                missing: String
            }
        `,
        resolvers: { Query: { a: () => 1, parent: () => ({ label: 'from parent' }) } },
    };

    /** Runs an operation, optionally with a `rootValue`. */
    async function exec(schema: GraphQLSchema, source: string, rootValue?: unknown) {
        return (await experimentalExecuteIncrementally({
            schema,
            document: parse(source),
            rootValue,
        })) as ExecutionResult;
    }

    test('fails with NOT_IMPLEMENTED, naming the field, instead of resolving to null', async () => {
        const result = await exec(composeSchema(sdlOnly), '{ pending }');

        expect(result.data).toEqual({ pending: null });
        expect(result.errors?.map((error) => [error.message, error.extensions])).toEqual([
            ['Query.pending is not implemented yet', { code: 'NOT_IMPLEMENTED' }],
        ]);
    });

    test('fails a non-null field with the same error, not a generic null error', async () => {
        const result = await exec(composeSchema(sdlOnly), '{ required }');

        expect(result.data).toBeNull();
        expect(result.errors?.map((error) => error.message)).toEqual(['Query.required is not implemented yet']);
    });

    test('fails a mutation field too', async () => {
        const result = await exec(composeSchema(sdlOnly), 'mutation { pendingMutation }');

        expect(result.errors?.map((error) => error.message)).toEqual([
            'Mutation.pendingMutation is not implemented yet',
        ]);
    });

    test('leaves the fields that have a resolver alone, in the same operation', async () => {
        const result = await exec(composeSchema(sdlOnly), '{ a pending }');

        expect(result.data).toEqual({ a: 1, pending: null });
        expect(result.errors).toHaveLength(1);
    });

    test('keeps the default resolution of fields below the root', async () => {
        const result = await exec(composeSchema(sdlOnly), '{ parent { label missing } }');

        expect(result).toEqual({ data: { parent: { label: 'from parent', missing: null } } });
    });

    test('answers __typename on the root', async () => {
        expect(await exec(composeSchema(sdlOnly), '{ __typename }')).toEqual({ data: { __typename: 'Query' } });
    });

    test('serves a field from rootValue, as a value or a function', async () => {
        const rootValue = { pending: 'from root value', required: () => 7 };

        expect(await exec(composeSchema(sdlOnly), '{ pending required }', rootValue)).toEqual({
            data: { pending: 'from root value', required: 7 },
        });
    });

    test('serves falsy values a rootValue carries, null included', async () => {
        const rootValue = { pending: '', required: 0 };

        expect(await exec(composeSchema(sdlOnly), '{ pending required }', rootValue)).toEqual({
            data: { pending: '', required: 0 },
        });
        expect(await exec(composeSchema(sdlOnly), '{ pending }', { pending: null })).toEqual({
            data: { pending: null },
        });
    });

    test('calls a rootValue function with the arguments, the context and the info, and the rootValue as this', async () => {
        const schema = composeSchema({ typeDefs: 'type Query { greet(name: String!): String }' });
        const rootValue = {
            prefix: 'Hello',
            greet(
                this: { prefix: string },
                { name }: { name: string },
                context: { tag: string },
                info: GraphQLResolveInfo
            ) {
                return `${this.prefix} ${name} ${context.tag} ${info.fieldName}`;
            },
        };

        const result = await experimentalExecuteIncrementally({
            schema,
            document: parse('{ greet(name: "Ada") }'),
            rootValue,
            contextValue: { tag: 'ctx' },
        });

        expect(result).toEqual({ data: { greet: 'Hello Ada ctx greet' } });
    });

    test('treats a rootValue property that is undefined as not carried', async () => {
        const result = await exec(composeSchema(sdlOnly), '{ pending }', { pending: undefined });

        expect(result.errors?.map((error) => error.message)).toEqual(['Query.pending is not implemented yet']);
    });

    test('serves a field of a rootValue that is a function, reading the property once', async () => {
        let reads = 0;
        const rootValue = Object.defineProperty(() => undefined, 'pending', {
            get() {
                reads += 1;
                return 'from function';
            },
        });

        expect(await exec(composeSchema(sdlOnly), '{ pending }', rootValue)).toEqual({
            data: { pending: 'from function' },
        });
        expect(reads).toBe(1);
    });

    test('fails when the rootValue is null', async () => {
        const result = await exec(composeSchema(sdlOnly), '{ pending }', null);

        expect(result.errors?.map((error) => error.message)).toEqual(['Query.pending is not implemented yet']);
    });

    test('fails a field with arguments the same way, whatever the arguments', async () => {
        const schema = composeSchema({ typeDefs: 'type Query { search(term: String!): String }' });

        const result = await exec(schema, '{ search(term: "x") }');

        expect(result.errors?.map((error) => [error.message, error.extensions])).toEqual([
            ['Query.search is not implemented yet', { code: 'NOT_IMPLEMENTED' }],
        ]);
    });

    test('keeps a resolver that returns undefined: null, no error', async () => {
        const schema = composeSchema({
            typeDefs: 'type Query { pending: String }',
            resolvers: { Query: { pending: () => undefined } },
        });

        expect(await exec(schema, '{ pending }')).toEqual({ data: { pending: null } });
    });

    test('still fails a field the rootValue does not carry', async () => {
        const result = await exec(composeSchema(sdlOnly), '{ pending }', { other: 1 });

        expect(result.errors?.map((error) => error.message)).toEqual(['Query.pending is not implemented yet']);
    });

    test('follows renamed root types', async () => {
        const renamed: SchemaExtension = {
            typeDefs: 'schema { query: Root mutation: Change } type Root { x: Int } type Change { y: Int }',
        };
        const schema = composeSchema(renamed);

        expect((await exec(schema, '{ x }')).errors?.map((error) => error.message)).toEqual([
            'Root.x is not implemented yet',
        ]);
        expect((await exec(schema, 'mutation { y }')).errors?.map((error) => error.message)).toEqual([
            'Change.y is not implemented yet',
        ]);
    });

    test('throws for a Subscription type, whatever the unresolvedRootFields mode', () => {
        const withSubscription = {
            typeDefs: 'type Query { a: Int } type Subscription { tick: Int }',
            resolvers: { Query: { a: () => 1 } },
        };

        expect(() => composeSchema(withSubscription)).toThrow(/Subscription\.tick/);
        expect(() => composeSchema(withSubscription, [], { unresolvedRootFields: 'default' })).toThrow(
            /Subscription\.tick/
        );
    });

    test('composes a Subscription type with subscriptions: true and declares it allowed on the schema', () => {
        const schema = composeSchema(
            { typeDefs: 'type Query { a: Int } type Subscription { tick: Int }', resolvers: { Query: { a: () => 1 } } },
            [],
            { subscriptions: true }
        );

        expect(schema.getSubscriptionType()?.name).toBe('Subscription');
        expect(schema.getSubscriptionType()?.getFields().tick?.resolve).toBeUndefined();
        expect(schema.extensions[SUBSCRIPTIONS_EXTENSION]).toBe(true);
    });

    test('keeps the extensions the built schema already carries next to the subscriptions decision', () => {
        seeded.extensions = { owner: 'someone' };

        const schema = composeSchema({ typeDefs: 'type Query { a: Int }' });

        expect(schema.extensions).toEqual({ owner: 'someone', [SUBSCRIPTIONS_EXTENSION]: false });
    });

    test('declares subscriptions not allowed by default', () => {
        expect(composeSchema({ typeDefs: 'type Query { a: Int }' }).extensions[SUBSCRIPTIONS_EXTENSION]).toBe(false);
    });

    test('throws when an extension adds a Subscription type', () => {
        expect(() =>
            composeSchema({ typeDefs: 'type Query { a: Int }' }, [{ typeDefs: 'type Subscription { tick: Int }' }])
        ).toThrow(/Subscription\.tick/);
    });

    test("resolves to null with unresolvedRootFields: 'default'", async () => {
        const schema = composeSchema(sdlOnly, [], { unresolvedRootFields: 'default' });

        expect(await exec(schema, '{ pending }')).toEqual({ data: { pending: null } });
    });
});
