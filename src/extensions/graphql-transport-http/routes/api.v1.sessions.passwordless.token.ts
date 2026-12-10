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
import { getPasswordLessAccessToken } from '@/middlewares/auth.server';
import {
    auditAuthOutcome,
    sessionAction,
    sessionError,
    sessionJsonWithBasket,
    stringField,
} from '@/extensions/graphql-transport-http/lib/headless-session.server';

/**
 * `POST /api/v1/sessions/passwordless/token`: exchanges the code from `passwordless/authorize` for a SLAS session.
 * `userid` must be the same user ID sent to `passwordless/authorize`; SLAS binds the code to it.
 * With `mergeGuestBasket: true` after a `passwordless/authorize` that carried a `guestAccessToken`, the guest basket is
 * merged into the shopper's and the response adds `basketId` (null when neither had a basket).
 */
export const action = sessionAction({
    name: 'passwordless token exchange',
    handle: async (body, context) => {
        const code = stringField(body, 'code');
        if (!code) {
            return sessionError(ErrorCode.REQUIRED_FIELD, 'code is required');
        }
        const userid = stringField(body, 'userid', true);
        if (!userid) {
            return sessionError(ErrorCode.REQUIRED_FIELD, 'userid is required');
        }
        const tokenResponse = await auditAuthOutcome(context, 'passwordless-token', () =>
            getPasswordLessAccessToken(context, code, userid)
        );
        return sessionJsonWithBasket(context, tokenResponse, body.mergeGuestBasket === true);
    },
});
