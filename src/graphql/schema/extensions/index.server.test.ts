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
import { printSchema } from 'graphql';
import { describe, expect, test } from 'vitest';
import extensions from './index.server';
import { createGraphqlSchema } from '@/graphql/schema/schema.server';
import type { SchemaExtension } from '@/graphql/schema/types';

const loyalty: SchemaExtension = {
    name: 'loyalty',
    typeDefs: /* GraphQL */ `
        extend type Query {
            loyaltyPoints: Int!
        }
    `,
    resolvers: { Query: { loyaltyPoints: () => 42 } },
};

describe('default extensions', () => {
    test('is a list the schema accepts', () => {
        expect(() => createGraphqlSchema(extensions)).not.toThrow();
    });

    test('lists every extension once, each under its own name', () => {
        const names = extensions.map((extension) => extension.name);
        expect(names).toEqual(['catalog', 'cart', 'coupon', 'customer', 'consent', 'checkout', 'session-tokens']);
        expect(new Set(names).size).toBe(names.length);
    });

    test('an extension shows up in the printed schema that typed operations are generated from', () => {
        const printed = printSchema(createGraphqlSchema([...extensions, loyalty]));

        expect(printed).toContain('loyaltyPoints: Int!');
        expect(printSchema(createGraphqlSchema(extensions))).not.toContain('loyaltyPoints');
    });
});
