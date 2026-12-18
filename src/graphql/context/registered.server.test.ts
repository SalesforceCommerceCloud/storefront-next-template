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
/** The registered-customer guard. */
import { describe, expect, test } from 'vitest';
import { GraphQLError } from 'graphql';
import { fakeSession } from '@/graphql/__fixtures__/session';
import { requireRegistered } from './registered.server';

describe('requireRegistered', () => {
    test('returns the customer of a registered session', async () => {
        const customer = { customerId: 'cust-1', login: 'jane@example.com' };
        await expect(requireRegistered(fakeSession({ customer }))).resolves.toEqual(customer);
    });

    test('rejects a guest session with REGISTERED_SESSION_REQUIRED', async () => {
        const error = await requireRegistered(fakeSession({ customer: null })).catch((thrown: unknown) => thrown);
        expect(error).toBeInstanceOf(GraphQLError);
        expect((error as GraphQLError).extensions.code).toBe('REGISTERED_SESSION_REQUIRED');
    });
});
