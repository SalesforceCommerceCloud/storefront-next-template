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
import { buildSchema } from 'graphql';
import { describe, expect, it } from 'vitest';
import { sessionTokensExtension } from './session-tokens.server';

describe('sessionTokensExtension', () => {
    it('is named after its extension and has no resolvers', () => {
        expect(sessionTokensExtension.name).toBe('session-tokens');
        expect(sessionTokensExtension.resolvers).toEqual({});
    });

    it('defines the SessionTokens type with every token field non-null', () => {
        const schema = buildSchema(`${sessionTokensExtension.typeDefs} type Query { tokens: SessionTokens }`);
        const fields = schema.getType('SessionTokens');
        expect(fields).toBeDefined();
        const names = Object.entries(
            (fields as unknown as { getFields(): Record<string, { type: { toString(): string } }> }).getFields()
        ).map(([name, field]) => `${name}: ${field.type.toString()}`);
        expect(names).toEqual([
            'accessToken: String!',
            'refreshToken: String!',
            'idToken: String!',
            'expiresIn: Int!',
            'refreshTokenExpiresIn: Int!',
            'usid: String!',
            'customerId: String!',
        ]);
    });
});
