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
 * A headless client signs in with its guest basket. The route runs unmocked on the real SCAPI clients; only the
 * network is replaced, by a fake SLAS and Shopper Baskets that record what they receive.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { removeNetwork, postRoute } from '@/extensions/graphql-transport-http/test-utils/headless-session-network';
import {
    GUEST_TOKEN,
    GUEST_CUSTOMER_ID,
    GUEST_USID,
    REGISTERED_TOKEN,
    guestJwt,
    installBasketTenant,
} from '@/extensions/graphql-transport-http/test-utils/headless-basket-tenant';
import { action } from './api.v1.sessions.login';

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

describe('POST /api/v1/sessions/login with a guest basket (real SCAPI clients)', () => {
    let tenant: ReturnType<typeof installBasketTenant>;

    beforeEach(() => {
        tenant = installBasketTenant();
    });

    afterEach(removeNetwork);

    const signIn = (extra: Record<string, unknown> = { guestAccessToken: GUEST_TOKEN }) =>
        postRoute(action, { email: 'a@b.c', password: 'pw', ...extra });

    test('carries the guest USID through SLAS login and token exchange, then merges the guest basket', async () => {
        const response = await signIn();

        expect(response.status).toBe(200);
        expect(tenant.slasCalls().map((r) => r.body.get('usid'))).toEqual([GUEST_USID, GUEST_USID]);
        expect(tenant.transfers()).toHaveLength(1);
        expect(tenant.transfers()[0].authorization).toBe(`Bearer ${REGISTERED_TOKEN}`);
        expect(tenant.transfers()[0].url.searchParams.get('merge')).toBe('true');
        await expect(response.json()).resolves.toMatchObject({
            accessToken: REGISTERED_TOKEN,
            usid: GUEST_USID,
            customerId: 'registered-customer',
            basketId: 'basket-1',
        });
    });

    test('checks the guest token with SCAPI before it signs in', async () => {
        await signIn();

        const paths = tenant.requests.map((r) => r.url.pathname);
        const check = paths.findIndex((p) => p.endsWith(`/customers/${GUEST_CUSTOMER_ID}/baskets`));
        expect(check).toBeGreaterThanOrEqual(0);
        expect(check).toBeLessThan(paths.findIndex((p) => p.endsWith('/oauth2/login')));
        expect(tenant.requests[check].authorization).toBe(`Bearer ${GUEST_TOKEN}`);
    });

    test('reprices the merged basket with the registered token', async () => {
        await signIn();

        const reprice = tenant.requests.find(
            (r) => r.method === 'PATCH' && r.url.pathname.endsWith('/baskets/basket-1')
        );
        expect(reprice?.authorization).toBe(`Bearer ${REGISTERED_TOKEN}`);
    });

    test('answers basketId null when neither shopper had a basket (204)', async () => {
        tenant.setTransfer(() => new Response(null, { status: 204 }));

        const response = await signIn();

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toMatchObject({ accessToken: REGISTERED_TOKEN, basketId: null });
    });

    test('without a guest token it sends no USID, does not merge, and the response has no basketId', async () => {
        const response = await signIn({});

        expect(response.status).toBe(200);
        expect(tenant.requests.find((r) => r.url.pathname.endsWith('/oauth2/login'))?.body.has('usid')).toBe(false);
        expect(tenant.transfers()).toHaveLength(0);
        expect(await response.json()).not.toHaveProperty('basketId');
    });

    test('fails the request, with no tokens in the body, when the merge fails so the client can sign in again', async () => {
        tenant.setTransfer(() => Response.json({ title: 'boom' }, { status: 500 }));

        const response = await signIn();

        expect(response.status).toBeGreaterThanOrEqual(500);
        expect(JSON.stringify(await response.json())).not.toContain(REGISTERED_TOKEN);
    });

    test('refuses a guest token SCAPI does not accept, and never reaches SLAS', async () => {
        // Same claims, different signature: decodes fine, but SCAPI rejects it.
        const response = await signIn({ guestAccessToken: guestJwt('forged') });

        expect(response.status).toBe(401);
        expect(tenant.slasCalls()).toHaveLength(0);
        expect(tenant.transfers()).toHaveLength(0);
    });

    test.each([
        ['an expired token', guestJwt('', -10), 401],
        ['a non-JWT string', 'not-a-jwt', 400],
        ['a number', 42, 400],
    ])('refuses %s before any request', async (_name, guestAccessToken, status) => {
        const response = await signIn({ guestAccessToken });

        expect(response.status).toBe(status);
        expect(tenant.requests).toHaveLength(0);
    });
});
