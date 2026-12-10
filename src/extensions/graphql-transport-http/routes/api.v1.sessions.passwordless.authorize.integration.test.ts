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
 * A headless client starts a passwordless sign-in with its guest session. The route runs unmocked on the real SCAPI
 * clients; only the network is replaced, by a fake SLAS and Shopper Baskets that record what they receive.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { removeNetwork, postRoute } from '@/extensions/graphql-transport-http/test-utils/headless-session-network';
import {
    GUEST_TOKEN,
    GUEST_USID,
    guestJwt,
    installBasketTenant,
} from '@/extensions/graphql-transport-http/test-utils/headless-basket-tenant';
import { action } from './api.v1.sessions.passwordless.authorize';

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => {
    const { sessionTestConfig } = await import(
        '@/extensions/graphql-transport-http/test-utils/headless-session-config'
    );
    return {
        ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/config')>()),
        getConfig: vi.fn(() =>
            sessionTestConfig({ passwordlessLogin: { callbackUri: '/passwordless-callback', mode: 'callback' } })
        ),
    };
});

vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: vi.fn(() => ({ i18next: { language: 'en-US' } })),
}));

vi.mock('@/lib/origin', () => ({
    getAppOrigin: vi.fn(() => 'https://storefront.example.com'),
}));

describe('POST /api/v1/sessions/passwordless/authorize with a guest session (real SCAPI clients)', () => {
    let tenant: ReturnType<typeof installBasketTenant>;
    const authorizeCall = () => tenant.requests.find((r) => r.url.pathname.endsWith('/oauth2/passwordless/login'));

    beforeEach(() => {
        tenant = installBasketTenant();
    });

    afterEach(removeNetwork);

    test('binds the guest USID to the login at SLAS', async () => {
        const response = await postRoute(action, { userid: 'a@b.c', guestAccessToken: GUEST_TOKEN });

        expect(response.status).toBe(202);
        expect(authorizeCall()?.body.get('usid')).toBe(GUEST_USID);
    });

    test('refuses a guest token SCAPI does not accept, and never reaches SLAS', async () => {
        const response = await postRoute(action, { userid: 'a@b.c', guestAccessToken: guestJwt('forged') });

        expect(response.status).toBe(401);
        expect(tenant.slasCalls()).toHaveLength(0);
    });

    test('without a guest token it sends no USID', async () => {
        await postRoute(action, { userid: 'a@b.c' });

        expect(authorizeCall()?.body.has('usid')).toBe(false);
    });
});
