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
 * A headless client verifies its email with the code it was sent. The route runs unmocked on the real SCAPI clients; only the network is replaced, by a fake SLAS that records
 * what it receives. SLAS authorizes the OTP endpoints with the shopper's access token, so the bearer of the request
 * must reach `/oauth2/otp/*`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jwt } from '@/extensions/graphql-transport-http/test-utils/headless-session';
import {
    installNetwork,
    postRoute,
    removeNetwork,
    type Recorded,
} from '@/extensions/graphql-transport-http/test-utils/headless-session-network';
import { action } from './api.v1.sessions.otp.verify';

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => {
    const { sessionTestConfig } = await import(
        '@/extensions/graphql-transport-http/test-utils/headless-session-config'
    );
    return {
        ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/config')>()),
        getConfig: vi.fn(() => sessionTestConfig({ otpRequest: { mode: 'email' } })),
    };
});

vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: vi.fn(() => ({ i18next: { language: 'en-US' } })),
}));

vi.mock('@/lib/origin', () => ({
    getAppOrigin: vi.fn(() => 'https://storefront.example.com'),
}));

const SHOPPER_TOKEN = jwt({
    exp: Math.floor(Date.now() / 1000) + 1800,
    sub: 'cc-slas::zzrf_001::scid:client-id::usid:shopper-usid',
    isb: 'uido:ecom::upn:a@b.c::uidn:A B::gcid:g::rcid:registered-customer::chid:site-id',
});

describe('POST /api/v1/sessions/otp/verify (real SCAPI clients)', () => {
    let requests: Recorded[];
    let slas: (request: Recorded) => Response;
    const bearer = { Authorization: `Bearer ${SHOPPER_TOKEN}` };

    beforeEach(() => {
        slas = () => Response.json({ code: 200 });
        requests = installNetwork((request) => {
            if (request.url.pathname.includes('/oauth2/otp/')) return slas(request);
            throw new Error(`Unexpected request: ${request.method} ${request.url.pathname}`);
        });
    });

    afterEach(removeNetwork);

    test('sends the shopper bearer and the code to SLAS and answers { verified: true }', async () => {
        const response = await postRoute(action, { email: 'a@b.c', code: '12345678' }, bearer);

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({ verified: true });
        expect(requests).toHaveLength(1);
        expect(requests[0].url.pathname).toMatch(/\/oauth2\/otp\/verify$/);
        expect(requests[0].authorization).toBe(`Bearer ${SHOPPER_TOKEN}`);
    });

    test('without a bearer answers 401 and sends nothing to SLAS', async () => {
        const response = await postRoute(action, { email: 'a@b.c', code: '12345678' });

        expect(response.status).toBe(401);
        expect(requests).toHaveLength(0);
    });

    test('answers 400 INVALID_INPUT when SLAS rejects the code with 400', async () => {
        slas = () => Response.json({ status_code: '400 BAD_REQUEST', message: 'invalid code' }, { status: 400 });

        const response = await postRoute(action, { email: 'a@b.c', code: '00000000' }, bearer);

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_INPUT' } });
    });
});
