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
 * The resolver type configuration: `RESOLVER_TYPE_IMPORTS` must name types that exist, because Codegen only warns about
 * a mapper for a GraphQL type that is gone and still writes its import. The last block holds compile-time guarantees of
 * `Resolvers<GraphqlContext>`: each `@ts-expect-error` must stay an error, `pnpm typecheck` fails when the compiler
 * accepts the line, that is when a typo in a field name, a wrong argument or a wrong return value would no longer be
 * caught. Its test body only checks that the maps are plain objects at runtime.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSchema, isEnumType, isInterfaceType, isObjectType, isUnionType } from 'graphql';
import { describe, expect, it } from 'vitest';
import type { Resolvers } from '@/graphql/generated/resolver-types';
import { RESOLVER_TYPE_IMPORTS } from './resolver-mappers';
import type { GraphqlContext } from '@/graphql/context/types';

const schema = buildSchema(readFileSync(join(import.meta.dirname, '../generated/schema.graphql'), 'utf8'));
const typesSource = readFileSync(join(import.meta.dirname, 'types.ts'), 'utf8');
const { mappers, enumValues } = RESOLVER_TYPE_IMPORTS;

/** The export a `module#Export` specifier of `schema/types.ts` names, or undefined for any other module. */
const ownExport = (specifier: string) => /^@\/graphql\/schema\/types#(\w+)$/.exec(specifier)?.[1];

describe('RESOLVER_TYPE_IMPORTS', () => {
    it.each(Object.keys(mappers))('maps %s, a type the schema has', (name) => {
        const type = schema.getType(name);
        expect(type !== undefined && (isObjectType(type) || isInterfaceType(type) || isUnionType(type))).toBe(true);
    });

    it.each(Object.keys(enumValues))('maps %s, an enum the schema has', (name) => {
        const type = schema.getType(name);
        expect(type !== undefined && isEnumType(type)).toBe(true);
    });

    it.each(
        Object.entries({ ...mappers, ...enumValues })
    )('points %s at a type schema/types.ts exports', (_, specifier) => {
        const name = ownExport(specifier);
        expect(name).toBeDefined();
        expect(typesSource).toMatch(new RegExp(`^export type ${name} = `, 'm'));
    });
});

describe('Resolvers<GraphqlContext>', () => {
    it('accepts a map that matches the schema', () => {
        const valid: Resolvers<GraphqlContext> = {
            Query: { basket: (_root, { basketId }, { session }) => (session.basketId(basketId) ? null : null) },
        };
        expect(typeof valid.Query).toBe('object');
    });

    it('rejects what does not match the schema', () => {
        const invalid: Resolvers<GraphqlContext>[] = [
            // @ts-expect-error -- a field the schema does not have
            { Query: { basketTypo: () => null } },
            // @ts-expect-error -- a type the schema does not have
            { NotAType: {} },
            // @ts-expect-error -- an argument the field does not have
            { Query: { basket: (_root, { notAnArgument }) => (notAnArgument ? null : null) } },
            // @ts-expect-error -- a return value of the wrong type
            { Query: { basket: () => 'not a basket' } },
            // @ts-expect-error -- a property the context does not have
            { Query: { basket: (_root, _args, { notOnContext }) => (notOnContext ? null : null) } },
        ];
        expect(invalid).toHaveLength(5);
    });
});
