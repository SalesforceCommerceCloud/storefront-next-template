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
import { experimentalExecuteIncrementally, isSchema, parse, printSchema } from 'graphql';
import { describe, expect, test } from 'vitest';
import extensions from './extensions/index.server';
import { createGraphqlSchema } from './schema.server';
import schema from './schema-module.server';

describe('schema module', () => {
    test('default-exports the executable schema of extensions', () => {
        expect(isSchema(schema)).toBe(true);
        expect(printSchema(schema)).toBe(printSchema(createGraphqlSchema(extensions)));
    });

    test('exposes the root types the extensions contribute to', () => {
        expect(schema.getQueryType()?.getFields()).not.toEqual({});
        expect(schema.getMutationType()?.getFields()).not.toEqual({});
    });

    test('carries the resolvers, so the schema executes', async () => {
        expect(await experimentalExecuteIncrementally({ schema, document: parse('{ __typename }') })).toEqual({
            data: { __typename: 'Query' },
        });
    });
});
