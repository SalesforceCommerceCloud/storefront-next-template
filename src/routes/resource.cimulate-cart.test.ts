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

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { createApiClients } from '@/lib/api-clients.server';
import { fetchProductsByIds } from '@/lib/api/products.server';
import { getScapiMiddlewareRegistry } from '@/lib/scapi-middleware';
import { loggerContext } from '@/lib/logger.server';
import { getAuth } from '@/middlewares/auth.server';
import { mockAltSiteObject } from '@/test-utils/config';
import { basketMetadataContext, basketResourceContext, getBasketSnapshot } from '@/middlewares/basket.server';
import { action } from './resource.cimulate-cart';

vi.mock('@salesforce/storefront-next-runtime/config');
vi.mock('@/lib/api-clients.server');
vi.mock('@/lib/api/products.server');
vi.mock('@/middlewares/auth.server');
vi.mock('@salesforce/storefront-next-runtime/i18n', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/i18n')>()),
    getTranslation: () => ({ t: (key: string) => key }),
}));

const origin = 'https://store.example.com';
const scope = JSON.stringify(['RefArch', 'en-US', 'USD']);
const agentConfig = {
    enabled: true,
    commerceClientScriptSourceUrl: 'https://cdn.search.cimulate.ai/copilot-widget/1.69.0/messaging.umd.js',
    scrt2Url: 'https://example.salesforce-scrt.com',
    salesforceOrgId: '00D000000000001',
    esDeveloperName: 'Commerce_Agent',
};
const basket = (quantity: number) => ({
    basketId: 'basket',
    currency: 'USD',
    productItems: [{ itemId: 'line', productId: 'blue-small', quantity }],
    productSubTotal: 20 * quantity,
});
const clients = {
    basket: { getOrCreateBasket: vi.fn() },
    shopperProducts: { getProducts: vi.fn() },
    shopperCustomers: { getCustomerBaskets: vi.fn() },
    shopperBasketsV2: {
        getBasket: vi.fn(),
        updateBasket: vi.fn(),
        addItemToBasket: vi.fn(),
        updateItemInBasket: vi.fn(),
        removeItemFromBasket: vi.fn(),
        addCouponToBasket: vi.fn(),
    },
};

function send(context: RouterContextProvider, payload: object, requestOrigin = origin) {
    const request = new Request(`${origin}/resource/cimulate-cart`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: requestOrigin },
        body: JSON.stringify({ scope, ...payload }),
    });
    return action({ request, context, params: {}, pattern: '/resource/cimulate-cart', url: new URL(request.url) });
}

function setup() {
    const context = new RouterContextProvider();
    context.set(siteContext, {
        site: {
            ...mockAltSiteObject,
            supportedLocales: [...mockAltSiteObject.supportedLocales, { id: 'fr-FR', preferredCurrency: 'EUR' }],
            supportedCurrencies: [...mockAltSiteObject.supportedCurrencies, 'EUR'],
        },
        locale: { id: 'en-US', preferredCurrency: 'USD' },
        currency: 'USD',
    } as never);
    context.set(basketMetadataContext, { currency: 'USD', basketMarkedForDeletion: false });
    context.set(basketResourceContext, { snapshot: null, current: null, hydrated: false, error: null });
    return context;
}

async function readSession(context: RouterContextProvider): Promise<string> {
    const response = await send(context, { action: 'get' });
    expect(response.status).toBe(200);
    return (await response.json()).state.session as string;
}

