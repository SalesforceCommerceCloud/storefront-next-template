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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInstance } from 'i18next';
import { mockI18nContext } from '@salesforce/storefront-next-runtime/i18n';
import frenchMessages from '@/extensions/store-locator/locales/fr-FR/translations.json';
import germanMessages from '@/extensions/store-locator/locales/de-DE/translations.json';
import ukMessages from '@/extensions/store-locator/locales/en-GB/translations.json';
import { RouterContextProvider } from 'react-router';
import { getCheckoutDisplayError } from '@/components/checkout/utils/checkout-display-error';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { createCommerceApiClients } from '@/scapi';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { createTestContext } from '@/lib/test-utils';
import { assessCurrentStoreCart } from '@/extensions/store-locator/lib/store-cart-review/service.server';
import { completedChangeFixture } from '@/extensions/store-locator/tests/fixtures/completed-store-change';
import {
    assertStoreCartCheckout,
    createStoreCartCommerceGuard,
} from '@/extensions/store-locator/lib/store-cart-review/checkout.server';
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(),
}));
vi.mock('@/extensions/store-locator/lib/store-cart-review/service.server', () => ({ assessCurrentStoreCart: vi.fn() }));
const config = {
    pages: { cart: { allowMixedFulfillment: false } },
    url: { prefix: '/:siteId/:localeId' },
    features: {
        storeEntry: { enabled: true },
        localInventory: { enabled: true },
        shopperContext: {
            enabled: true,
            storeSelectionEnabled: true,
            storeSelection: {
                confirmedChanges: {
                    strategy: 'recoverable-sequential',
                    shippingMethodsByCurrency: { GBP: { pickup: 'pickup' } },
                },
            },
        },
    },
};
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getConfig).mockReturnValue(structuredClone(config) as unknown as ReturnType<typeof getConfig>);
    vi.mocked(assessCurrentStoreCart).mockResolvedValue(fixtureAssessment());
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});
function fixtureAssessment() {
    const assessment = completedChangeFixture().storeChange.cartAssessment;
    if (!assessment) throw new Error('Missing fixture assessment');
    return assessment;
}
const context = () => new RouterContextProvider();
const unresolved = (status: 'unavailable' | 'insufficient-quantity' = 'unavailable') => {
    const assessment = fixtureAssessment();
    assessment.inventoryReady = false;
    assessment.status = 'needs-attention';
    assessment.lines[0].status = status;
    assessment.lines[0].inventoryMatches = false;
    vi.mocked(assessCurrentStoreCart).mockResolvedValue(assessment);
};

