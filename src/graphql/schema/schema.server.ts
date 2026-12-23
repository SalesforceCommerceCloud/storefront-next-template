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
 * The base schema, backed by the SCAPI clients carried on the request
 * context. Customers add fields by passing {@link SchemaExtension}s (see `types.ts`).
 */
import { GraphQLSchema, GraphQLScalarType, valueFromASTUntyped, type GraphQLObjectType } from 'graphql';
import { composeSchema } from '@salesforce/storefront-next-runtime/graphql';
import type { GraphqlContext } from '@/graphql/context/types';
import { mapResolverErrors } from '@/graphql/scapi/errors.server';
import { expansionRequirements, withDeferredProduct } from '@/graphql/scapi/expansions.server';
import type { SchemaExtension } from './types';

/**
 * The base SDL. `Query` and `Mutation` carry no fields of their own: every field comes from an extension's
 * `extend type Query` / `extend type Mutation`, which needs the type declared here.
 */
export const baseTypeDefs = /* GraphQL */ `
    "An arbitrary JSON value. Only used for SCAPI custom attributes, whose shape the merchant defines."
    scalar JSON

    """
    The SCAPI \`expand\` values a field needs when it is selected: \`product\` for fields reached from a product root,
    \`search\` for fields reached from a search root. See \`scapi/expansions.server.ts\`.
    """
    directive @expand(product: [String!], search: [String!]) on FIELD_DEFINITION

    type Query

    type Mutation
`;

const jsonScalar = new GraphQLScalarType({
    name: 'JSON',
    coerceOutputValue: (value) => value,
    coerceInputValue: (value) => value,
    coerceInputLiteral: (ast) => valueFromASTUntyped(ast),
});

/**
 * The schema without its `Mutation` root when no extension added a mutation field. The base SDL declares both roots so
 * extensions can `extend` them, and GraphQL rejects a root type without fields; a read-only set of extensions is valid.
 */
function withoutEmptyMutation(schema: GraphQLSchema) {
    const mutation = schema.getMutationType();
    if (!mutation || Object.keys(mutation.getFields()).length > 0) return schema;
    const config = schema.toConfig();
    return new GraphQLSchema({ ...config, mutation: null, types: config.types.filter((type) => type !== mutation) });
}

/**
 * Builds the executable schema from the base SDL and the given extensions (see `extensions/index.server.ts`). Every field
 * resolver of the extensions is wrapped so a SCAPI 4xx surfaces as a GraphQL error with a stable `extensions.code` (see
 * `scapi/errors.server.ts`); other failures stay masked. Throws when an `@expand` directive holds an unknown expansion.
 */
export function createGraphqlSchema(extensions: readonly SchemaExtension[]) {
    const schema = withoutEmptyMutation(
        composeSchema<GraphqlContext>(
            {
                typeDefs: baseTypeDefs,
                resolvers: { JSON: jsonScalar },
            },
            extensions.map((extension) => ({
                ...extension,
                resolvers: mapResolverErrors(withDeferredProduct(extension.resolvers)),
            }))
        )
    );
    // Fail with a clear message when the schema is built, instead of an opaque GraphQL error on the first request, if no extension gives the schema its required `Query` root fields.
    // The base SDL declares `Query`, so the schema always has the type.
    if (Object.keys((schema.getQueryType() as GraphQLObjectType).getFields()).length === 0) {
        throw new Error(
            'The GraphQL schema has no Query fields. Add an extension that declares them with `extend type Query { ... }` to the list in `schema/extensions/index.server.ts`.'
        );
    }
    // Fail at startup, not on the first request, when an `@expand` names an expansion SCAPI does not know.
    expansionRequirements(schema);
    return schema;
}
