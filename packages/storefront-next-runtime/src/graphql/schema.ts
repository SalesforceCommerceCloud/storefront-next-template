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
 * Schema composition: one base SDL with its resolvers plus any number of extensions. Two sources that implement the
 * same `Type.field` resolver are a startup error, never a silent override. So is a source that resolves a field its own
 * SDL neither defines nor extends, and a type or directive that two definitions declare (a source adds to a type with
 * `extend`, which also stays the way to repeat a field in order to resolve it). A `Query` or `Mutation` field that no
 * source resolves fails with `NOT_IMPLEMENTED` when it is selected, so a schema can be written before its resolvers. A
 * `Subscription` type is a startup error: subscriptions are not supported unless the `subscriptions` option allows
 * them (see `assert.ts`).
 */
import {
    GraphQLDeferDirective,
    GraphQLError,
    GraphQLScalarType,
    GraphQLSchema,
    GraphQLStreamDirective,
    Kind,
    Source,
    UniqueDirectiveNamesRule,
    UniqueTypeNamesRule,
    parse,
    specifiedDirectives,
    specifiedScalarTypes,
    type ASTNode,
    type GraphQLFieldResolver,
    type Location,
} from 'graphql';
import { validateSDL } from 'graphql/validation/validate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { IResolvers } from '@graphql-tools/utils';
import { assertNoSubscriptions, SUBSCRIPTIONS_EXTENSION } from './assert';

/** An SDL fragment (may use `extend type`) and the resolvers for it. */
export interface SchemaExtension<TContext = unknown> {
    /** Shown in conflict and ownership messages. Defaults to the position in the extension list. */
    name?: string;
    typeDefs: string;
    resolvers?: IResolvers<unknown, TContext>;
}

/** Options of {@link composeSchema}. */
export interface ComposeSchemaOptions {
    /**
     * What a selected root field does when no source resolves it. `'not-implemented'` (default) fails it with a
     * `NOT_IMPLEMENTED` error unless the `rootValue` carries the field (a property that is `undefined` counts as not carried); `'default'` leaves it to GraphQL's default
     * resolver, which serves the `rootValue` property of that name or yields `null`. The `fieldResolver` of an execution
     * does not apply to a field the first mode covers.
     */
    unresolvedRootFields?: 'not-implemented' | 'default';
    /**
     * Whether the schema may declare a `Subscription` type (default `false`). The schema carries the decision in its
     * `extensions`, and the engine and the build tooling follow it. Subscriptions are not supported: the HTTP server
     * would serve them outside the engine's middleware and limits. Do not set this.
     */
    subscriptions?: boolean;
}

/** Throws when a `Type.field` resolver is provided by more than one source. */
function assertNoResolverConflicts(sources: ReadonlyArray<{ name: string; resolvers?: object }>) {
    const owners = new Map<string, string>();
    for (const { name, resolvers } of sources) {
        for (const [typeName, fields] of Object.entries(resolvers ?? {})) {
            if (fields instanceof GraphQLScalarType || typeof fields !== 'object' || fields === null) continue;
            for (const fieldName of Object.keys(fields)) {
                if (fieldName.startsWith('__')) continue;
                const field = `${typeName}.${fieldName}`;
                const owner = owners.get(field);
                if (owner !== undefined) {
                    throw new Error(`Resolver conflict: ${field} is implemented by both "${owner}" and "${name}".`);
                }
                owners.set(field, name);
            }
        }
    }
}

/** The definitions of a source's SDL, each node carrying the source `name`; `parse` rejects an empty string. */
function definitionsOf(typeDefs: string, name?: string) {
    return typeDefs === '' ? [] : parse(new Source(typeDefs, name)).definitions;
}

/**
 * The `Type.field` coordinates a source's SDL defines or extends, and the enum and scalar types it defines. The resolver
 * map of an enum holds its internal values and that of a scalar its `coerceOutputValue`, `coerceInputValue` and
 * `coerceInputLiteral`: implementations of a type, not fields.
 */
function declarations(typeDefs: string) {
    const fields = new Set<string>();
    const leafTypes = new Set<string>();
    for (const definition of definitionsOf(typeDefs)) {
        if (definition.kind === Kind.ENUM_TYPE_DEFINITION || definition.kind === Kind.SCALAR_TYPE_DEFINITION) {
            leafTypes.add(definition.name.value);
        } else if ('fields' in definition && definition.fields) {
            for (const field of definition.fields) fields.add(`${definition.name.value}.${field.name.value}`);
        }
    }
    return { fields, leafTypes };
}

/**
 * Throws when a source provides a resolver for a field that its own SDL neither defines nor extends. The
 * implementation of an enum or scalar is exempt wherever the type is defined, like a `GraphQLScalarType` instance;
 * a value the enum does not declare is still rejected by the schema builder. Run after the conflict check, so a field
 * implemented by two sources is reported as a conflict.
 */
