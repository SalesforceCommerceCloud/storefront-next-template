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
import { RouterContextProvider, type ActionFunctionArgs } from 'react-router';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { assertStoreCartCheckout } from '@/extensions/store-locator/lib/store-cart-review/checkout.server';
// Shared preflight is stubbed in action unit tests; the native transport boundary has its own integration tests.
vi.mock('@/extensions/store-locator/lib/store-cart-review/checkout.server', () => ({
    assertStoreCartCheckout: vi.fn(() => Promise.resolve()),
    createStoreCartCommerceGuard: vi.fn(() => ({})),
}));
beforeEach(() => {
    vi.mocked(assertStoreCartCheckout).mockResolvedValue(undefined);
});
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { mockConfig } from '@/test-utils/config';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { action } from './action.place-order';
import { getBasket, updateBasketResource } from '@/middlewares/basket.server';
import { getAuth } from '@/middlewares/auth.server';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { createFormDataRequest } from '@/test-utils/request-helpers';
import { resourceRoutes } from '@/route-paths';
import {
    savePaymentMethodToCustomerViaOrder,
    saveShippingAddressToCustomer,
    saveBillingAddressToCustomer,
    updateCustomerContactInfo,
    getCustomerProfileForCheckout,
    updateCustomerCustomAttributes,
} from '@/lib/api/customer.server';
import { uiConfig } from '@/lib/config.ui';
import {
    getBasketCurrency,
    calculateBasket,
    addPaymentInstrumentToBasket,
    updatePaymentInstrumentInBasket,
    updateBillingAddressForBasket,
} from '@/lib/api/basket.server';
import { createApiClients } from '@/lib/api-clients.server';
import { getAddressBookFromCustomer, getPaymentMethodsFromCustomer } from '@/lib/customer/profile-utils';
import { ApiError, InventoryQuantityError, type ShopperBasketsV2 } from '@/scapi';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
import { LocalInventoryError } from '@/lib/product/local-inventory-error';

vi.mock('@/middlewares/basket.server', () => ({
    getBasket: vi.fn(),
    updateBasketResource: vi.fn(),
    destroyBasket: vi.fn(),
}));

vi.mock('@/middlewares/auth.server', () => ({
    getAuth: vi.fn(),
}));

vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: vi.fn(),
}));

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));

vi.mock('@/extensions/multiship/lib/api/basket.server', () => ({
    resolveEmptyShipments: vi.fn(),
}));

vi.mock('@/lib/api-clients.server');
vi.mock('@/lib/api/basket.server');
vi.mock('@/lib/api/customer.server');
vi.mock('@/lib/customer/profile-utils');
vi.mock('@/lib/error-handler');
vi.mock('@/lib/url.server', () => ({
    buildUrlFromContext: vi.fn((to: string) => to),
}));

async function parsePlaceOrderResponse(
    response: Response
): Promise<{ success?: boolean; error?: string; step?: string }> {
    return response.json() as Promise<{ success?: boolean; error?: string; step?: string }>;
}

