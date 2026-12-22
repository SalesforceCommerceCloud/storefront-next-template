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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { createApiClients } from '@/lib/api-clients.server';
import { authContext, authStorageContext } from '@/middlewares/auth.utils';
import { createMaintenance, maintenanceContext } from '@/lib/maintenance';
import { loggerContext } from '@/lib/logger.server';
import { mockConfig } from '@/test-utils/config';
import type { ShopperBasketsV2 } from '@/scapi';

vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(),
}));
vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: () => ({
        t: (key: string) => key,
        i18next: { language: 'en-GB' },
    }),
}));
vi.mock('@/lib/origin', () => ({ getAppOrigin: () => 'https://storefront.example.com' }));

let basket: ShopperBasketsV2.schemas['Basket'];
let requests: Request[];
function context() {
    const ctx = new RouterContextProvider();
    ctx.set(siteContext, { site: { id: 'test-site' }, locale: { id: 'en-GB' } } as never);
    ctx.set(authContext, { ref: Promise.resolve({ accessToken: 'test-token', userType: 'guest' as const }) });
    ctx.set(
        authStorageContext,
        new Map([
            ['accessToken', 'test-token'],
            ['userType', 'guest'],
        ])
    );
    ctx.set(maintenanceContext, createMaintenance());
    ctx.set(loggerContext, { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never);
    return ctx;
}
beforeEach(() => {
    requests = [];
    basket = {
        basketId: 'basket',
        shipments: [{ shipmentId: 'me' }, { shipmentId: 'collect', c_fromStoreId: 'A' }],
        productItems: [{ itemId: 'one', shipmentId: 'collect', productId: 'sku', quantity: 1 }],
    };
    vi.mocked(getConfig).mockReturnValue({
        ...mockConfig,
        features: { ...mockConfig.features, shopperContext: { enabled: false }, localInventory: { enabled: false } },
        pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, allowMixedFulfillment: false } },
    } as never);
    vi.stubGlobal('window', undefined);
    vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            requests.push(input instanceof Request ? input : new Request(input, init));
            return Promise.resolve(Response.json(basket));
        })
    );
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

describe('fulfillment policy with actual SDK clients and mocked transport', () => {
    it('rejects an item add before transport receives a write', async () => {
        const clients = createApiClients(context());
        await expect(
            clients.shopperBasketsV2.addItemToBasket({
                params: { path: { basketId: 'basket' } },
                body: [{ productId: 'new', quantity: 1, shipmentId: 'me' }],
            })
        ).rejects.toMatchObject({ status: 409 });
        expect(requests).toHaveLength(1);
        expect(requests[0].method).toBe('GET');
        expect(requests[0].headers.get('Authorization')).toBe('Bearer test-token');
    });
    it('allows native pickup-only writes', async () => {
        await createApiClients(context()).shopperBasketsV2.addItemToBasket({
            params: { path: { basketId: 'basket' } },
            body: [{ productId: 'new', quantity: 1, shipmentId: 'collect' }],
        });
        expect(requests.map((request) => request.method)).toEqual(['GET', 'POST']);
    });
    it('blocks actual SDK payment and order writes for a merged mixed basket', async () => {
        basket.productItems?.push({ itemId: 'two', productId: 'other', shipmentId: 'me', quantity: 1 });
        const clients = createApiClients(context());
        await expect(
            clients.shopperBasketsV2.addPaymentInstrumentToBasket({
                params: { path: { basketId: 'basket' } },
                body: { paymentMethodId: 'CREDIT_CARD' },
            })
        ).rejects.toMatchObject({ status: 409 });
        await expect(
            clients.shopperOrders.createOrder({ params: {}, body: { basketId: 'basket' } })
        ).rejects.toMatchObject({
            status: 409,
        });
        expect(requests.map((request) => request.method)).toEqual(['GET', 'GET']);
    });
    it('bypasses a previously cached basket before payment', async () => {
        const clients = createApiClients(context());
        await clients.shopperBasketsV2.getBasket({ params: { path: { basketId: 'basket' } } });
        basket.productItems?.push({ itemId: 'two', productId: 'other', shipmentId: 'me', quantity: 1 });
        await expect(
            clients.shopperBasketsV2.addPaymentInstrumentToBasket({
                params: { path: { basketId: 'basket' } },
                body: { paymentMethodId: 'CREDIT_CARD' },
            })
        ).rejects.toMatchObject({ status: 409 });
        expect(requests.map((request) => request.method)).toEqual(['GET', 'GET']);
    });
    it('permits pickup-only orders and delivery-only orders', async () => {
        await createApiClients(context()).shopperOrders.createOrder({ params: {}, body: { basketId: 'basket' } });
        basket.productItems = [{ itemId: 'one', productId: 'sku', shipmentId: 'me', quantity: 1 }];
        await createApiClients(context()).shopperOrders.createOrder({ params: {}, body: { basketId: 'basket' } });
        expect(requests.map((request) => request.method)).toEqual(['GET', 'POST', 'GET', 'POST']);
    });
    it('does not add a policy read or reject mixed mode when the setting is missing', async () => {
        vi.mocked(getConfig).mockReturnValue({
            ...mockConfig,
            features: {},
            pages: {
                ...mockConfig.pages,
                cart: { ...mockConfig.pages.cart, allowMixedFulfillment: undefined },
            },
        } as never);
        await createApiClients(context()).shopperBasketsV2.addItemToBasket({
            params: { path: { basketId: 'basket' } },
            body: [{ productId: 'new', quantity: 1, shipmentId: 'me' }],
        });
        expect(requests.map((request) => request.method)).toEqual(['POST']);
    });
});
