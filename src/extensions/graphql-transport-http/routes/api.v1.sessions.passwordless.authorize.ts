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
import { authorizePasswordless } from '@/middlewares/auth.server';
import {
    adoptGuestSession,
    auditAuthOutcome,
    sessionAction,
    sessionEmpty,
    sessionError,
    stringField,
} from '@/extensions/graphql-transport-http/lib/headless-session.server';

/**
 * `POST /api/v1/sessions/passwordless/authorize`: sends a passwordless login code to the user ID (email).
 * A client that shopped as a guest sends that session's access token as `guestAccessToken`: SLAS binds the guest
 * session to the login, and `passwordless/token` merges the guest basket when asked to (`mergeGuestBasket`).
 */
export const action = sessionAction({
    name: 'passwordless authorize',
    handle: async (body, context) => {
        const userid = stringField(body, 'userid', true);
        if (!userid) {
            return sessionError(ErrorCode.REQUIRED_FIELD, 'userid is required');
        }
        const guest = await adoptGuestSession(context, body);
        if (guest instanceof Response) return guest;
        await auditAuthOutcome(context, 'passwordless-authorize', () => authorizePasswordless(context, { userid }));
        return sessionEmpty(202);
    },
});
