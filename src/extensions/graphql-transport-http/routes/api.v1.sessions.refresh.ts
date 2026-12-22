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
import { refreshAccessToken } from '@/middlewares/auth.server';
import { ApiError } from '@/scapi';
import {
    auditAuthOutcome,
    sessionAction,
    sessionError,
    sessionJson,
    stringField,
    toSessionTokenResponse,
} from '@/extensions/graphql-transport-http/lib/headless-session.server';

/**
 * `POST /api/v1/sessions/refresh`: exchanges a refresh token for a new token pair. SLAS rotates the refresh token on
 * every call, so the client must store the returned one.
 */
export const action = sessionAction({
    name: 'refresh',
    handle: async (body, context) => {
        const refreshToken = stringField(body, 'refreshToken');
        if (!refreshToken) {
            return sessionError(ErrorCode.REQUIRED_FIELD, 'refreshToken is required');
        }
        const tokenResponse = await auditAuthOutcome(context, 'refresh', () =>
            refreshAccessToken(context, refreshToken)
        );
        return sessionJson(toSessionTokenResponse(tokenResponse));
    },
    mapError: (error) => {
        // SLAS answers an expired, revoked or unknown refresh token with 400 or 401, and its body names no OAuth
        // error to tell them apart: clients should sign in again.
        if (error instanceof ApiError && (error.status === 400 || error.status === 401)) {
            return sessionError(ErrorCode.NOT_AUTHENTICATED, 'The refresh token is invalid or expired');
        }
        return undefined;
    },
});
