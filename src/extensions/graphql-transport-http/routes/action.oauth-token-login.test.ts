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
/** @sfdc-extension-file SFDC_EXT_GRAPHQL_TRANSPORT_HTTP */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionFunctionArgs } from 'react-router';
import { createApiClients } from '@/lib/api-clients.server';
import { mergeBasket } from '@/lib/api/basket.server';
import { updateAuth } from '@/middlewares/auth.server';
import {
    canFinishWithTokens,
    finishOAuthWithTokens,
    readPendingOAuthRequest,
} from '@/extensions/graphql-transport-http/lib/oauth/finish-login.server';
import { action as verifyOtp } from '@/routes/action.verify-passwordless-otp';
import { action as finishPasskey } from '@/routes/action.passkey-finish-authentication';

vi.mock('@/lib/api-clients.server');
vi.mock('@/middlewares/auth.server');
vi.mock('@/lib/api/basket.server');
vi.mock('@/lib/api/wishlist.server');
vi.mock('@/middlewares/basket.server');
vi.mock('@/lib/api/customer.server');
vi.mock('@/lib/api/auth/complete-registered-login.server');
vi.mock('@salesforce/storefront-next-runtime/config', () => ({
    getConfig: () => ({ features: { passkey: { enabled: true } } }),
}));
vi.mock('@/lib/logger.server', () => ({
    getLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));
vi.mock('@/extensions/graphql-transport-http/lib/oauth/finish-login.server');

const REQUEST = { client: { clientId: 'app' } } as never;
const tokens = { refresh_token: 'refresh', usid: 'u1' };
const exchangeToken = vi.fn();
const finishAuthentication = vi.fn();
const args = (request: Request) =>
    ({ request, params: {}, context: {}, pattern: '/x' }) as unknown as ActionFunctionArgs;

describe('token-only sign-in for an OAuth app request', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createApiClients).mockReturnValue({
            auth: { passwordless: { exchangeToken }, webAuthn: { finishAuthentication } },
        } as never);
        exchangeToken.mockResolvedValue(tokens);
        finishAuthentication.mockResolvedValue(tokens);
        vi.mocked(readPendingOAuthRequest).mockResolvedValue({ request: REQUEST });
        vi.mocked(canFinishWithTokens).mockReturnValue(true);
        vi.mocked(finishOAuthWithTokens).mockResolvedValue('com.acme.app://callback?code=sealed');
    });

    const otpRequest = () => {
        const body = new FormData();
        body.append('otpCode', '12345678');
        body.append('email', ' a@b.c ');
        body.append('returnUrl', '/api/v1/oauth/authorize?x=1');
        return args(new Request('http://localhost/a', { method: 'POST', body }));
    };
    const passkeyRequest = () =>
        args(
            new Request('http://localhost/a', {
                method: 'POST',
                body: JSON.stringify({ credential: { id: 'c' }, returnUrl: '/api/v1/oauth/authorize?x=1' }),
            })
        );

    it.each([
        ['OTP', () => verifyOtp(otpRequest()), () => exchangeToken],
        ['passkey', () => finishPasskey(passkeyRequest()), () => finishAuthentication],
    ])('%s: answers the app redirect and touches no web session, basket or wishlist', async (_n, run, spy) => {
        const result = (await run()) as { data: { success: boolean; redirectTo?: string; tokenResponse?: unknown } };

        expect(result.data).toMatchObject({ success: true, redirectTo: 'com.acme.app://callback?code=sealed' });
        expect(result.data.tokenResponse).toBeUndefined();
        expect(spy()).toHaveBeenCalledTimes(1);
        expect(finishOAuthWithTokens).toHaveBeenCalledWith(expect.anything(), REQUEST, tokens);
        expect(updateAuth).not.toHaveBeenCalled();
        expect(mergeBasket).not.toHaveBeenCalled();
    });

    it.each([
        ['OTP', () => verifyOtp(otpRequest()), () => exchangeToken],
        ['passkey', () => finishPasskey(passkeyRequest()), () => finishAuthentication],
    ])('%s: refuses before calling SLAS when the SLAS client is public', async (_n, run, spy) => {
        vi.mocked(canFinishWithTokens).mockReturnValue(false);
        const result = (await run()) as { init?: { status?: number }; data: { success: boolean } };

        expect(result.init?.status).toBe(400);
        expect(result.data.success).toBe(false);
        expect(spy()).not.toHaveBeenCalled();
    });

    it('OTP: refuses a request that no longer validates', async () => {
        vi.mocked(readPendingOAuthRequest).mockResolvedValue({ rejection: { kind: 'page', description: 'x' } });
        const result = (await verifyOtp(otpRequest())) as { init?: { status?: number } };
        expect(result.init?.status).toBe(400);
        expect(exchangeToken).not.toHaveBeenCalled();
    });
});