describe('action.place-order action', () => {
    const mockContext: ActionFunctionArgs['context'] = new RouterContextProvider();
    mockContext.set(appConfigContext, mockConfig);

    beforeEach(() => {
        vi.clearAllMocks();
        // Return translation key as-is so tests can assert the exact key used (catches wrong-key regressions)
        vi.mocked(getTranslation).mockReturnValue({
            i18next: {} as any,
            t: ((key: string) => key) as any,
        });
        vi.mocked(getCustomerProfileForCheckout).mockResolvedValue({} as any);
        vi.mocked(getAddressBookFromCustomer).mockReturnValue([]);
        // syncPaymentInstrumentAmount calls this; default to passthrough so tests
        // that don't care about the sync don't have to set up a return value.
        vi.mocked(updatePaymentInstrumentInBasket).mockImplementation((_ctx, basketId, _piId, instrument) =>
            Promise.resolve({ basketId, paymentInstruments: [instrument] } as any)
        );
    });

    test.each([
        [new InventoryQuantityError(), 400, 'INVALID_INPUT'],
        [new LocalInventoryError('INVALID_INVENTORY_LIST'), 503, 'OPERATION_FAILED'],
        [
            new CommerceContextError('STORE_CHANGE_CONFIRMATION_REQUIRED', 409),
            409,
            'STORE_CHANGE_CONFIRMATION_REQUIRED',
        ],
    ])('preserves checkout validation status for %s', async (error, status, code) => {
        vi.mocked(getBasket).mockRejectedValueOnce(error);
        const response = await action({
            request: createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {}),
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);
        expect(response.status).toBe(status);
        expect(response.headers.get('Cache-Control')).toBe('private, no-store');
        expect(await response.json()).toMatchObject({ success: false, error: { code }, step: 'placeOrder' });
    });

    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    test('blocks retained unresolved items before payment initialization or order creation', async () => {
        vi.mocked(getBasket).mockResolvedValue({
            current: { basketId: 'active', customerInfo: { email: 'fixture@example.test' }, productItems: [] },
        } as unknown as Awaited<ReturnType<typeof getBasket>>);
        vi.mocked(assertStoreCartCheckout).mockRejectedValueOnce(
            Response.json({ code: 'STORE_CART_REVIEW_REQUIRED' }, { status: 409 })
        );
        const response = await action({
            request: createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {}),
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);
        expect(response.status).toBe(409);
        expect(calculateBasket).not.toHaveBeenCalled();
        expect(addPaymentInstrumentToBasket).not.toHaveBeenCalled();
        expect(updatePaymentInstrumentInBasket).not.toHaveBeenCalled();
        expect(createApiClients).not.toHaveBeenCalled();
    });
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    test('preserves the standard checkout shared confirmation payload', async () => {
        const change = {
            success: false as const,
            code: 'STORE_CHANGE_CONFIRMATION_REQUIRED' as const,
            current: { storeId: 'A' },
            candidate: { storeId: 'B' },
        };
        vi.mocked(getBasket).mockRejectedValueOnce(new CommerceContextError(change.code, 409, { change }));
        const response = await action({
            request: createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {}),
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ ...change, error: { code: change.code } });
    });

    test('returns noActiveBasket when basket is missing', async () => {
        vi.mocked(getBasket).mockResolvedValue({ current: undefined } as any);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
        const response = await action({
            request,
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);

        expect(response).toBeInstanceOf(Response);
        expect(response.status).toBe(400);
        const body = await parsePlaceOrderResponse(response);
        expect(body.success).toBe(false);
        expect(body.error).toEqual(expect.objectContaining({ message: 'No active basket found' }));
        expect(body.step).toBe('placeOrder');
    });

    test('returns emailRequired when basket has no customer email', async () => {
        vi.mocked(getBasket).mockResolvedValue({
            current: {
                basketId: 'b1',
                productItems: [],
                shipments: [],
            },
        } as any);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
        const response = await action({
            request,
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);

        expect(response.status).toBe(400);
        const body = await parsePlaceOrderResponse(response);
        expect(body.success).toBe(false);
        expect(body.error).toEqual(expect.objectContaining({ message: 'Customer email is required' }));
    });

    test('returns shippingMethodRequired when a non-empty shipment has no shipping method', async () => {
        vi.mocked(getBasket).mockResolvedValue({
            current: {
                basketId: 'b1',
                customerInfo: { email: 'test@example.com' },
                productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 'me' }],
                shipments: [
                    {
                        shipmentId: 'me',
                        shippingAddress: {
                            address1: '123 Main St',
                            city: 'Austin',
                            postalCode: '78701',
                            countryCode: 'US',
                        },
                        // no shippingMethod
                    },
                ],
            },
        } as any);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
        const response = await action({
            request,
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);

        expect(response).toBeInstanceOf(Response);
        expect(response.status).toBe(400);
        const body = await parsePlaceOrderResponse(response);
        expect(body.success).toBe(false);
        expect(body.step).toBe('placeOrder');
        expect(body.error).toEqual(expect.objectContaining({ message: 'Shipping method is required' }));
    });

    test('returns shippingAddressRequired when a non-empty shipment has no shipping address', async () => {
        vi.mocked(getBasket).mockResolvedValue({
            current: {
                basketId: 'b1',
                customerInfo: { email: 'test@example.com' },
                productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 'me' }],
                shipments: [
                    {
                        shipmentId: 'me',
                        // no shippingAddress
                        shippingMethod: { id: 'ground', name: 'Ground' },
                    },
                ],
            },
        } as any);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
        const response = await action({
            request,
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);

        expect(response.status).toBe(400);
        const body = await parsePlaceOrderResponse(response);
        expect(body.success).toBe(false);
        expect(body.error).toEqual(expect.objectContaining({ message: 'Shipping address is required' }));
    });

    test('places a CCT guest order without a shopper token or customer ID', async () => {
        const basket = {
            basketId: 'guest-basket',
            customerInfo: { email: 'guest@example.com' },
            productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground' },
                },
            ],
            paymentInstruments: [{ paymentInstrumentId: 'pi1' }],
            billingAddress: { address1: '123 Main St', city: 'Austin', postalCode: '78701', countryCode: 'US' },
            orderTotal: 99.99,
        };
        vi.mocked(getBasket).mockResolvedValue({ current: basket } as any);
        vi.mocked(getAuth).mockReturnValue({
            authMode: 'client-context-token',
            userType: 'guest',
            usid: 'verified-usid',
        } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        vi.mocked(calculateBasket).mockResolvedValue(basket as any);
        const createOrder = vi.fn().mockResolvedValue({ data: { orderNo: 'guest-order' } });
        vi.mocked(createApiClients).mockReturnValue({ shopperOrders: { createOrder } } as any);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
        const response = await action({
            request,
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);

        expect(response.status).toBe(302);
        expect(createOrder).toHaveBeenCalledWith(expect.objectContaining({ body: { basketId: 'guest-basket' } }));
        expect(getCustomerProfileForCheckout).not.toHaveBeenCalled();
    });

    test('calls savePaymentMethodToCustomerViaOrder when savePaymentToProfile is true and customer is logged in', async () => {
        const basketWithPayment = {
            basketId: 'b1',
            customerInfo: { email: 'test@example.com' },
            productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            paymentInstruments: [{ paymentInstrumentId: 'pi1', amount: 99.99 }],
            billingAddress: { address1: '123 Main St', city: 'Austin', postalCode: '78701', countryCode: 'US' },
            orderTotal: 99.99,
        };

        vi.mocked(getBasket).mockResolvedValue({ current: basketWithPayment } as any);
        vi.mocked(getAuth).mockReturnValue({ customerId: 'cust-1' } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        vi.mocked(calculateBasket).mockResolvedValue({ ...basketWithPayment, basketId: 'b1' } as any);
        vi.mocked(createApiClients).mockReturnValue({
            shopperOrders: {
                createOrder: vi.fn().mockResolvedValue({
                    data: {
                        orderNo: 'O-1',
                        paymentInstruments: [
                            {
                                paymentInstrumentId: 'order-pi1',
                                paymentMethodId: 'CREDIT_CARD',
                                paymentCard: {
                                    cardType: 'Visa',
                                    expirationMonth: 12,
                                    expirationYear: 2030,
                                    holder: 'Test User',
                                    numberLastDigits: '4242',
                                },
                            },
                        ],
                    },
                }),
            },
        } as any);
        vi.mocked(savePaymentMethodToCustomerViaOrder).mockResolvedValue(true);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
            shouldCreateAccount: 'false',
            savePaymentToProfile: 'true',
        });
        const response = await action({
            request,
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);

        expect(response).toBeInstanceOf(Response);
        expect(response.status).toBe(302);
        expect(vi.mocked(savePaymentMethodToCustomerViaOrder)).toHaveBeenCalledWith(
            mockContext,
            'O-1',
            expect.objectContaining({
                paymentMethodId: 'CREDIT_CARD',
                paymentCard: expect.objectContaining({
                    cardType: 'Visa',
                    holder: 'Test User',
                }),
            })
        );
    });

    test('returns 500 and does NOT call createOrder when payment-amount sync fails', async () => {
        const basketWithPayment = {
            basketId: 'b1',
            customerInfo: { email: 'test@example.com' },
            productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            paymentInstruments: [{ paymentInstrumentId: 'pi1', amount: 50, paymentCard: { cardType: 'Visa' } }],
            billingAddress: { address1: '123 Main St', city: 'Austin', postalCode: '78701', countryCode: 'US' },
            orderTotal: 99.99,
        };

        vi.mocked(getBasket).mockResolvedValue({ current: basketWithPayment } as any);
        vi.mocked(getAuth).mockReturnValue({ customerId: 'cust-1' } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        vi.mocked(calculateBasket).mockResolvedValue({ ...basketWithPayment, basketId: 'b1' } as any);
        // Override the passthrough default: simulate SCAPI failure on amount sync.
        vi.mocked(updatePaymentInstrumentInBasket).mockRejectedValue(new Error('SCAPI down'));
        const createOrderMock = vi.fn();
        vi.mocked(createApiClients).mockReturnValue({
            shopperOrders: { createOrder: createOrderMock },
        } as any);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
        const response = await action({
            request,
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);

        expect(response.status).toBe(500);
        // The whole point: createOrder must not run when the basket and instrument
        // are out of sync, otherwise OMS will reject the resulting order.
        expect(createOrderMock).not.toHaveBeenCalled();
    });

    test('zero-total (flag on): places a $0 order with no payment/billing and stamps c_swatchSetClaimedAt', async () => {
        const swatchBasket = {
            basketId: 'b-sw',
            customerInfo: { email: 'test@example.com' },
            productItems: [
                {
                    itemId: 'sw1',
                    productId: 'fabric-swatch-slate-linen',
                    quantity: 1,
                    shipmentId: 's1',
                },
            ],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            // No paymentInstruments, no billingAddress — the point of the zero-total path.
            orderTotal: 0,
        };

        vi.mocked(getBasket).mockResolvedValue({ current: swatchBasket } as any);
        vi.mocked(getAuth).mockReturnValue({ customerId: 'cust-1', userType: 'registered' } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        vi.mocked(calculateBasket).mockResolvedValue({ ...swatchBasket } as any);
        vi.mocked(updateCustomerCustomAttributes).mockResolvedValue(true as any);
        const createOrderMock = vi
            .fn()
            .mockResolvedValue({ data: { orderNo: 'O-SW', productItems: swatchBasket.productItems } });
        vi.mocked(createApiClients).mockReturnValue({ shopperOrders: { createOrder: createOrderMock } } as any);

        const original = uiConfig.checkout.allowZeroTotalOrders;
        uiConfig.checkout.allowZeroTotalOrders = true;
        try {
            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            // Order placed (redirect) without a payment instrument or billing address.
            expect(response.status).toBe(302);
            expect(createOrderMock).toHaveBeenCalledWith(expect.objectContaining({ body: { basketId: 'b-sw' } }));
            // Per-shopper limit stamped.
            expect(vi.mocked(updateCustomerCustomAttributes)).toHaveBeenCalledWith(
                mockContext,
                'cust-1',
                expect.objectContaining({ c_swatchSetClaimedAt: expect.any(String) })
            );
        } finally {
            uiConfig.checkout.allowZeroTotalOrders = original;
        }
    });

    test('zero-total flag off: a $0 basket without payment still requires payment (other verticals unchanged)', async () => {
        const zeroBasket = {
            basketId: 'b-z',
            customerInfo: { email: 'test@example.com' },
            productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            orderTotal: 0,
        };
        vi.mocked(getBasket).mockResolvedValue({ current: zeroBasket } as any);
        vi.mocked(getAuth).mockReturnValue({ customerId: 'cust-1', userType: 'registered' } as any);
        vi.mocked(getPaymentMethodsFromCustomer).mockReturnValue([]);
        const createOrderMock = vi.fn();
        vi.mocked(createApiClients).mockReturnValue({ shopperOrders: { createOrder: createOrderMock } } as any);

        // Force the flag off so this asserts flag-off behavior on EVERY vertical — including furniture,
        // whose config defaults allowZeroTotalOrders to true. Relying on the vertical default made the
        // furniture test run take the zero-total path (calling the unmocked calculateBasket) and 500.
        const original = uiConfig.checkout.allowZeroTotalOrders;
        uiConfig.checkout.allowZeroTotalOrders = false;
        try {
            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            // Flag off → payment gate still enforced even at $0 total.
            expect(response.status).toBe(400);
            expect(createOrderMock).not.toHaveBeenCalled();
        } finally {
            uiConfig.checkout.allowZeroTotalOrders = original;
        }
    });

    test('zero-total flag on: a non-$0 basket without payment still requires payment (gate not bypassed)', async () => {
        const pricedBasket = {
            basketId: 'b-priced',
            customerInfo: { email: 'test@example.com' },
            productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            // No paymentInstruments, no billingAddress — but the total is non-zero.
            orderTotal: 49.99,
        };

        vi.mocked(getBasket).mockResolvedValue({ current: pricedBasket } as any);
        vi.mocked(getAuth).mockReturnValue({ customerId: 'cust-1', userType: 'registered' } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        vi.mocked(calculateBasket).mockResolvedValue({ ...pricedBasket } as any);
        vi.mocked(getPaymentMethodsFromCustomer).mockReturnValue([]);
        const createOrderMock = vi.fn();
        vi.mocked(createApiClients).mockReturnValue({ shopperOrders: { createOrder: createOrderMock } } as any);

        const original = uiConfig.checkout.allowZeroTotalOrders;
        uiConfig.checkout.allowZeroTotalOrders = true;
        try {
            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            // Flag on, but a non-zero total must still hit the payment gate — the zero-total path
            // must not silently swallow priced orders.
            expect(response.status).toBe(400);
            const body = await parsePlaceOrderResponse(response);
            expect(body.error).toEqual(expect.objectContaining({ message: 'Payment information is required' }));
            expect(createOrderMock).not.toHaveBeenCalled();
        } finally {
            uiConfig.checkout.allowZeroTotalOrders = original;
        }
    });

    test('zero-total flag on: rejects (409) when the basket gains a cost between the provisional and final calculate', async () => {
        // The provisional (payment-gate) calculate sees $0, so the payment/billing gates are skipped.
        // Between then and createOrder the basket gains a cost (a concurrent add-to-cart, or a shipping
        // cost applied by resolveEmptyShipments). The authoritative post-shipment calculate must catch
        // this and fail closed rather than place an unpaid, now-priced order.
        const swatchBasket = {
            basketId: 'b-latch',
            customerInfo: { email: 'test@example.com' },
            productItems: [{ itemId: 'sw1', productId: 'fabric-swatch-slate-linen', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            orderTotal: 0,
        };

        vi.mocked(getBasket).mockResolvedValue({ current: swatchBasket } as any);
        vi.mocked(getAuth).mockReturnValue({ customerId: 'cust-1', userType: 'registered' } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        // First calculate (provisional gate) = $0; second calculate (authoritative) = now priced.
        vi.mocked(calculateBasket)
            .mockResolvedValueOnce({ ...swatchBasket, orderTotal: 0 } as any)
            .mockResolvedValueOnce({ ...swatchBasket, orderTotal: 42.0 } as any);
        const createOrderMock = vi.fn();
        vi.mocked(createApiClients).mockReturnValue({ shopperOrders: { createOrder: createOrderMock } } as any);

        const original = uiConfig.checkout.allowZeroTotalOrders;
        uiConfig.checkout.allowZeroTotalOrders = true;
        try {
            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(409);
            const body = await parsePlaceOrderResponse(response);
            expect(body.error).toEqual(expect.objectContaining({ code: 'CONFLICT' }));
            // The now-priced order must never be placed with payment/billing/fraud bypassed.
            expect(createOrderMock).not.toHaveBeenCalled();
        } finally {
            uiConfig.checkout.allowZeroTotalOrders = original;
        }
    });

    test('zero-total flag on: blocks a repeat swatch order (403) when the customer already claimed their set', async () => {
        // Generic-path guard: the shopper added swatch SKUs via the regular PDP/cart (bypassing the
        // swatch action) and reached place-order. Because they already carry c_swatchSetClaimedAt, the
        // shared place-order route must reject before createOrder rather than grant a second free set.
        const swatchBasket = {
            basketId: 'b-repeat',
            customerInfo: { email: 'claimed@example.com' },
            productItems: [{ itemId: 'sw1', productId: 'fabric-swatch-slate-linen', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            orderTotal: 0,
        };

        vi.mocked(getBasket).mockResolvedValue({ current: swatchBasket } as any);
        vi.mocked(getAuth).mockReturnValue({ customerId: 'cust-claimed', userType: 'registered' } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        vi.mocked(calculateBasket).mockResolvedValue({ ...swatchBasket } as any);
        // Profile already carries the claim stamp → the one-set limit is spent.
        vi.mocked(getCustomerProfileForCheckout).mockResolvedValue({
            customer: { customerId: 'cust-claimed', c_swatchSetClaimedAt: '2026-01-01T00:00:00.000Z' },
        } as any);
        const createOrderMock = vi.fn();
        vi.mocked(createApiClients).mockReturnValue({ shopperOrders: { createOrder: createOrderMock } } as any);

        const original = uiConfig.checkout.allowZeroTotalOrders;
        uiConfig.checkout.allowZeroTotalOrders = true;
        try {
            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(403);
            const body = await parsePlaceOrderResponse(response);
            expect(body.error).toEqual(
                expect.objectContaining({ message: 'You have already ordered your free swatches' })
            );
            // The repeat free set must never be placed.
            expect(createOrderMock).not.toHaveBeenCalled();
        } finally {
            uiConfig.checkout.allowZeroTotalOrders = original;
        }
    });

    test('zero-total flag on: fails closed (503) when the swatch claim profile cannot be loaded', async () => {
        // getCustomerProfileForCheckout returns null on a SCAPI failure. Because the claim stamp is the
        // only record of the one-set limit, an unverifiable profile must NOT default to "not claimed" —
        // the order is rejected with a retryable error instead of granting a possible second free set.
        const swatchBasket = {
            basketId: 'b-noprofile',
            customerInfo: { email: 'noprofile@example.com' },
            productItems: [{ itemId: 'sw1', productId: 'fabric-swatch-slate-linen', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            orderTotal: 0,
        };

        vi.mocked(getBasket).mockResolvedValue({ current: swatchBasket } as any);
        vi.mocked(getAuth).mockReturnValue({ customerId: 'cust-x', userType: 'registered' } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        vi.mocked(calculateBasket).mockResolvedValue({ ...swatchBasket } as any);
        // SCAPI failure loading the profile → null.
        vi.mocked(getCustomerProfileForCheckout).mockResolvedValue(null as any);
        const createOrderMock = vi.fn();
        vi.mocked(createApiClients).mockReturnValue({ shopperOrders: { createOrder: createOrderMock } } as any);

        const original = uiConfig.checkout.allowZeroTotalOrders;
        uiConfig.checkout.allowZeroTotalOrders = true;
        try {
            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(503);
            expect(createOrderMock).not.toHaveBeenCalled();
        } finally {
            uiConfig.checkout.allowZeroTotalOrders = original;
        }
    });

    test('saves payment method and addresses for checkout-registration even without savePaymentToProfile', async () => {
        const shippingAddress = {
            firstName: 'Jane',
            lastName: 'Doe',
            address1: '456 Oak Ave',
            city: 'Dallas',
            postalCode: '75201',
            countryCode: 'US',
            stateCode: 'TX',
        };
        const billingAddress = {
            firstName: 'Jane',
            lastName: 'Doe',
            address1: '789 Elm St',
            city: 'Dallas',
            postalCode: '75202',
            countryCode: 'US',
            stateCode: 'TX',
            phone: '+1 555-123-4567',
        };
        const basketWithPayment = {
            basketId: 'b1',
            customerInfo: { email: 'new@example.com' },
            productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress,
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            paymentInstruments: [{ paymentInstrumentId: 'pi1', amount: 49.99 }],
            billingAddress,
            orderTotal: 49.99,
        };

        vi.mocked(getBasket).mockResolvedValue({ current: basketWithPayment } as any);
        vi.mocked(getAuth).mockReturnValue({ userType: 'registered', customerId: 'new-cust-1' } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        vi.mocked(calculateBasket).mockResolvedValue({ ...basketWithPayment, basketId: 'b1' } as any);
        vi.mocked(createApiClients).mockReturnValue({
            shopperOrders: {
                createOrder: vi.fn().mockResolvedValue({
                    data: {
                        orderNo: 'O-2',
                        customerInfo: { email: 'new@example.com' },
                        shipments: [{ shippingAddress }],
                        billingAddress,
                        paymentInstruments: [
                            {
                                paymentInstrumentId: 'order-pi2',
                                paymentMethodId: 'CREDIT_CARD',
                                paymentCard: {
                                    cardType: 'Mastercard',
                                    expirationMonth: 6,
                                    expirationYear: 2029,
                                    holder: 'Jane Doe',
                                    numberLastDigits: '5678',
                                },
                            },
                        ],
                    },
                }),
            },
        } as any);
        vi.mocked(savePaymentMethodToCustomerViaOrder).mockResolvedValue(true);
        vi.mocked(saveShippingAddressToCustomer).mockResolvedValue(true);
        vi.mocked(saveBillingAddressToCustomer).mockResolvedValue(true);
        vi.mocked(updateCustomerContactInfo).mockResolvedValue(true);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
            shouldCreateAccount: 'true',
            checkoutRegistrationIntent: 'true',
            savePaymentToProfile: 'false',
            useDifferentBilling: 'true',
        });
        const response = await action({
            request,
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);

        expect(response).toBeInstanceOf(Response);
        expect(response.status).toBe(302);

        expect(vi.mocked(savePaymentMethodToCustomerViaOrder)).toHaveBeenCalledWith(
            mockContext,
            'O-2',
            expect.objectContaining({
                paymentMethodId: 'CREDIT_CARD',
                paymentCard: expect.objectContaining({
                    cardType: 'Mastercard',
                    holder: 'Jane Doe',
                }),
            })
        );
        expect(vi.mocked(saveShippingAddressToCustomer)).toHaveBeenCalledWith(
            mockContext,
            'new-cust-1',
            shippingAddress,
            true
        );
        expect(vi.mocked(saveBillingAddressToCustomer)).toHaveBeenCalledWith(mockContext, 'new-cust-1', billingAddress);
        expect(vi.mocked(updateCustomerContactInfo)).toHaveBeenCalledWith(mockContext, 'new-cust-1', {
            phone: '+1 555-123-4567',
        });
    });

    test('saves payment, shipping address and phone for newly registered shopper with empty profile (shouldCreateAccount=false)', async () => {
        const shippingAddress = {
            firstName: 'Alex',
            lastName: 'Smith',
            address1: '100 Pine St',
            city: 'Houston',
            postalCode: '77001',
            countryCode: 'US',
            stateCode: 'TX',
        };
        const billingAddress = {
            firstName: 'Alex',
            lastName: 'Smith',
            address1: '100 Pine St',
            city: 'Houston',
            postalCode: '77001',
            countryCode: 'US',
            stateCode: 'TX',
            phone: '+1 5559998888',
        };
        const basketWithPayment = {
            basketId: 'b1',
            customerInfo: { email: 'otp-user@example.com' },
            productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress,
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            paymentInstruments: [{ paymentInstrumentId: 'pi1', amount: 59.99 }],
            billingAddress,
            orderTotal: 59.99,
        };

        vi.mocked(getBasket).mockResolvedValue({ current: basketWithPayment } as any);
        vi.mocked(getAuth).mockReturnValue({ userType: 'registered', customerId: 'new-otp-cust' } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        vi.mocked(calculateBasket).mockResolvedValue({ ...basketWithPayment, basketId: 'b1' } as any);
        vi.mocked(createApiClients).mockReturnValue({
            shopperOrders: {
                createOrder: vi.fn().mockResolvedValue({
                    data: {
                        orderNo: 'O-3',
                        customerInfo: { email: 'otp-user@example.com' },
                        shipments: [{ shippingAddress }],
                        billingAddress,
                        paymentInstruments: [
                            {
                                paymentInstrumentId: 'order-pi3',
                                paymentMethodId: 'CREDIT_CARD',
                                paymentCard: { cardType: 'Visa', holder: 'Alex Smith', numberLastDigits: '1111' },
                            },
                        ],
                    },
                }),
            },
        } as any);
        // Empty profile: no addresses, no phoneHome
        vi.mocked(getCustomerProfileForCheckout).mockResolvedValue({
            customer: { customerId: 'new-otp-cust', login: 'otp-user@example.com' },
            addresses: [],
            paymentInstruments: [],
        } as any);
        vi.mocked(savePaymentMethodToCustomerViaOrder).mockResolvedValue(true);
        vi.mocked(saveShippingAddressToCustomer).mockResolvedValue(true);
        vi.mocked(saveBillingAddressToCustomer).mockResolvedValue(true);
        vi.mocked(updateCustomerContactInfo).mockResolvedValue(true);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
            shouldCreateAccount: 'false',
            savePaymentToProfile: 'false',
        });
        const response = await action({
            request,
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);

        expect(response).toBeInstanceOf(Response);
        expect(response.status).toBe(302);

        // Payment SHOULD be saved (empty profile triggers isNewlyRegisteredWithEmptyProfile)
        expect(vi.mocked(savePaymentMethodToCustomerViaOrder)).toHaveBeenCalledWith(
            mockContext,
            'O-3',
            expect.objectContaining({
                paymentMethodId: 'CREDIT_CARD',
            })
        );

        // Shipping address and phone SHOULD be saved (empty profile)
        expect(vi.mocked(saveShippingAddressToCustomer)).toHaveBeenCalledWith(
            mockContext,
            'new-otp-cust',
            shippingAddress,
            true
        );
        // Billing address should NOT be saved because useDifferentBilling is not set
        expect(vi.mocked(saveBillingAddressToCustomer)).not.toHaveBeenCalled();
        expect(vi.mocked(updateCustomerContactInfo)).toHaveBeenCalledWith(mockContext, 'new-otp-cust', {
            phone: '+1 5559998888',
        });
    });

    test('does not save addresses for existing registered shopper with populated profile', async () => {
        const basketWithPayment = {
            basketId: 'b1',
            customerInfo: { email: 'existing@example.com' },
            productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            paymentInstruments: [{ paymentInstrumentId: 'pi1', amount: 99.99 }],
            billingAddress: { address1: '123 Main St', city: 'Austin', postalCode: '78701', countryCode: 'US' },
            orderTotal: 99.99,
        };

        vi.mocked(getBasket).mockResolvedValue({ current: basketWithPayment } as any);
        vi.mocked(getAuth).mockReturnValue({ userType: 'registered', customerId: 'existing-cust' } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        vi.mocked(calculateBasket).mockResolvedValue({ ...basketWithPayment, basketId: 'b1' } as any);
        vi.mocked(createApiClients).mockReturnValue({
            shopperOrders: {
                createOrder: vi.fn().mockResolvedValue({
                    data: { orderNo: 'O-4', paymentInstruments: [{ paymentInstrumentId: 'order-pi4' }] },
                }),
            },
        } as any);
        // Populated profile: has addresses and phoneHome
        vi.mocked(getCustomerProfileForCheckout).mockResolvedValue({
            customer: { customerId: 'existing-cust', phoneHome: '+1 1111111111' },
            addresses: [{ addressId: 'addr-1', address1: '999 Elm St' }],
            paymentInstruments: [],
        } as any);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
            shouldCreateAccount: 'false',
            savePaymentToProfile: 'false',
        });
        await action({
            request,
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);

        // Should not save addresses or phone for an existing registered shopper
        expect(vi.mocked(saveShippingAddressToCustomer)).not.toHaveBeenCalled();
        expect(vi.mocked(saveBillingAddressToCustomer)).not.toHaveBeenCalled();
        expect(vi.mocked(updateCustomerContactInfo)).not.toHaveBeenCalled();
    });

    test('does not call savePaymentMethodToCustomerViaOrder when savePaymentToProfile is false', async () => {
        const basketWithPayment = {
            basketId: 'b1',
            customerInfo: { email: 'test@example.com' },
            productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            paymentInstruments: [{ paymentInstrumentId: 'pi1', amount: 99.99 }],
            billingAddress: { address1: '123 Main St', city: 'Austin', postalCode: '78701', countryCode: 'US' },
            orderTotal: 99.99,
        };

        vi.mocked(getBasket).mockResolvedValue({ current: basketWithPayment } as any);
        vi.mocked(getAuth).mockReturnValue({ customerId: 'cust-1' } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        vi.mocked(calculateBasket).mockResolvedValue({ ...basketWithPayment, basketId: 'b1' } as any);
        vi.mocked(createApiClients).mockReturnValue({
            shopperOrders: {
                createOrder: vi.fn().mockResolvedValue({
                    data: { orderNo: 'O-1', paymentInstruments: [{ paymentInstrumentId: 'order-pi1' }] },
                }),
            },
        } as any);
        vi.mocked(savePaymentMethodToCustomerViaOrder).mockResolvedValue(true);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
            shouldCreateAccount: 'false',
            savePaymentToProfile: 'false',
        });
        await action({ request, context: mockContext, params: {} } as ActionFunctionArgs);

        expect(savePaymentMethodToCustomerViaOrder).not.toHaveBeenCalled();
    });

    describe('retryProfileSave behavior', () => {
        const shippingAddress = {
            firstName: 'Retry',
            lastName: 'Test',
            address1: '100 Retry St',
            city: 'Austin',
            postalCode: '78701',
            countryCode: 'US',
            stateCode: 'TX',
        };

        function setupCheckoutRegistrationMocks(overrides?: {
            saveShippingResult?: boolean | boolean[];
            savePaymentResult?: boolean | boolean[];
            savePhoneResult?: boolean | boolean[];
        }) {
            const basket = {
                basketId: 'b1',
                customerInfo: { email: 'retry@example.com' },
                productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
                shipments: [{ shipmentId: 's1', shippingAddress, shippingMethod: { id: 'ground', name: 'Ground' } }],
                paymentInstruments: [{ paymentInstrumentId: 'pi1', amount: 79.99 }],
                billingAddress: { ...shippingAddress, phone: '+1 5551234567' },
                orderTotal: 79.99,
            };

            vi.mocked(getBasket).mockResolvedValue({ current: basket } as any);
            vi.mocked(getAuth).mockReturnValue({ userType: 'registered', customerId: 'retry-cust' } as any);
            vi.mocked(getBasketCurrency).mockReturnValue('USD');
            vi.mocked(calculateBasket).mockResolvedValue({ ...basket, basketId: 'b1' } as any);
            vi.mocked(createApiClients).mockReturnValue({
                shopperOrders: {
                    createOrder: vi.fn().mockResolvedValue({
                        data: {
                            orderNo: 'O-retry',
                            customerInfo: { email: 'retry@example.com' },
                            shipments: [{ shippingAddress }],
                            billingAddress: { ...shippingAddress, phone: '+1 5551234567' },
                            paymentInstruments: [
                                {
                                    paymentInstrumentId: 'order-pi-retry',
                                    paymentMethodId: 'CREDIT_CARD',
                                    paymentCard: {
                                        cardType: 'Visa',
                                        expirationMonth: 3,
                                        expirationYear: 2028,
                                        holder: 'Retry Test',
                                        numberLastDigits: '9999',
                                    },
                                },
                            ],
                        },
                    }),
                },
            } as any);

            const shippingResults = overrides?.saveShippingResult;
            if (Array.isArray(shippingResults)) {
                const mock = vi.mocked(saveShippingAddressToCustomer);
                shippingResults.forEach((r) => mock.mockResolvedValueOnce(r));
            } else {
                vi.mocked(saveShippingAddressToCustomer).mockResolvedValue(shippingResults ?? true);
            }

            const paymentResults = overrides?.savePaymentResult;
            if (Array.isArray(paymentResults)) {
                const mock = vi.mocked(savePaymentMethodToCustomerViaOrder);
                paymentResults.forEach((r) => mock.mockResolvedValueOnce(r));
            } else {
                vi.mocked(savePaymentMethodToCustomerViaOrder).mockResolvedValue(paymentResults ?? true);
            }

            const phoneResults = overrides?.savePhoneResult;
            if (Array.isArray(phoneResults)) {
                const mock = vi.mocked(updateCustomerContactInfo);
                phoneResults.forEach((r) => mock.mockResolvedValueOnce(r));
            } else {
                vi.mocked(updateCustomerContactInfo).mockResolvedValue(phoneResults ?? true);
            }
        }

        test('retries shipping address save when first attempt fails', async () => {
            setupCheckoutRegistrationMocks({
                saveShippingResult: [false, true],
            });

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
                shouldCreateAccount: 'true',
                checkoutRegistrationIntent: 'true',
            });
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(302);
            expect(vi.mocked(saveShippingAddressToCustomer)).toHaveBeenCalledTimes(2);
        });

        test('retries phone save when first attempt fails', async () => {
            setupCheckoutRegistrationMocks({
                savePhoneResult: [false, true],
            });

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
                shouldCreateAccount: 'true',
                checkoutRegistrationIntent: 'true',
            });
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(302);
            expect(vi.mocked(updateCustomerContactInfo)).toHaveBeenCalledTimes(2);
        });

        test('retries payment method save when first attempt fails', async () => {
            setupCheckoutRegistrationMocks({
                savePaymentResult: [false, true],
            });

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
                shouldCreateAccount: 'true',
                checkoutRegistrationIntent: 'true',
            });
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(302);
            expect(vi.mocked(savePaymentMethodToCustomerViaOrder)).toHaveBeenCalledTimes(2);
        });

        test('completes order even when profile save fails after retry', async () => {
            setupCheckoutRegistrationMocks({
                saveShippingResult: [false, false],
                savePhoneResult: [false, false],
                savePaymentResult: [false, false],
            });

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
                shouldCreateAccount: 'true',
                checkoutRegistrationIntent: 'true',
            });
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            // Order still succeeds even when all profile saves fail
            expect(response.status).toBe(302);
        });

        test('completes order when a profile save throws (e.g. validateAddress) instead of returning false', async () => {
            setupCheckoutRegistrationMocks();
            // Simulate an unexpected throw bubbling out of the per-save helper - exercises
            // the route-level catch that prevents a 500 after the order is already created.
            vi.mocked(saveShippingAddressToCustomer).mockRejectedValue(new Error('validateAddress: city required'));

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
                shouldCreateAccount: 'true',
                checkoutRegistrationIntent: 'true',
            });
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(302);
        });

        test('does not retry when first attempt succeeds', async () => {
            setupCheckoutRegistrationMocks({
                saveShippingResult: true,
                savePhoneResult: true,
                savePaymentResult: true,
            });

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
                shouldCreateAccount: 'true',
                checkoutRegistrationIntent: 'true',
            });
            await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(vi.mocked(saveShippingAddressToCustomer)).toHaveBeenCalledTimes(1);
            expect(vi.mocked(savePaymentMethodToCustomerViaOrder)).toHaveBeenCalledTimes(1);
            expect(vi.mocked(updateCustomerContactInfo)).toHaveBeenCalledTimes(1);
        });
    });

    describe('deduplication guards', () => {
        const shippingAddress = {
            firstName: 'Dedup',
            lastName: 'Test',
            address1: '200 Dedup Ln',
            city: 'Dallas',
            postalCode: '75201',
            countryCode: 'US',
            stateCode: 'TX',
        };

        function setupDeduplicationMocks() {
            const basket = {
                basketId: 'b1',
                customerInfo: { email: 'dedup@example.com' },
                productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
                shipments: [{ shipmentId: 's1', shippingAddress, shippingMethod: { id: 'ground', name: 'Ground' } }],
                paymentInstruments: [{ paymentInstrumentId: 'pi1', amount: 120.0 }],
                billingAddress: { ...shippingAddress, phone: '+1 5559990000' },
                orderTotal: 120.0,
            };

            vi.mocked(getBasket).mockResolvedValue({ current: basket } as any);
            vi.mocked(getAuth).mockReturnValue({ userType: 'registered', customerId: 'dedup-cust' } as any);
            vi.mocked(getBasketCurrency).mockReturnValue('USD');
            vi.mocked(calculateBasket).mockResolvedValue({ ...basket, basketId: 'b1' } as any);
            vi.mocked(createApiClients).mockReturnValue({
                shopperOrders: {
                    createOrder: vi.fn().mockResolvedValue({
                        data: {
                            orderNo: 'O-dedup',
                            customerInfo: { email: 'dedup@example.com' },
                            shipments: [{ shippingAddress }],
                            billingAddress: { ...shippingAddress, phone: '+1 5559990000' },
                            paymentInstruments: [
                                {
                                    paymentInstrumentId: 'order-pi-dedup',
                                    paymentMethodId: 'CREDIT_CARD',
                                    paymentCard: {
                                        cardType: 'Visa',
                                        expirationMonth: 12,
                                        expirationYear: 2030,
                                        holder: 'Dedup Test',
                                        numberLastDigits: '4242',
                                    },
                                },
                            ],
                        },
                    }),
                },
            } as any);
            vi.mocked(savePaymentMethodToCustomerViaOrder).mockResolvedValue(true);
            vi.mocked(saveShippingAddressToCustomer).mockResolvedValue(true);
            vi.mocked(updateCustomerContactInfo).mockResolvedValue(true);
        }

        test('skips shipping address save when address already exists on profile', async () => {
            setupDeduplicationMocks();
            // Return matching address from getAddressBookFromCustomer
            vi.mocked(getAddressBookFromCustomer).mockReturnValue([
                {
                    firstName: 'dedup',
                    lastName: 'test',
                    address1: '200 dedup ln',
                    city: 'dallas',
                    postalCode: '75201',
                    countryCode: 'us',
                    stateCode: 'tx',
                } as any,
            ]);

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
                shouldCreateAccount: 'true',
                checkoutRegistrationIntent: 'true',
            });
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(302);
            expect(vi.mocked(saveShippingAddressToCustomer)).not.toHaveBeenCalled();
        });

        test('skips payment save when matching card already exists on profile', async () => {
            setupDeduplicationMocks();
            vi.mocked(getCustomerProfileForCheckout).mockResolvedValue({
                customer: { customerId: 'dedup-cust' },
                addresses: [],
                paymentInstruments: [{ paymentInstrumentId: 'existing-pi' }],
            } as any);
            vi.mocked(getPaymentMethodsFromCustomer).mockReturnValue([
                {
                    maskedNumber: '************4242',
                    expirationMonth: 12,
                    expirationYear: 2030,
                } as any,
            ]);

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
                shouldCreateAccount: 'true',
                checkoutRegistrationIntent: 'true',
            });
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(302);
            expect(vi.mocked(savePaymentMethodToCustomerViaOrder)).not.toHaveBeenCalled();
        });

        test('skips phone save when profile phone matches contact phone', async () => {
            setupDeduplicationMocks();
            vi.mocked(getCustomerProfileForCheckout).mockResolvedValue({
                customer: { customerId: 'dedup-cust', phoneHome: '+1 5559990000' },
                addresses: [],
                paymentInstruments: [],
            } as any);

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
                shouldCreateAccount: 'true',
                checkoutRegistrationIntent: 'true',
                contactPhone: '+1 5559990000',
            });
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(302);
            expect(vi.mocked(updateCustomerContactInfo)).not.toHaveBeenCalled();
        });
    });

    describe('checkoutRegistrationIntent gate', () => {
        test('does not trigger registration saves when checkoutRegistrationIntent is missing', async () => {
            const basket = {
                basketId: 'b1',
                customerInfo: { email: 'gate@example.com' },
                productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
                shipments: [
                    {
                        shipmentId: 's1',
                        shippingAddress: {
                            firstName: 'Gate',
                            lastName: 'Test',
                            address1: '300 Gate St',
                            city: 'Houston',
                            postalCode: '77001',
                            countryCode: 'US',
                        },
                        shippingMethod: { id: 'ground', name: 'Ground' },
                    },
                ],
                paymentInstruments: [{ paymentInstrumentId: 'pi1', amount: 50.0 }],
                billingAddress: { address1: '300 Gate St', city: 'Houston', postalCode: '77001', countryCode: 'US' },
                orderTotal: 50.0,
            };

            vi.mocked(getBasket).mockResolvedValue({ current: basket } as any);
            vi.mocked(getAuth).mockReturnValue({ userType: 'registered', customerId: 'gate-cust' } as any);
            vi.mocked(getBasketCurrency).mockReturnValue('USD');
            vi.mocked(calculateBasket).mockResolvedValue({ ...basket, basketId: 'b1' } as any);
            vi.mocked(createApiClients).mockReturnValue({
                shopperOrders: {
                    createOrder: vi.fn().mockResolvedValue({
                        data: {
                            orderNo: 'O-gate',
                            shipments: [{ shippingAddress: basket.shipments[0].shippingAddress }],
                            billingAddress: basket.billingAddress,
                            paymentInstruments: [
                                {
                                    paymentInstrumentId: 'order-pi-gate',
                                    paymentMethodId: 'CREDIT_CARD',
                                    paymentCard: {
                                        cardType: 'Visa',
                                        expirationMonth: 1,
                                        expirationYear: 2029,
                                        holder: 'Gate Test',
                                        numberLastDigits: '1111',
                                    },
                                },
                            ],
                        },
                    }),
                },
            } as any);
            // Profile with data so isNewlyRegisteredWithEmptyProfile is false
            vi.mocked(getCustomerProfileForCheckout).mockResolvedValue({
                customer: { customerId: 'gate-cust', phoneHome: '+1 2223334444' },
                addresses: [{ addressId: 'a1', address1: '999 Existing' }],
                paymentInstruments: [],
            } as any);

            // shouldCreateAccount=true but checkoutRegistrationIntent is missing/false
            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
                shouldCreateAccount: 'true',
                checkoutRegistrationIntent: 'false',
                savePaymentToProfile: 'false',
            });
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(302);
            // No registration saves should fire without the intent flag
            expect(vi.mocked(savePaymentMethodToCustomerViaOrder)).not.toHaveBeenCalled();
            expect(vi.mocked(saveShippingAddressToCustomer)).not.toHaveBeenCalled();
            expect(vi.mocked(saveBillingAddressToCustomer)).not.toHaveBeenCalled();
            expect(vi.mocked(updateCustomerContactInfo)).not.toHaveBeenCalled();
        });

        test('uses contactPhone from formData over basket fields', async () => {
            const basket = {
                basketId: 'b1',
                customerInfo: { email: 'phone@example.com' },
                productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
                shipments: [
                    {
                        shipmentId: 's1',
                        shippingAddress: {
                            firstName: 'Phone',
                            lastName: 'Test',
                            address1: '400 Phone St',
                            city: 'Austin',
                            postalCode: '78701',
                            countryCode: 'US',
                        },
                        shippingMethod: { id: 'ground', name: 'Ground' },
                    },
                ],
                paymentInstruments: [{ paymentInstrumentId: 'pi1', amount: 30.0 }],
                billingAddress: {
                    address1: '400 Phone St',
                    city: 'Austin',
                    postalCode: '78701',
                    countryCode: 'US',
                    phone: '+1 0000000000',
                },
                orderTotal: 30.0,
            };

            vi.mocked(getBasket).mockResolvedValue({ current: basket } as any);
            vi.mocked(getAuth).mockReturnValue({ userType: 'registered', customerId: 'phone-cust' } as any);
            vi.mocked(getBasketCurrency).mockReturnValue('USD');
            vi.mocked(calculateBasket).mockResolvedValue({ ...basket, basketId: 'b1' } as any);
            vi.mocked(createApiClients).mockReturnValue({
                shopperOrders: {
                    createOrder: vi.fn().mockResolvedValue({
                        data: {
                            orderNo: 'O-phone',
                            shipments: [{ shippingAddress: basket.shipments[0].shippingAddress }],
                            billingAddress: basket.billingAddress,
                            paymentInstruments: [
                                {
                                    paymentInstrumentId: 'order-pi-phone',
                                    paymentMethodId: 'CREDIT_CARD',
                                    paymentCard: {
                                        cardType: 'Visa',
                                        expirationMonth: 5,
                                        expirationYear: 2027,
                                        holder: 'Phone Test',
                                        numberLastDigits: '3333',
                                    },
                                },
                            ],
                        },
                    }),
                },
            } as any);
            vi.mocked(savePaymentMethodToCustomerViaOrder).mockResolvedValue(true);
            vi.mocked(saveShippingAddressToCustomer).mockResolvedValue(true);
            vi.mocked(updateCustomerContactInfo).mockResolvedValue(true);

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {
                shouldCreateAccount: 'true',
                checkoutRegistrationIntent: 'true',
                contactPhone: '+1 8885551234',
            });
            await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            // Phone from formData should be used, not the billing address phone
            expect(vi.mocked(updateCustomerContactInfo)).toHaveBeenCalledWith(mockContext, 'phone-cust', {
                phone: '+1 8885551234',
            });
        });
    });

    describe('saved-payment-method auto-apply', () => {
        // Regression: getBasket() short-circuits when basketResource.current is already
        // populated. After addPaymentInstrumentToBasket + updateBillingAddressForBasket
        // mutate the basket on SCAPI, the local resource must be refreshed via
        // updateBasketResource. Without this, the downstream billingAddress check sees
        // the stale basket and returns a spurious 'Billing address is required' 400.
        const shippingAddress = {
            firstName: 'Saved',
            lastName: 'Card',
            address1: '500 Wallet Ln',
            city: 'Austin',
            postalCode: '78701',
            countryCode: 'US',
            stateCode: 'TX',
        };
        const billingAddress = { ...shippingAddress, address1: '600 Billing Ln' };
        const pickupAddress = { ...shippingAddress, address1: '100 Pickup Counter' };
        const homeShipment = { shipmentId: 's1', shippingAddress, shippingMethod: { id: 'ground', name: 'Ground' } };
        const historicalPickup = { shipmentId: 'me', c_fromStoreId: 'old-store', shippingAddress: pickupAddress };
        test.each<{
            name: string;
            shipments: ShopperBasketsV2.schemas['Shipment'][];
            productItems?: ShopperBasketsV2.schemas['ProductItem'][];
            billing?: ShopperBasketsV2.schemas['OrderAddress'];
            preferredBilling?: ShopperBasketsV2.schemas['OrderAddress'];
            expected: ShopperBasketsV2.schemas['OrderAddress'];
        }>([
            { name: 'single delivery', shipments: [homeShipment], expected: shippingAddress },
            {
                name: 'delivery after moving out of historical pickup',
                shipments: [historicalPickup, homeShipment],
                expected: shippingAddress,
            },
            {
                name: 'complete explicit billing is preserved',
                shipments: [historicalPickup, homeShipment],
                billing: billingAddress,
                expected: billingAddress,
            },
            {
                name: 'phone-only billing falls back to occupied delivery',
                shipments: [historicalPickup, homeShipment],
                billing: { phone: '5125550100' },
                expected: shippingAddress,
            },
            {
                name: 'pickup-only uses the occupied pickup group',
                shipments: [historicalPickup, { ...homeShipment, c_fromStoreId: 'new-store' }],
                expected: shippingAddress,
            },
            {
                name: 'distinct delivery recipients use preferred billing',
                shipments: [homeShipment, { ...homeShipment, shipmentId: 's2', shippingAddress: pickupAddress }],
                productItems: [
                    { itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' },
                    { itemId: 'i2', productId: 'p2', quantity: 1, shipmentId: 's2' },
                ],
                preferredBilling: billingAddress,
                expected: billingAddress,
            },
        ])('refreshes the local basket with the correct saved-card billing: $name', async (scenario) => {
            const basketBeforeMutation = {
                basketId: 'b-saved',
                customerInfo: { email: 'saved@example.com' },
                productItems: scenario.productItems ?? [
                    { itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' },
                ],
                shipments: scenario.shipments,
                paymentInstruments: undefined,
                billingAddress: scenario.billing,
                orderTotal: 0,
            };
            const basketAfterBilling = {
                ...basketBeforeMutation,
                billingAddress: scenario.expected,
                orderTotal: 50.0,
                paymentInstruments: [{ paymentInstrumentId: 'pi-saved', paymentMethodId: 'CREDIT_CARD', amount: 50 }],
            };

            // Simulate updateBasketResource side-effect: getBasket reflects updates after the
            // first call (the route reads via getBasket again after mutating the resource).
            const basketRef = { current: basketBeforeMutation as any };
            vi.mocked(getBasket).mockImplementation(() => Promise.resolve(basketRef as any));
            vi.mocked(updateBasketResource).mockImplementation((_context, merged) => {
                basketRef.current = merged;
            });
            vi.mocked(getAuth).mockReturnValue({ userType: 'registered', customerId: 'saved-cust' } as any);
            vi.mocked(getCustomerProfileForCheckout).mockResolvedValue({
                customer: { customerId: 'saved-cust' },
                preferredBillingAddress: scenario.preferredBilling ?? shippingAddress,
                paymentInstruments: [{ id: 'wallet-pi-1', preferred: true }],
            } as any);
            vi.mocked(getPaymentMethodsFromCustomer).mockReturnValue([{ id: 'wallet-pi-1', preferred: true } as any]);
            vi.mocked(addPaymentInstrumentToBasket).mockResolvedValue({
                ...basketBeforeMutation,
                paymentInstruments: basketAfterBilling.paymentInstruments,
            } as any);
            vi.mocked(updateBillingAddressForBasket).mockResolvedValue(basketAfterBilling as any);
            vi.mocked(getBasketCurrency).mockReturnValue('USD');
            vi.mocked(calculateBasket).mockResolvedValue(basketAfterBilling as any);
            vi.mocked(createApiClients).mockReturnValue({
                shopperOrders: {
                    createOrder: vi
                        .fn()
                        .mockResolvedValue({ data: { orderNo: 'O-saved', shipments: [{ shippingAddress }] } }),
                },
            } as any);

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            // Should reach createOrder, not 400 with 'Billing address is required'.
            expect(response.status).toBe(302);
            expect(vi.mocked(addPaymentInstrumentToBasket)).toHaveBeenCalledOnce();
            expect(vi.mocked(updateBillingAddressForBasket)).toHaveBeenCalledExactlyOnceWith(
                mockContext,
                'b-saved',
                scenario.expected
            );
            expect(vi.mocked(updateBasketResource)).toHaveBeenCalled();
            // The merged basket passed to updateBasketResource should carry the SCAPI mutations.
            const mergedBasket = vi.mocked(updateBasketResource).mock.calls[0][1] as {
                billingAddress: unknown;
                paymentInstruments: unknown;
            };
            expect(mergedBasket.billingAddress).toEqual(scenario.expected);
            expect(mergedBasket.paymentInstruments).toEqual(basketAfterBilling.paymentInstruments);
        });
    });

    describe('inventory rejection backstop', () => {
        const readyBasket = {
            basketId: 'b1',
            customerInfo: { email: 'test@example.com' },
            productItems: [{ itemId: 'i1', productId: 'p1', quantity: 3, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground', name: 'Ground' },
                },
            ],
            paymentInstruments: [{ paymentInstrumentId: 'pi1', amount: 99.99 }],
            billingAddress: { address1: '123 Main St', city: 'Austin', postalCode: '78701', countryCode: 'US' },
            orderTotal: 99.99,
        };

        const apiError = (body: { type?: string; title?: string; detail?: string }) =>
            new ApiError({
                status: 400,
                statusText: 'Bad Request',
                headers: new Headers(),
                body: { type: '', title: '', detail: '', ...body },
                rawBody: JSON.stringify(body),
                url: 'https://example.com/orders',
                method: 'POST',
            });

        const primeReadyBasket = () => {
            vi.mocked(getBasket).mockResolvedValue({ current: readyBasket } as any);
            vi.mocked(getAuth).mockReturnValue({ customerId: 'cust-1' } as any);
            vi.mocked(getBasketCurrency).mockReturnValue('USD');
            vi.mocked(calculateBasket).mockResolvedValue({ ...readyBasket } as any);
        };

        test('maps an inventory fault from createOrder to OUT_OF_STOCK (422)', async () => {
            primeReadyBasket();
            vi.mocked(createApiClients).mockReturnValue({
                shopperOrders: {
                    createOrder: vi.fn().mockRejectedValue(
                        apiError({
                            type: 'https://api.commercecloud.salesforce.com/documentation/error/v1/errors/product-item-not-available',
                            title: 'Product Item Not Available',
                            detail: 'The requested quantity is not available in inventory.',
                        })
                    ),
                },
            } as any);

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(422);
            const body = await parsePlaceOrderResponse(response);
            expect(body.success).toBe(false);
            expect(body.step).toBe('placeOrder');
            expect(body.error).toEqual(expect.objectContaining({ code: 'OUT_OF_STOCK' }));
        });

        test('leaves a non-inventory fault from createOrder as a generic 500', async () => {
            primeReadyBasket();
            vi.mocked(createApiClients).mockReturnValue({
                shopperOrders: {
                    createOrder: vi.fn().mockRejectedValue(
                        apiError({
                            type: 'https://api.commercecloud.salesforce.com/documentation/error/v1/errors/payment-declined',
                            title: 'Payment Declined',
                            detail: 'The payment could not be authorized.',
                        })
                    ),
                },
            } as any);

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(500);
            const body = await parsePlaceOrderResponse(response);
            expect(body.success).toBe(false);
            expect(body.step).toBe('placeOrder');
            expect(body.error).not.toEqual(expect.objectContaining({ code: 'OUT_OF_STOCK' }));
        });

        test('does not misclassify a non-inventory fault whose free-text detail says "not available"', async () => {
            // The detail is a human sentence, not the machine-readable type slug. Matching only the type slug keeps
            // this shipping fault out of the OUT_OF_STOCK path so it stays visible in 500 monitoring.
            primeReadyBasket();
            vi.mocked(createApiClients).mockReturnValue({
                shopperOrders: {
                    createOrder: vi.fn().mockRejectedValue(
                        apiError({
                            type: 'https://api.commercecloud.salesforce.com/documentation/error/v1/errors/shipping-method-invalid',
                            title: 'Shipping Method Invalid',
                            detail: 'The selected shipping method is not available for this address.',
                        })
                    ),
                },
            } as any);

            const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
            const response = await action({
                request,
                context: mockContext,
                params: {},
                pattern: resourceRoutes.placeOrder,
            } as ActionFunctionArgs);

            expect(response.status).toBe(500);
            const body = await parsePlaceOrderResponse(response);
            expect(body.error).not.toEqual(expect.objectContaining({ code: 'OUT_OF_STOCK' }));
        });
    });

    test('places a CCT guest order without a shopper token or customer ID', async () => {
        const basket = {
            basketId: 'guest-basket',
            customerInfo: { email: 'guest@example.com' },
            productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1, shipmentId: 's1' }],
            shipments: [
                {
                    shipmentId: 's1',
                    shippingAddress: {
                        address1: '123 Main St',
                        city: 'Austin',
                        postalCode: '78701',
                        countryCode: 'US',
                    },
                    shippingMethod: { id: 'ground' },
                },
            ],
            paymentInstruments: [{ paymentInstrumentId: 'pi1', amount: 99.99 }],
            billingAddress: { address1: '123 Main St', city: 'Austin', postalCode: '78701', countryCode: 'US' },
            orderTotal: 99.99,
        };
        vi.mocked(getBasket).mockResolvedValue({ current: basket } as any);
        vi.mocked(getAuth).mockReturnValue({
            authMode: 'client-context-token',
            userType: 'guest',
            usid: 'verified-usid',
        } as any);
        vi.mocked(getBasketCurrency).mockReturnValue('USD');
        vi.mocked(calculateBasket).mockResolvedValue(basket as any);
        const createOrder = vi.fn().mockResolvedValue({ data: { orderNo: 'guest-order' } });
        vi.mocked(createApiClients).mockReturnValue({ shopperOrders: { createOrder } } as any);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.placeOrder}`, 'POST', {});
        const response = await action({
            request,
            context: mockContext,
            params: {},
            pattern: resourceRoutes.placeOrder,
        } as ActionFunctionArgs);

        expect(response.status).toBe(302);
        expect(createOrder).toHaveBeenCalledWith(expect.objectContaining({ body: { basketId: 'guest-basket' } }));
        expect(getCustomerProfileForCheckout).not.toHaveBeenCalled();
    });
});