function assertResolversOwned(sources: ReadonlyArray<{ name: string; typeDefs: string; resolvers?: object }>) {
    const parsed = sources.map((source) => ({ ...source, declared: declarations(source.typeDefs) }));
    const leafTypes = new Set(parsed.flatMap(({ declared }) => [...declared.leafTypes]));
    for (const { name, resolvers, declared } of parsed) {
        for (const [typeName, fields] of Object.entries(resolvers ?? {})) {
            if (fields instanceof GraphQLScalarType || typeof fields !== 'object' || fields === null) continue;
            if (leafTypes.has(typeName)) continue;
            for (const fieldName of Object.keys(fields)) {
                if (fieldName.startsWith('__') || declared.fields.has(`${typeName}.${fieldName}`)) continue;
                throw new Error(
                    `Resolver ownership: "${name}" resolves ${typeName}.${fieldName}, but its SDL neither defines nor extends it.`
                );
            }
        }
    }
}

/** The scalars and directives every composed schema has without any source declaring them. */
const builtIns = new GraphQLSchema({
    types: specifiedScalarTypes,
    directives: [...specifiedDirectives, GraphQLDeferDirective, GraphQLStreamDirective],
});

/**
 * Throws when two definitions declare the same type or the same directive, within one source or across sources, or when
 * a source declares a built-in scalar or directive again (a directive declared again would replace the built-in, and
 * `@skip(foo: Int)` would break every query that uses `@skip`). The schema merge would fold such declarations into one
 * type silently; GraphQL does not allow them, and `extend` is how a source adds to a type. Repeating a field in
 * `extend type` stays allowed: it is how an extension resolves a field another extension declares, which
 * `assertResolversOwned` requires of it. The rules are those of graphql-js, so the wording and the semantics are its
 * own.
 */
function assertNoRedeclarations(sources: ReadonlyArray<{ name: string; typeDefs: string }>) {
    const definitions = sources.flatMap(({ name, typeDefs }) => definitionsOf(typeDefs, name));
    const document = { kind: Kind.DOCUMENT, definitions } as const;
    const rules = [
        { rule: UniqueTypeNamesRule, hint: '; use `extend` to add to it' },
        { rule: UniqueDirectiveNamesRule, hint: '' },
    ];
    for (const { rule, hint } of rules) {
        const [error] = validateSDL(document, builtIns, [rule]);
        if (!error) continue;
        // Both rules report the name node of each of the two declarations, or of the one that repeats a built-in, and
        // `definitionsOf` names their source.
        const owners = (error.nodes as readonly ASTNode[]).map((node) => (node.loc as Location).source.name);
        const [first, second] = owners;
        const both = first === second ? `"${first}" declares it twice` : `"${first}" and "${second}" both declare it`;
        const who = owners.length === 1 ? `"${first}" redeclares it.` : `${both}${hint}.`;
        throw new Error(`Redeclaration: ${error.message} ${who}`);
    }
}

/** What GraphQL's default resolver accepts as a source: an object or a function. */
function isObjectLike(value: unknown): value is object {
    return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

/**
 * Resolver for a root field no source resolves. A value `rootValue` carries for the field is still served like the
 * default resolver does (a function is called with the arguments); only a field with nothing behind it fails.
 */
function notImplemented(coordinate: string): GraphQLFieldResolver<unknown, unknown> {
    return (source, args, context, info) => {
        const carried: unknown = isObjectLike(source) ? Reflect.get(source, info.fieldName) : undefined;
        if (carried === undefined) {
            throw new GraphQLError(`${coordinate} is not implemented yet`, { extensions: { code: 'NOT_IMPLEMENTED' } });
        }
        return typeof carried === 'function' ? carried.call(source, args, context, info) : carried;
    };
}

/**
 * Builds the executable schema from the base and the extensions, with the `@defer` and `@stream` directives declared.
 * A `Query` or `Mutation` field without a resolver fails with `NOT_IMPLEMENTED` when selected; fields below the root are
 * left to GraphQL's default resolution.
 * @throws when two sources implement the same `Type.field` resolver, a source resolves a field its own SDL neither
 * defines nor extends, two definitions declare the same type or directive, or the schema declares a `Subscription`
 * type without the `subscriptions` option
 */
export function composeSchema<TContext>(
    base: SchemaExtension<TContext>,
    extensions: readonly SchemaExtension<TContext>[] = [],
    { unresolvedRootFields = 'not-implemented', subscriptions = false }: ComposeSchemaOptions = {}
): GraphQLSchema {
    const sources = [
        { ...base, name: base.name ?? 'base' },
        ...extensions.map((extension, index) => ({ ...extension, name: extension.name ?? `extension #${index + 1}` })),
    ];
    assertNoResolverConflicts(sources);
    assertResolversOwned(sources);
    assertNoRedeclarations(sources);
    const schema = makeExecutableSchema({
        typeDefs: sources.map((source) => source.typeDefs),
        resolvers: sources.flatMap((source) => (source.resolvers ? [source.resolvers] : [])),
    });
    if (unresolvedRootFields === 'not-implemented') {
        for (const root of [schema.getQueryType(), schema.getMutationType()]) {
            for (const field of Object.values(root?.getFields() ?? {})) {
                field.resolve ??= notImplemented(`${root?.name}.${field.name}`);
            }
        }
    }
    const composed = new GraphQLSchema({
        ...schema.toConfig(),
        directives: [...schema.getDirectives(), GraphQLDeferDirective, GraphQLStreamDirective],
        extensions: { ...schema.extensions, [SUBSCRIPTIONS_EXTENSION]: subscriptions },
    });
    assertNoSubscriptions(composed);
    return composed;
}
