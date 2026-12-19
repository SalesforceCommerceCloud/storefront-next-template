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
import { loginRegisteredUser } from '@/middlewares/auth.server';
import {
    adoptGuestSession,
    auditAuthOutcome,
    sessionAction,
    sessionError,
    sessionJsonWithBasket,
    stringField,
} from '@/extensions/graphql-transport-http/lib/headless-session.server';

/**
 * `POST /api/v1/sessions/login`: exchanges email and password for a SLAS session.
 * A client that shopped as a guest sends that session's access token as `guestAccessToken`: SLAS ties the new session
 * to the guest session and the guest basket is merged into the shopper's, with the merged basket's ID returned as
 * `basketId` (null when neither had a basket).
 */
export const action = sessionAction({
    name: 'login',
    handle: async (body, context) => {
        const email = stringField(body, 'email', true);
        const password = stringField(body, 'password');
        if (!email || !password) {
            return sessionError(ErrorCode.REQUIRED_FIELD, 'email and password are required');
        }
        const guest = await adoptGuestSession(context, body);
        if (guest instanceof Response) return guest;
        const tokenResponse = await auditAuthOutcome(context, 'login', () =>
            loginRegisteredUser(context, email, password)
        );
        return sessionJsonWithBasket(context, tokenResponse, guest);
    },
});
