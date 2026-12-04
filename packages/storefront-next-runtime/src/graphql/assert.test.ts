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
import { buildSchema, GraphQLSchema } from 'graphql';
import { describe, expect, test } from 'vitest';
import { assertNoSubscriptions, SUBSCRIPTIONS_EXTENSION } from './assert';

describe('assertNoSubscriptions', () => {
    test('accepts a schema without a subscription root type', () => {
        expect(() => assertNoSubscriptions(buildSchema('type Query { ping: Boolean }'))).not.toThrow();
    });

    test('throws naming every field of the Subscription type', () => {
        const schema = buildSchema('type Query { ping: Boolean } type Subscription { tick: Int done: Boolean }');

        expect(() => assertNoSubscriptions(schema)).toThrow(/Subscription\.tick, Subscription\.done/);
        expect(() => assertNoSubscriptions(schema)).toThrow(/subscriptions are not supported/i);
    });

    test('throws for a subscription root type declared under another name', () => {
        const schema = buildSchema(
            'schema { query: Query subscription: Events } type Query { ping: Boolean } type Events { tick: Int }'
        );

        expect(() => assertNoSubscriptions(schema)).toThrow(/Events\.tick/);
    });

    test('accepts a subscription root type that the schema declares allowed', () => {
        const declared = buildSchema('type Query { ping: Boolean } type Subscription { tick: Int }');
        const schema = new GraphQLSchema({ ...declared.toConfig(), extensions: { [SUBSCRIPTIONS_EXTENSION]: true } });

        expect(() => assertNoSubscriptions(schema)).not.toThrow();
    });

    test.each([false, 'true', 1])('throws when the schema declares subscriptions as %j, not as true', (declaration) => {
        const declared = buildSchema('type Query { ping: Boolean } type Subscription { tick: Int }');
        const schema = new GraphQLSchema({
            ...declared.toConfig(),
            extensions: { [SUBSCRIPTIONS_EXTENSION]: declaration },
        });

        expect(() => assertNoSubscriptions(schema)).toThrow(/Subscription\.tick/);
    });

    test('checks any schema-like object, without needing the graphql package', () => {
        const root = { name: 'Subscription', getFields: () => ({ tick: {} }) };

        expect(() => assertNoSubscriptions({ getSubscriptionType: () => root })).toThrow(/Subscription\.tick/);
        expect(() => assertNoSubscriptions({ extensions: null, getSubscriptionType: () => null })).not.toThrow();
        expect(() =>
            assertNoSubscriptions({ extensions: { [SUBSCRIPTIONS_EXTENSION]: true }, getSubscriptionType: () => root })
        ).not.toThrow();
    });
});
