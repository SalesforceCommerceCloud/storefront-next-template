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
import { GraphQLScalarType, valueFromASTUntyped } from 'graphql';
import { composeSchema } from '@salesforce/storefront-next-runtime/graphql';
import type { GraphqlContext } from '@/graphql/context/types';
import { mapResolverErrors } from '@/graphql/scapi/errors.server';
import { expansionRequirements, withDeferredProduct } from '@/graphql/scapi/expansions.server';
import type { SchemaExtension } from './types';

export const baseTypeDefs = /* GraphQL */ `
    "An arbitrary JSON value. Only used for SCAPI custom attributes, whose shape the merchant defines."
    scalar JSON

    """
    The SCAPI \`expand\` values a field needs when it is selected: \`product\` for fields reached from a product root,
    \`search\` for fields reached from a search root. See \`scapi/expansions.server.ts\`.
    """
    directive @expand(product: [String!], search: [String!]) on FIELD_DEFINITION

    type Query {
        _ping: Boolean!
    }

    type Mutation {
        _ping: Boolean!
    }
`;

const jsonScalar = new GraphQLScalarType({
    name: 'JSON',
    coerceOutputValue: (value) => value,
    coerceInputValue: (value) => value,
    coerceInputLiteral: (ast) => valueFromASTUntyped(ast),
});

/**
 * Builds the executable schema from the base SDL and the given extensions (see `extensions/index.server.ts`). Every field
 * resolver of the extensions is wrapped so a SCAPI 4xx surfaces as a GraphQL error with a stable `extensions.code` (see
 * `scapi/errors.server.ts`); other failures stay masked. Throws when an `@expand` directive holds an unknown expansion.
 */
export function createGraphqlSchema(extensions: readonly SchemaExtension[] = []) {
    const schema = composeSchema<GraphqlContext>(
        {
            typeDefs: baseTypeDefs,
            resolvers: { JSON: jsonScalar, Query: { _ping: () => true }, Mutation: { _ping: () => true } },
        },
        extensions.map((extension) => ({
            ...extension,
            resolvers: mapResolverErrors(withDeferredProduct(extension.resolvers)),
        }))
    );
    // Fail at startup, not on the first request, when an `@expand` names an expansion SCAPI does not know.
    expansionRequirements(schema);
    return schema;
}
