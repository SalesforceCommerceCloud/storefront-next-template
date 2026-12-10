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
import { ErrorCode } from '@/lib/error-codes';
import { createApiClients } from '@/lib/api-clients.server';
import {
    auditAuthOutcome,
    sessionAction,
    sessionEmpty,
    sessionError,
    stringField,
} from '@/extensions/graphql-transport-http/lib/headless-session.server';

/**
 * `POST /api/v1/sessions/logout`: revokes an access/refresh token pair at SLAS. There is no cookie session to clear;
 * the client discards its stored tokens.
 */
export const action = sessionAction({
    name: 'logout',
    logLevel: 'warn',
    handle: async (body, context) => {
        const accessToken = stringField(body, 'accessToken');
        const refreshToken = stringField(body, 'refreshToken');
        if (!accessToken || !refreshToken) {
            return sessionError(ErrorCode.REQUIRED_FIELD, 'accessToken and refreshToken are required');
        }
        await auditAuthOutcome(context, 'logout', () =>
            createApiClients(context).auth.logout({ accessToken, refreshToken })
        );
        return sessionEmpty(204);
    },
});