describe('current-store server checkout preflight', () => {
    it.each([
        'unavailable',
        'insufficient-quantity',
    ] as const)('redirects checkout page loads when a line is %s', async (status) => {
        unresolved(status);
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
        const ctx = createTestContext() as RouterContextProvider;
        const site = ctx.get(siteContext);
        if (!site) throw new Error('Expected site context');
        ctx.set(siteContext, { ...site, site: { ...site.site, alias: 'grocery' } });

        const response = (await assertStoreCartCheckout(ctx, undefined, undefined, 'checkout').catch(
            (error: unknown) => error
        )) as Response;

        expect(response.status).toBe(302);
        expect(response.headers.get('Location')).toBe('/shop/grocery/en-GB/cart');
        expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    });
    it('leaves checkout verification failures on the existing error path', async () => {
        vi.mocked(assessCurrentStoreCart).mockRejectedValueOnce(new StoreCartError('STORE_CART_UNVERIFIED', 503));
        const response = (await assertStoreCartCheckout(context(), undefined, undefined, 'checkout').catch(
            (error: unknown) => error
        )) as Response;

        expect(response.status).toBe(503);
        expect(response.headers.has('Location')).toBe(false);
        expect(await response.json()).toMatchObject({ code: 'STORE_CART_UNVERIFIED' });
    });
    it.each([
        'payment',
        'placeOrder',
    ] as const)('leaves localInventory-only %s validation on its existing path', async (step) => {
        vi.mocked(getConfig).mockReturnValue({ features: { localInventory: { enabled: true } } } as never);
        await expect(assertStoreCartCheckout(context(), undefined, undefined, step)).resolves.toBeUndefined();
        expect(assessCurrentStoreCart).not.toHaveBeenCalled();
    });
    it('returns a redacted verification error for local inventory outages', async () => {
        vi.mocked(assessCurrentStoreCart).mockRejectedValueOnce(new Error('private-upstream-detail'));
        const result = (await assertStoreCartCheckout(context(), 'current').catch(
            (error: unknown) => error
        )) as Response;
        expect(result.status).toBe(503);
        const text = await result.text();
        expect(text).toContain('STORE_CART_UNVERIFIED');
        expect(text).not.toContain('private-upstream-detail');
    });
    it('blocks retained old-inventory/unavailable items before checkout or payment', async () => {
        unresolved();
        const response = await assertStoreCartCheckout(context(), 'completed-cart').catch((error: unknown) => error);
        expect(response).toBeInstanceOf(Response);
        expect((response as Response).status).toBe(409);
        expect(await (response as Response).json()).toMatchObject({
            success: false,
            code: 'STORE_CART_REVIEW_REQUIRED',
            error: { code: 'STORE_CART_REVIEW_REQUIRED', message: expect.any(String) },
            step: 'placeOrder',
        });
    });
    it.each([
        'payment',
        'placeOrder',
    ] as const)('returns visible localized %s errors for checkout consumers', async (step) => {
        unresolved();
        const response = (await assertStoreCartCheckout(context(), 'completed-cart', undefined, step).catch(
            (error: unknown) => error
        )) as Response;
        const body = await response.json();
        expect(body.step).toBe(step);
        expect(body.error.code).toBe('STORE_CART_REVIEW_REQUIRED');
        expect(getCheckoutDisplayError(body, step, (key) => `translated:${key}`)).toBe(
            'translated:extStoreLocator:storeLocator.cartReview.checkoutBlocked'
        );
    });
    it('uses localized and fallback labels for concurrent checkout errors', async () => {
        unresolved();
        const makeLocalizedContext = async (
            locale: string,
            messages: typeof frenchMessages | typeof germanMessages
        ) => {
            const instance = createInstance();
            await instance.init({
                lng: locale,
                fallbackLng: 'en-GB',
                resources: { 'en-GB': { extStoreLocator: ukMessages }, [locale]: { extStoreLocator: messages } },
                interpolation: { escapeValue: false },
            });
            const ctx = context();
            mockI18nContext(ctx, { locale, instance });
            return ctx;
        };
        const [fr, uk, de] = await Promise.all([
            makeLocalizedContext('fr-FR', frenchMessages),
            makeLocalizedContext('en-GB', ukMessages),
            makeLocalizedContext('de-DE', germanMessages),
        ]);
        // getTranslation(context) uses request-owned i18n during SSR, not the browser singleton.
        vi.stubGlobal('window', undefined);
        try {
            const responses = await Promise.all(
                [fr, uk, de].map((ctx) =>
                    assertStoreCartCheckout(ctx, 'completed-cart').catch((error: unknown) => error as Response)
                )
            );
            const bodies = await Promise.all(responses.map((response) => (response as Response).json()));
            expect(bodies[0].error.message).toBe(frenchMessages.storeLocator.cartReview.checkoutBlocked);
            expect(bodies[1].error.message).toBe(ukMessages.storeLocator.cartReview.checkoutBlocked);
            expect(bodies[2].error.message).toBe(ukMessages.storeLocator.cartReview.checkoutBlocked);
        } finally {
            vi.unstubAllGlobals();
        }
    });
    it('does not permit another basket even when current inventory is ready', async () => {
        await expect(assertStoreCartCheckout(context(), 'another')).rejects.toMatchObject({ status: 409 });
    });
    it('passes the cancellation signal to fresh assessment and allows ready current stock', async () => {
        const ctx = context(),
            signal = new AbortController().signal;
        await expect(assertStoreCartCheckout(ctx, 'completed-cart', signal)).resolves.toBeUndefined();
        expect(assessCurrentStoreCart).toHaveBeenCalledWith(ctx, signal);
    });
    it('fails closed on stale or unverified stock rather than treating it as unavailable', async () => {
        vi.mocked(assessCurrentStoreCart).mockRejectedValue(new StoreCartError('STORE_CART_UNVERIFIED', 503));
        await expect(assertStoreCartCheckout(context(), 'completed-cart')).rejects.toMatchObject({ status: 503 });
    });
    it('preserves disabled configuration behavior', async () => {
        vi.mocked(getConfig).mockReturnValue({ features: {} } as unknown as ReturnType<typeof getConfig>);
        await expect(assertStoreCartCheckout(context(), 'other')).resolves.toBeUndefined();
        expect(assessCurrentStoreCart).not.toHaveBeenCalled();
    });
});

