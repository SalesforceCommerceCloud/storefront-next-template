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
import { requestOtp } from '@/middlewares/auth.server';
import {
    adoptRequestBearer,
    auditAuthOutcome,
    sessionAction,
    sessionEmpty,
    sessionError,
    stringField,
} from '@/extensions/graphql-transport-http/lib/headless-session.server';

/**
 * `POST /api/v1/sessions/otp/request`: sends an OTP code to verify email ownership. Creates no session. Needs the
 * shopper's access token as `Authorization: Bearer`: SLAS only accepts the request with it.
 */
export const action = sessionAction({
    name: 'OTP request',
    handle: async (body, context, request) => {
        const rejected = adoptRequestBearer(context, request);
        if (rejected) return rejected;
        const email = stringField(body, 'email', true);
        if (!email) {
            return sessionError(ErrorCode.REQUIRED_FIELD, 'email is required');
        }
        await auditAuthOutcome(context, 'otp-request', () => requestOtp(context, { email }));
        return sessionEmpty(202);
    },
});
