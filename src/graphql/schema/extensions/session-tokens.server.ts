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
 * The `SessionTokens` type: SLAS tokens returned to bearer clients (see `GraphqlSession.signIn`). Shared by the extensions
 * whose mutations can issue a new session, so it is its own extension and has no resolvers.
 */
import type { SchemaExtension } from '@/graphql/schema/types';

export const sessionTokensExtension: SchemaExtension = {
    name: 'session-tokens',
    typeDefs: /* GraphQL */ `
        "SLAS tokens of a bearer client's session. Store them and send the access token on later requests."
        type SessionTokens {
            accessToken: String!
            refreshToken: String!
            idToken: String!
            "Access token lifetime in seconds."
            expiresIn: Int!
            "Refresh token lifetime in seconds."
            refreshTokenExpiresIn: Int!
            usid: String!
            customerId: String!
        }
    `,
    resolvers: {},
};