describe.each(['coordinated-switch', 'local-inventory-only'])('native commerce request boundary (%s)', (mode) => {
    it.each([
        'order',
        'add-payment',
        'update-payment',
    ])('blocks direct SDK %s without sending its native write', async (operation) => {
        unresolved();
        if (mode === 'local-inventory-only') {
            vi.mocked(getConfig).mockReturnValue({
                features: { localInventory: { enabled: true }, storeEntry: { enabled: false } },
            } as unknown as ReturnType<typeof getConfig>);
        }
        const network = vi.fn(() => Promise.resolve(Response.json({})));
        const clients = createCommerceApiClients({
            baseUrl: 'https://api.example.test',
            organizationId: 'org',
            siteId: 'site',
            clientId: 'client',
            redirectUri: 'http://localhost:5277/callback',
            fetch: network,
        });
        const ctx = context();
        clients.shopperOrders.use(createStoreCartCommerceGuard(ctx, 'shopperOrders'));
        clients.shopperBasketsV2.use(createStoreCartCommerceGuard(ctx, 'shopperBasketsV2'));
        const call =
            operation === 'order'
                ? clients.shopperOrders.createOrder({ params: {}, body: { basketId: 'completed-cart' } })
                : operation === 'add-payment'
                  ? clients.shopperBasketsV2.addPaymentInstrumentToBasket({
                        params: { path: { basketId: 'completed-cart' } },
                        body: { paymentMethodId: 'CREDIT_CARD' },
                    })
                  : clients.shopperBasketsV2.updatePaymentInstrumentInBasket({
                        params: { path: { basketId: 'completed-cart', paymentInstrumentId: 'card' } },
                        body: { amount: 20 },
                    });
        if (mode === 'coordinated-switch') {
            await expect(call).rejects.toMatchObject({ status: 409 });
            expect(network).not.toHaveBeenCalled();
        } else {
            await call;
            expect(network).toHaveBeenCalledOnce();
            expect(assessCurrentStoreCart).not.toHaveBeenCalled();
        }
    });
    it('does not block native inventory/basket reads or payment removal used for repair', async () => {
        const middleware = createStoreCartCommerceGuard(context(), 'shopperBasketsV2');
        for (const [method, path] of [
            ['GET', '/baskets/completed-cart'],
            ['DELETE', '/baskets/completed-cart/payment-instruments/card'],
        ]) {
            await middleware.onRequest?.({
                request: new Request(`https://api.example.test${path}`, { method }),
            } as never);
        }
        expect(assessCurrentStoreCart).not.toHaveBeenCalled();
    });
});

it('performs one assessment per native payment/order boundary and never reuses it across writes', async () => {
    const ctx = context();
    const payment = createStoreCartCommerceGuard(ctx, 'shopperBasketsV2');
    const order = createStoreCartCommerceGuard(ctx, 'shopperOrders');
    await payment.onRequest?.({
        request: new Request('https://api.example.test/baskets/completed-cart/payment-instruments', { method: 'POST' }),
    } as never);
    expect(assessCurrentStoreCart).toHaveBeenCalledTimes(1);
    unresolved();
    const failure = await order.onRequest?.({
        request: new Request('https://api.example.test/orders', {
            method: 'POST',
            body: JSON.stringify({ basketId: 'completed-cart' }),
        }),
    } as never);
    expect(failure).toMatchObject({ status: 409 });
    expect(assessCurrentStoreCart).toHaveBeenCalledTimes(2);
});
