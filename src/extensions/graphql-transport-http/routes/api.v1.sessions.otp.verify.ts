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
import { verifyOtp } from '@/middlewares/auth.server';
import {
    adoptRequestBearer,
    auditAuthOutcome,
    sessionAction,
    sessionError,
    sessionJson,
    stringField,
} from '@/extensions/graphql-transport-http/lib/headless-session.server';

/**
 * `POST /api/v1/sessions/otp/verify`: validates an OTP code. Confirms email ownership only; creates no session. Needs
 * the shopper's access token as `Authorization: Bearer`: SLAS only accepts the request with it.
 */
export const action = sessionAction({
    name: 'OTP verify',
    handle: async (body, context, request) => {
        const rejected = adoptRequestBearer(context, request);
        if (rejected) return rejected;
        const email = stringField(body, 'email', true);
        const code = stringField(body, 'code');
        if (!email || !code) {
            return sessionError(ErrorCode.REQUIRED_FIELD, 'email and code are required');
        }
        await auditAuthOutcome(context, 'otp-verify', () => verifyOtp(context, { pwdActionToken: code, email }));
        return sessionJson({ verified: true });
    },
});
