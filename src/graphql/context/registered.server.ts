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
 * The guard of mutations that only a registered customer may call. It is its own module so that every extension can
 * use it without depending on another extension or on the session factories.
 */
import { GraphQLError } from 'graphql';
import type { GraphqlSession } from './types';

/**
 * The registered customer of the session.
 * @throws a `REGISTERED_SESSION_REQUIRED` GraphQL error for a guest session
 */
export async function requireRegistered(session: Pick<GraphqlSession, 'customer'>) {
    const registered = await session.customer();
    if (!registered) {
        throw new GraphQLError('This operation requires a registered customer session', {
            extensions: { code: 'REGISTERED_SESSION_REQUIRED' },
        });
    }
    return registered;
}