describe('Shopper Agent cart resource', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(getConfig).mockReturnValue({
            features: {},
            cimulateAgent: { ...agentConfig, cc_cartTransport: 'direct' },
        } as never);
        vi.mocked(getAuth).mockReturnValue({ customerId: 'customer', accessToken: 'token', usid: 'guest-1' } as never);
        vi.mocked(createApiClients).mockReturnValue(clients as never);
        vi.mocked(fetchProductsByIds).mockResolvedValue([]);
        // Cart actions validate the selected product's native quantity rules in amount-based storefronts.
        clients.shopperProducts.getProducts.mockResolvedValue({
            data: { data: [{ id: 'blue-small', minOrderQuantity: 1, stepQuantity: 1 }] },
        });
        clients.shopperCustomers.getCustomerBaskets.mockResolvedValue({ data: { baskets: [basket(1)] } });
        clients.shopperBasketsV2.getBasket.mockResolvedValue({ data: basket(1) });
    });

    it('uses the discounted product total when SCAPI has not calculated an order total', async () => {
        vi.mocked(getConfig).mockReturnValue({
            features: {},
            commerce: { shopperAgent: { ...agentConfig, cc_cartTransport: ' Direct ' } },
        } as never);
        clients.shopperBasketsV2.getBasket.mockResolvedValue({ data: { ...basket(2), productTotal: 0 } });
        const response = await send(setup(), { action: 'get' });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ state: { cart: { subtotal: 40, total: 0 } } });
    });

    it('skips writes if their remaining budget was consumed looking up the basket', async () => {
        const session = await readSession(setup());
        let now = 0;
        const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
        try {
            clients.shopperBasketsV2.getBasket.mockImplementationOnce(() => {
                now = 1500;
                return Promise.resolve({ data: basket(1) });
            });
            const response = await send(setup(), {
                action: 'add',
                session,
                productId: 'blue-small',
                quantity: 1,
                remainingMs: 1000,
            });
            expect(response.status).toBe(408);
            expect(clients.shopperBasketsV2.addItemToBasket).not.toHaveBeenCalled();
        } finally {
            clock.mockRestore();
        }
    });

    it('checks the write deadline again after the storefront action performs an inventory lookup', async () => {
        const session = await readSession(setup());
        const context = setup();
        let now = 0;
        const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
        const sendToScapi = vi.fn();
        try {
            clients.shopperBasketsV2.updateItemInBasket.mockImplementationOnce(async () => {
                now = 1500;
                const [entry] = getScapiMiddlewareRegistry(context).entries();
                expect(entry.clients).toContain('shopperBasketsV2');
                const guard = entry.factory(context, clients as never);
                await guard?.onRequest?.({ request: new Request(origin, { method: 'PATCH' }) } as never);
                return sendToScapi();
            });
            const response = await send(context, {
                action: 'quantity',
                session,
                itemId: 'line',
                productId: 'blue-small',
                quantity: 1,
                remainingMs: 1000,
            });
            expect(response.status).toBe(408);
            expect(sendToScapi).not.toHaveBeenCalled();
        } finally {
            clock.mockRestore();
        }
    });

    it('distinguishes a failed initial lookup from an uncertain write', async () => {
        const session = await readSession(setup());
        clients.shopperCustomers.getCustomerBaskets.mockRejectedValueOnce(new Error('unavailable'));
        const response = await send(setup(), { action: 'add', session, productId: 'blue-small', quantity: 1 });
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ ok: false, writeNotStarted: true });
        expect(clients.shopperBasketsV2.addItemToBasket).not.toHaveBeenCalled();
    });

    it('skips temporary baskets and reads an empty cart without creating a basket', async () => {
        clients.shopperCustomers.getCustomerBaskets.mockResolvedValue({
            data: { baskets: [{ basketId: 'temporary', temporaryBasket: true }] },
        });
        const response = await send(setup(), { action: 'get' });
        expect(response.headers.get('Cache-Control')).toContain('no-store');
        expect(await response.json()).toMatchObject({ ok: true, state: { basket: null, cart: { items: [] } } });
        expect(clients.shopperBasketsV2.getBasket).not.toHaveBeenCalled();
        expect(clients.basket.getOrCreateBasket).not.toHaveBeenCalled();
    });

    it('adds the selected variant through the storefront action then publishes the authoritative basket', async () => {
        const session = await readSession(setup());
        const context = setup();
        clients.shopperCustomers.getCustomerBaskets.mockResolvedValue({ data: { baskets: [] } });
        clients.basket.getOrCreateBasket.mockResolvedValue({ basketId: 'basket', currency: 'USD' });
        clients.shopperBasketsV2.addItemToBasket.mockResolvedValue({ data: basket(2) });
        clients.shopperBasketsV2.getBasket.mockResolvedValue({ data: basket(3) });
        const response = await send(context, { action: 'add', session, productId: 'blue-small', quantity: 2 });
        expect(clients.basket.getOrCreateBasket).toHaveBeenCalledWith({ params: {}, body: { currency: 'USD' } });
        expect(clients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'basket' } },
            body: [{ productId: 'blue-small', quantity: 2, shipmentId: 'me' }],
        });
        expect(await response.json()).toMatchObject({
            ok: true,
            state: { cart: { items: [{ quantity: 3 }], checkoutButtonUrl: '/checkout' } },
        });
        expect(getBasketSnapshot(context)?.totalItemCount).toBe(3);
    });

    it('rejects stale authority and a mismatched line before mutation', async () => {
        const session = await readSession(setup());
        const mismatched = await send(setup(), { action: 'remove', session, itemId: 'line', productId: 'another' });
        expect(mismatched.status).toBe(409);
        vi.mocked(getAuth).mockReturnValue({ customerId: 'another-customer', accessToken: 'token' } as never);
        const stale = await send(setup(), { action: 'remove', session, itemId: 'line', productId: 'blue-small' });
        expect(stale.status).toBe(409);
        expect(clients.shopperBasketsV2.removeItemFromBasket).not.toHaveBeenCalled();
    });

    it('invalidates the cart session when the same shopper receives a new auth context', async () => {
        const auth = { customerId: 'customer', accessToken: 'token', usid: 'guest-1' };
        vi.mocked(getAuth).mockReturnValue({ ...auth, authGeneration: 'first' } as never);
        const session = await readSession(setup());

        vi.mocked(getAuth).mockReturnValue({ ...auth, authGeneration: 'second' } as never);
        const response = await send(setup(), { action: 'add', session, productId: 'blue-small', quantity: 1 });
        expect(response.status).toBe(409);
        expect(clients.shopperBasketsV2.addItemToBasket).not.toHaveBeenCalled();
    });

    it.each([0, -1, 1.5, '2'])('rejects quantity %s before looking up or creating a basket', async (quantity) => {
        expect((await send(setup(), { action: 'add', productId: 'blue-small', quantity })).status).toBe(400);
        expect(clients.shopperCustomers.getCustomerBaskets).not.toHaveBeenCalled();
        expect(clients.basket.getOrCreateBasket).not.toHaveBeenCalled();
    });

    it('uses the existing quantity and remove actions for the verified line', async () => {
        const session = await readSession(setup());
        const line = { session, itemId: 'line', productId: 'blue-small' };
        clients.shopperBasketsV2.getBasket.mockResolvedValue({ data: basket(2) });
        clients.shopperBasketsV2.updateItemInBasket.mockResolvedValue({ data: basket(1) });
        const update = await send(setup(), { ...line, action: 'quantity', quantity: 1 });
        expect(update.status).toBe(200);
        expect(clients.shopperBasketsV2.updateItemInBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'basket', itemId: 'line' } },
            body: { quantity: 1 },
        });

        clients.shopperBasketsV2.removeItemFromBasket.mockResolvedValue({ data: basket(0) });
        const remove = await send(setup(), { ...line, action: 'remove' });
        expect(remove.status).toBe(200);
        expect(clients.shopperBasketsV2.removeItemFromBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'basket', itemId: 'line' } },
        });
    });

    it('reprices in the selected currency before an edit and leaves View Cart read-only', async () => {
        const oldCurrency = { ...basket(1), currency: 'EUR' };
        clients.shopperBasketsV2.getBasket.mockResolvedValue({ data: oldCurrency });
        const session = await readSession(setup());
        expect(clients.shopperBasketsV2.updateBasket).not.toHaveBeenCalled();

        clients.shopperBasketsV2.getBasket
            .mockResolvedValueOnce({ data: oldCurrency })
            .mockResolvedValueOnce({ data: basket(2) });
        clients.shopperBasketsV2.updateBasket.mockResolvedValue({ data: basket(1) });
        clients.shopperBasketsV2.addItemToBasket.mockResolvedValue({ data: basket(2) });
        const response = await send(setup(), { action: 'add', session, productId: 'blue-small', quantity: 1 });
        expect(response.status).toBe(200);
        expect(clients.shopperBasketsV2.updateBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'basket' } },
            body: { currency: 'USD' },
        });
        expect(clients.shopperBasketsV2.updateBasket).toHaveBeenCalledBefore(clients.shopperBasketsV2.addItemToBasket);
    });

    it('keeps the storefront rejection for ineligible coupons and reads back the resulting basket', async () => {
        const session = await readSession(setup());
        const ineligible = {
            ...basket(1),
            couponItems: [{ code: 'SAVE', couponItemId: 'coupon', statusCode: 'no_applicable_promotion' }],
        };
        clients.shopperBasketsV2.addCouponToBasket.mockResolvedValue({ data: ineligible });
        clients.shopperBasketsV2.getBasket
            .mockResolvedValueOnce({ data: basket(1) })
            .mockResolvedValueOnce({ data: ineligible });
        const response = await send(setup(), { action: 'coupon', session, code: ' SAVE ' });
        expect(response.status).toBe(400);
        expect(clients.shopperBasketsV2.addCouponToBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'basket' } },
            body: { code: 'SAVE' },
        });
        expect(await response.json()).toMatchObject({
            ok: false,
            error: 'cart:promoCode.errors.invalidCode',
            state: { cart: { couponsApplied: [] } },
        });
    });

    it.each([
        ['applied', 409, 'alreadyApplied'],
        ['no_applicable_promotion', 400, 'invalidCode'],
    ])('rejects an existing %s code case-insensitively before writing', async (statusCode, status, message) => {
        const session = await readSession(setup());
        clients.shopperBasketsV2.getBasket.mockResolvedValue({
            data: { ...basket(1), couponItems: [{ code: 'Save', statusCode }] },
        });
        const result = await send(setup(), { action: 'coupon', code: ' SAVE ', session });
        expect(result.status).toBe(status);
        expect(await result.json()).toMatchObject({
            ok: false,
            error: `cart:promoCode.errors.${message}`,
            state: { cart: { coupons: [{ code: 'Save' }] } },
        });
        expect(clients.shopperBasketsV2.addCouponToBasket).not.toHaveBeenCalled();
    });

    it.each([
        ['applied', 200],
        ['adhoc', 200],
        ['no_applicable_promotion', 400],
        [undefined, 400],
    ])('checks the submitted code against its final basket status %s', async (statusCode, status) => {
        const session = await readSession(setup());
        const added = { code: 'Save', couponItemId: 'new', statusCode: 'applied' };
        clients.shopperBasketsV2.addCouponToBasket.mockResolvedValue({ data: { ...basket(1), couponItems: [added] } });
        clients.shopperBasketsV2.getBasket.mockResolvedValueOnce({ data: basket(1) }).mockResolvedValueOnce({
            data: {
                ...basket(1),
                couponItems: [{ ...added, code: 'other' }, ...(statusCode ? [{ ...added, statusCode }] : [])],
            },
        });
        const result = await send(setup(), { action: 'coupon', code: ' SAVE ', session });
        expect(result.status).toBe(status);
        expect(await result.json()).toMatchObject({ ok: status === 200, state: { cart: { id: 'basket' } } });
        expect(clients.shopperBasketsV2.addCouponToBasket).toHaveBeenCalledOnce();
        expect(fetchProductsByIds).not.toHaveBeenCalled();
    });

    it('keeps automatic, coupon and shipping discounts separate and preserves the pre-order line price', async () => {
        const coupon = { code: 'Save', couponItemId: 'coupon', statusCode: 'applied' };
        const sale = { price: -2, itemText: 'Sale' };
        const adjustment = { price: -3, couponCode: 'SAVE', itemText: 'Coupon' };
        clients.shopperBasketsV2.getBasket.mockResolvedValue({
            data: {
                ...basket(1),
                shippingTotal: 0,
                couponItems: [coupon],
                productItems: [
                    {
                        ...basket(1).productItems[0],
                        price: 100,
                        priceAfterOrderDiscount: 80,
                        priceAdjustments: [sale, adjustment, { ...adjustment, couponCode: 'save' }],
                    },
                ],
                orderPriceAdjustments: [sale, adjustment],
                shippingItems: [{ priceAdjustments: [sale, adjustment] }],
            },
        });
        const result = await send(setup(), { action: 'get' });
        expect((await result.json()).state.cart).toMatchObject({
            shippingCost: 5,
            shippingDiscount: 5,
            shippingPromotions: ['Sale'],
            promotionsDiscount: 2,
            couponsDiscount: 3,
            promotions: ['Sale'],
            items: [
                {
                    itemSubtotal: 92,
                    originalSubtotal: 100,
                    promotions: ['Sale'],
                    coupons: [{ code: 'Save', id: 'coupon', status: 'applied' }],
                },
            ],
        });
    });

    it('retains a confirmed coupon rejection when the follow-up read is unavailable', async () => {
        const session = await readSession(setup());
        clients.shopperBasketsV2.addCouponToBasket.mockResolvedValue({
            data: {
                ...basket(1),
                couponItems: [{ code: 'SAVE', couponItemId: 'coupon', statusCode: 'no_applicable_promotion' }],
            },
        });
        clients.shopperBasketsV2.getBasket
            .mockResolvedValueOnce({ data: basket(1) })
            .mockRejectedValueOnce(new Error('unavailable'));
        const response = await send(setup(), { action: 'coupon', session, code: 'SAVE' });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ ok: false, error: 'cart:promoCode.errors.invalidCode' });
    });

    it('records the origin denial before consulting shopper credentials or the basket', async () => {
        const context = setup();
        const warn = vi.fn();
        context.set(loggerContext, { warn } as never);
        const response = await send(context, { action: 'coupon', code: 'private-code' }, 'https://other.example.com');
        expect(response.status).toBe(403);
        expect(warn).toHaveBeenCalledExactlyOnceWith('Auth audit', {
            category: 'auth-audit',
            actor: 'unverified-requester',
            action: 'shopper-agent-direct-cart',
            target: 'shopper-basket',
            outcome: 'denied',
            reason: 'cross-origin',
            timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
        });
        expect(getAuth).not.toHaveBeenCalled();
        expect(createApiClients).not.toHaveBeenCalled();
    });

    it('keeps a shopper recovery key across locales and currencies while binding writes to their original scope', async () => {
        const first = (await (await send(setup(), { action: 'get' })).json()).state;
        expect(first.recoveryKey).toEqual(expect.any(String));
        const context = setup();
        context.set(siteContext, {
            ...context.get(siteContext),
            locale: { id: 'fr-FR', preferredCurrency: 'EUR' },
            currency: 'EUR',
        } as never);
        const newScope = JSON.stringify(['RefArch', 'fr-FR', 'EUR']);
        const read = async () => (await (await send(context, { action: 'get', scope: newScope })).json()).state;
        const next = await read();
        expect(next.recoveryKey).toBe(first.recoveryKey);
        expect(next.session).not.toBe(first.session);
        expect(
            (
                await send(context, {
                    action: 'add',
                    productId: 'blue-small',
                    quantity: 1,
                    scope: newScope,
                    session: first.session,
                })
            ).status
        ).toBe(409);
        vi.mocked(getAuth).mockReturnValue({
            customerId: 'other-shopper',
            accessToken: 'other-token',
            usid: 'guest-2',
        } as never);
        expect((await read()).recoveryKey).not.toBe(first.recoveryKey);
    });

    it('blocks cross-origin reads and agent-mode writes, and permits agent-mode storefront refreshes', async () => {
        expect((await send(setup(), { action: 'get' }, 'https://other.example.com')).status).toBe(403);
        vi.mocked(getConfig).mockReturnValue({ cimulateAgent: { ...agentConfig, cc_cartTransport: 'agent' } } as never);
        expect((await send(setup(), { action: 'coupon', code: 'X' })).status).toBe(404);
        expect(clients.shopperCustomers.getCustomerBaskets).not.toHaveBeenCalled();
        expect((await send(setup(), { action: 'get' })).status).toBe(200);
    });
});
