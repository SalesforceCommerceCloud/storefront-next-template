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
 * A headless client exchanges its passwordless code for a session and keeps its guest basket. The route runs unmocked
 * on the real SCAPI clients; only the network is replaced, by a fake SLAS and Shopper Baskets that record what they
 * receive.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { removeNetwork, postRoute } from '@/extensions/graphql-transport-http/test-utils/headless-session-network';
import {
    REGISTERED_TOKEN,
    installBasketTenant,
} from '@/extensions/graphql-transport-http/test-utils/headless-basket-tenant';
import { action } from './api.v1.sessions.passwordless.token';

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

describe('POST /api/v1/sessions/passwordless/token with a guest basket (real SCAPI clients)', () => {
    let tenant: ReturnType<typeof installBasketTenant>;

    beforeEach(() => {
        tenant = installBasketTenant();
    });

    afterEach(removeNetwork);

    test('merges the guest basket when asked to', async () => {
        const response = await postRoute(action, { code: '123456', userid: 'a@b.c', mergeGuestBasket: true });

        expect(response.status).toBe(200);
        expect(tenant.transfers()).toHaveLength(1);
        expect(tenant.transfers()[0].authorization).toBe(`Bearer ${REGISTERED_TOKEN}`);
        await expect(response.json()).resolves.toMatchObject({ accessToken: REGISTERED_TOKEN, basketId: 'basket-1' });
    });

    test('does not merge unless asked to', async () => {
        const response = await postRoute(action, { code: '123456', userid: 'a@b.c' });

        expect(response.status).toBe(200);
        expect(tenant.transfers()).toHaveLength(0);
        expect(await response.json()).not.toHaveProperty('basketId');
    });
});
