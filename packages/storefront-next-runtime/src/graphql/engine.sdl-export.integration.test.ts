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
 * The schema of an engine as tools consume it: printed SDL (schema registries, codegen, Hive CLI) and the introspection
 * result (gateways, Mesh, IDEs). Both must rebuild into the schema they came from, and printing must be repeatable so
 * that a registry diff shows only real changes.
 */
import {
    buildClientSchema,
    buildSchema,
    getIntrospectionQuery,
    parse,
    printSchema,
    type ExecutionResult,
    type IntrospectionQuery,
} from 'graphql';
import { describe, expect, test } from 'vitest';
import { createEngine } from './engine';
import { composeSchema, type SchemaExtension } from './schema';

const base: SchemaExtension = {
    name: 'base',
    typeDefs: /* GraphQL */ `
        type Query {
            "The product with this id, or null."
            product(id: ID!): Product
        }
        "A sellable product."
        type Product {
            id: ID!
            name: String
        }
    `,
    resolvers: { Query: { product: () => null } },
};

const reviews: SchemaExtension = {
    name: 'reviews',
    typeDefs: /* GraphQL */ `
        extend type Product {
            rating: Int
        }
    `,
    resolvers: {},
};

const build = () => createEngine({ schema: composeSchema(base, [reviews]) });

/** The introspection result, as a gateway or an IDE asks for it. */
async function introspect(engine: ReturnType<typeof build>) {
    const controller = new AbortController();
    const result = (await engine.executeIncrementally({
        schema: engine.schema,
        document: parse(getIntrospectionQuery()),
        contextValue: {
            request: new Request('http://localhost/api/graphql'),
            signal: controller.signal,
            abort: (reason) => controller.abort(reason),
        },
    })) as ExecutionResult;
    return result.data as unknown as IntrospectionQuery;
}

describe('the schema export of an engine', () => {
    test('printSchema output builds again and prints identically', () => {
        const sdl = printSchema(build().schema);

        expect(printSchema(buildSchema(sdl))).toBe(sdl);
    });

    test('the introspection result rebuilds the same schema', async () => {
        const engine = build();

        expect(printSchema(buildClientSchema(await introspect(engine)))).toBe(printSchema(engine.schema));
    });

    test('prints the same text every time it is composed, so a registry diff shows only real changes', () => {
        expect(printSchema(build().schema)).toBe(printSchema(build().schema));
    });

    test('carries the extensions and the descriptions into both exports', async () => {
        const engine = build();
        const sdl = printSchema(engine.schema);
        const introspected = printSchema(buildClientSchema(await introspect(engine)));

        for (const text of [sdl, introspected]) {
            expect(text).toContain('rating: Int');
            expect(text).toContain('A sellable product.');
            expect(text).toContain('The product with this id, or null.');
        }
    });

    test('declares @defer and @stream, which a registry has to accept as well', async () => {
        const engine = build();

        for (const text of [printSchema(engine.schema), printSchema(buildClientSchema(await introspect(engine)))]) {
            expect(text).toContain('directive @defer');
            expect(text).toContain('directive @stream');
        }
    });
});
