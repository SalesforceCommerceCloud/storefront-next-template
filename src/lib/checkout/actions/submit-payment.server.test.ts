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
import type { RouterContextProvider } from 'react-router';

import { action } from './submit-payment.server';
import type { ShopperBasketsV2 } from '@/scapi';
import { getBasket } from '@/middlewares/basket.server';
import {
    addPaymentInstrumentToBasket,
    getPaymentMethodsForBasket,
    removePaymentInstrumentFromBasket,
    updateBillingAddressForBasket,
} from '@/lib/api/basket.server';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { getAuth } from '@/middlewares/auth.server';
import { getCustomerProfileForCheckout } from '@/lib/api/customer.server';

vi.mock('@/middlewares/basket.server');
vi.mock('@/lib/api/basket.server');
vi.mock('@salesforce/storefront-next-runtime/i18n');
vi.mock('@/middlewares/auth.server');
vi.mock('@/lib/api/customer.server');
vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));

const mockGetBasket = vi.mocked(getBasket);
const mockRemovePaymentInstrumentFromBasket = vi.mocked(removePaymentInstrumentFromBasket);
const mockAddPaymentInstrumentToBasket = vi.mocked(addPaymentInstrumentToBasket);
const mockGetPaymentMethodsForBasket = vi.mocked(getPaymentMethodsForBasket);
const mockUpdateBillingAddressForBasket = vi.mocked(updateBillingAddressForBasket);
const mockGetTranslation = vi.mocked(getTranslation);
const mockGetAuth = vi.mocked(getAuth);
const mockGetCustomerProfileForCheckout = vi.mocked(getCustomerProfileForCheckout);

const BASKET_ID = 'basket-123';
const EXISTING_PAYMENT_ID = 'pay-456';

function createSavedPaymentFormData(): FormData {
    const formData = new FormData();
    formData.append('useSavedPaymentMethod', 'true');
    formData.append('selectedSavedPaymentMethod', 'card_1');
    formData.append('useDifferentBilling', 'false');
    formData.append('cardNumber', '');
    formData.append('cardholderName', '');
    formData.append('expiryDate', '');
    formData.append('cvv', '');
    return formData;
}

function createBasketWithPayment(overrides?: {
    paymentInstruments?: ShopperBasketsV2.schemas['OrderPaymentInstrument'][];
}) {
    return {
        basketId: BASKET_ID,
        customerInfo: { customerId: 'cust-1', email: 'shopper@example.test' },
        orderTotal: 99.99,
        productTotal: 89.99,
        shippingTotal: 5.99,
        taxTotal: 4.01,
        productItems: [
            { itemId: 'line-1', productId: 'sku-1', quantity: 1, shipmentId: 'me', inventoryId: 'inventory' },
        ],
        shipments: [
            {
                shipmentId: 'me',
                shippingAddress: {
                    address1: '123 Main St',
                    city: 'Boston',
                    stateCode: 'MA',
                    postalCode: '02101',
                    countryCode: 'US',
                },
            },
        ],
        paymentInstruments: [
            {
                paymentInstrumentId: EXISTING_PAYMENT_ID,
                paymentMethodId: 'CREDIT_CARD',
                amount: 99.99,
                paymentCard: {
                    cardType: 'Visa',
                    maskedNumber: '************1111',
                    expirationMonth: 12,
                    expirationYear: 2030,
                },
            },
        ],
        ...overrides,
    };
}

function createBasketWithoutPayment() {
    return createBasketWithPayment({ paymentInstruments: [] });
}

describe('action.submit-payment.server', () => {
    let mockContext: RouterContextProvider;

    beforeEach(() => {
        vi.clearAllMocks();
        mockContext = {} as RouterContextProvider;
        mockGetTranslation.mockReturnValue({
            t: ((key: string) => key) as ReturnType<typeof getTranslation>['t'],
        } as ReturnType<typeof getTranslation>);

        mockGetAuth.mockReturnValue({ customerId: 'cust-1' } as ReturnType<typeof getAuth>);

        mockGetCustomerProfileForCheckout.mockResolvedValue({
            paymentInstruments: [
                {
                    paymentInstrumentId: 'card_1',
                    paymentMethodId: 'CREDIT_CARD',
                    paymentCard: {
                        cardType: 'Visa',
                        holder: 'Jane Doe',
                        maskedNumber: '************1111',
                        expirationMonth: 12,
                        expirationYear: 2028,
                    },
                },
            ],
        } as any);

        mockGetBasket.mockResolvedValue({
            current: createBasketWithPayment(),
            snapshot: { basketId: BASKET_ID },
        } as ReturnType<typeof getBasket> extends Promise<infer R> ? R : never);

        mockRemovePaymentInstrumentFromBasket.mockResolvedValue(
            createBasketWithoutPayment() as Awaited<ReturnType<typeof removePaymentInstrumentFromBasket>>
        );
        mockAddPaymentInstrumentToBasket.mockResolvedValue(
            createBasketWithPayment({
                paymentInstruments: [{ paymentInstrumentId: 'new-pay', paymentMethodId: 'CREDIT_CARD', amount: 99.99 }],
            }) as Awaited<ReturnType<typeof addPaymentInstrumentToBasket>>
        );
        mockGetPaymentMethodsForBasket.mockResolvedValue({
            applicablePaymentMethods: [
                {
                    id: 'CREDIT_CARD',
                    paymentProcessorId: 'BASIC_CREDIT',
                    cards: [
                        {
                            cardType: 'Master Card',
                            numberPrefixes: ['51-55', '2221-2720'],
                            numberLengths: ['16'],
                        },
                        {
                            cardType: 'Visa',
                            numberPrefixes: ['4'],
                            numberLengths: ['13', '16', '19'],
                        },
                    ],
                },
            ],
        } as Awaited<ReturnType<typeof getPaymentMethodsForBasket>>);
        mockUpdateBillingAddressForBasket.mockResolvedValue(
            createBasketWithPayment({
                paymentInstruments: [{ paymentInstrumentId: 'new-pay', paymentMethodId: 'CREDIT_CARD', amount: 99.99 }],
                billingAddress: {
                    address1: '123 Main St',
                    city: 'Boston',
                    stateCode: 'MA',
                    postalCode: '02101',
                    countryCode: 'US',
                },
            } as any) as Awaited<ReturnType<typeof updateBillingAddressForBasket>>
        );
    });
    it.each([
        false,
        true,
    ])('reports a missing basket before totals or payment preparation (snapshot=%s)', async (snapshot) => {
        mockGetBasket.mockResolvedValue({
            current: null,
            snapshot: snapshot ? { basketId: BASKET_ID } : null,
            hydrated: false,
        } as Awaited<ReturnType<typeof getBasket>>);
        const response = await action(createSavedPaymentFormData(), mockContext);
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
            success: false,
            error: { code: 'NOT_FOUND', message: 'errors:api.basketNotFound' },
            step: 'payment',
        });
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        expect(assertStoreCartCheckout).not.toHaveBeenCalled();
        expect(mockGetCustomerProfileForCheckout).not.toHaveBeenCalled();
        expect(mockGetPaymentMethodsForBasket).not.toHaveBeenCalled();
        expect(mockAddPaymentInstrumentToBasket).not.toHaveBeenCalled();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('uses an occupied delivery address for guest billing when recipients differ', async () => {
        const address = {
            firstName: 'Test',
            lastName: 'Shopper',
            address1: '1 First Street',
            city: 'London',
            postalCode: 'SW1A 1AA',
            countryCode: 'GB',
        };
        const basket = {
            ...createBasketWithoutPayment(),
            shipments: [
                {
                    shipmentId: 'historical-pickup',
                    c_fromStoreId: 'old-store',
                    shippingAddress: { ...address, address1: 'Old store' },
                },
                { shipmentId: 'delivery-a', shippingAddress: address },
                { shipmentId: 'delivery-b', shippingAddress: { ...address, address1: '2 Second Street' } },
            ],
            productItems: [
                { itemId: 'one', productId: 'p1', quantity: 1, shipmentId: 'delivery-a' },
                { itemId: 'two', productId: 'p2', quantity: 1, shipmentId: 'delivery-b' },
            ],
        };
        mockGetAuth.mockReturnValue({ customerId: 'guest', userType: 'guest' } as never);
        mockGetBasket.mockResolvedValue({ current: basket, snapshot: { basketId: BASKET_ID } } as never);
        const form = new FormData();
        for (const [key, value] of Object.entries({
            cardNumber: '4111111111111111',
            cardholderName: 'Test Shopper',
            expiryDate: '12/30',
            cvv: '123',
            useDifferentBilling: 'false',
        }))
            form.set(key, value);
        expect((await action(form, mockContext)).status).toBe(200);
        expect(mockUpdateBillingAddressForBasket).toHaveBeenCalledWith(
            mockContext,
            BASKET_ID,
            expect.objectContaining({ address1: '1 First Street', countryCode: 'GB' })
        );
    });

    it('refuses incomplete billing before removing or adding payment instruments', async () => {
        mockGetBasket.mockResolvedValue({
            current: { ...createBasketWithPayment(), shipments: [], billingAddress: undefined },
            snapshot: { basketId: BASKET_ID },
        } as never);
        expect((await action(createSavedPaymentFormData(), mockContext)).status).toBe(400);
        expect(mockRemovePaymentInstrumentFromBasket).not.toHaveBeenCalled();
        expect(mockAddPaymentInstrumentToBasket).not.toHaveBeenCalled();
        expect(mockUpdateBillingAddressForBasket).not.toHaveBeenCalled();
    });

    it('copies the live delivery address to billing rather than the old pickup address', async () => {
        const basket = {
            ...createBasketWithPayment(),
            shipments: [
                { shipmentId: 'me', c_fromStoreId: 'store-a', shippingAddress: { address1: 'Pickup store A' } },
                {
                    shipmentId: 'delivery-b',
                    shippingAddress: {
                        address1: 'Actual home',
                        city: 'London',
                        postalCode: 'SW1A 1AA',
                        countryCode: 'GB',
                    },
                },
            ],
            productItems: [{ itemId: 'regular', productId: 'p', quantity: 1, shipmentId: 'delivery-b' }],
        };
        mockGetBasket.mockResolvedValue({ current: basket, snapshot: { basketId: BASKET_ID } } as never);
        const result = await action(createSavedPaymentFormData(), mockContext);
        expect(result.status).toBe(200);
        expect(mockUpdateBillingAddressForBasket).toHaveBeenCalledWith(
            mockContext,
            BASKET_ID,
            expect.objectContaining({ address1: 'Actual home' })
        );
    });

    it('uses occupied pickup B for existing pickup billing behavior after the delivery round trip', async () => {
        const basket = {
            ...createBasketWithPayment(),
            shipments: [
                { shipmentId: 'me', c_fromStoreId: 'store-a', shippingAddress: { address1: 'Stale Store A' } },
                { shipmentId: 'old-delivery', shippingAddress: { address1: 'Old home' } },
                {
                    shipmentId: 'pickup-b',
                    c_fromStoreId: 'store-b',
                    shippingAddress: {
                        address1: 'Current Store B',
                        city: 'London',
                        postalCode: 'SW1A 1AA',
                        countryCode: 'GB',
                    },
                },
            ],
            productItems: [{ itemId: 'regular', productId: 'p', quantity: 1, shipmentId: 'pickup-b' }],
        };
        mockGetBasket.mockResolvedValue({ current: basket, snapshot: { basketId: BASKET_ID } } as never);
        const result = await action(createSavedPaymentFormData(), mockContext);
        expect(result.status).toBe(200);
        expect(mockUpdateBillingAddressForBasket).toHaveBeenCalledWith(
            mockContext,
            BASKET_ID,
            expect.objectContaining({ address1: 'Current Store B' })
        );
        expect(mockUpdateBillingAddressForBasket).not.toHaveBeenCalledWith(
            mockContext,
            BASKET_ID,
            expect.objectContaining({ address1: 'Stale Store A' })
        );
    });

    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    it('preserves the current payment instrument when cart review is required', async () => {
        vi.mocked(assertStoreCartCheckout).mockRejectedValueOnce(
            Response.json({ code: 'STORE_CART_REVIEW_REQUIRED' }, { status: 409 })
        );
        const response = await action(createSavedPaymentFormData(), mockContext);
        expect(response.status).toBe(409);
        expect(mockRemovePaymentInstrumentFromBasket).not.toHaveBeenCalled();
        expect(mockAddPaymentInstrumentToBasket).not.toHaveBeenCalled();
        expect(mockUpdateBillingAddressForBasket).not.toHaveBeenCalled();
    });
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    describe('remove then add payment', () => {
        it('calls removePaymentInstrumentFromBasket then addPaymentInstrumentToBasket when basket has existing payment', async () => {
            const formData = createSavedPaymentFormData();
            const response = await action(formData, mockContext);
            const data = await response.json();

            expect(response.status).toBe(200);
            expect(data.success).toBe(true);
            expect(mockRemovePaymentInstrumentFromBasket).toHaveBeenCalledTimes(1);
            expect(mockRemovePaymentInstrumentFromBasket).toHaveBeenCalledWith(
                mockContext,
                BASKET_ID,
                EXISTING_PAYMENT_ID
            );
            expect(mockAddPaymentInstrumentToBasket).toHaveBeenCalledTimes(1);
            expect(mockAddPaymentInstrumentToBasket).toHaveBeenCalledWith(
                mockContext,
                BASKET_ID,
                expect.objectContaining({ paymentMethodId: 'CREDIT_CARD', amount: 99.99 })
            );
        });

        it('does not call removePaymentInstrumentFromBasket when basket has no payment instruments', async () => {
            mockGetBasket.mockResolvedValue({
                current: createBasketWithoutPayment(),
                snapshot: { basketId: BASKET_ID },
            } as ReturnType<typeof getBasket> extends Promise<infer R> ? R : never);

            const formData = createSavedPaymentFormData();
            const response = await action(formData, mockContext);
            const data = await response.json();

            expect(response.status).toBe(200);
            expect(data.success).toBe(true);
            expect(mockRemovePaymentInstrumentFromBasket).not.toHaveBeenCalled();
            expect(mockAddPaymentInstrumentToBasket).toHaveBeenCalledTimes(1);
        });

        it('returns 400 with paymentProcessingFailed when removePaymentInstrumentFromBasket throws', async () => {
            mockRemovePaymentInstrumentFromBasket.mockRejectedValue(new Error('Remove failed'));

            const formData = createSavedPaymentFormData();
            const response = await action(formData, mockContext);
            const data = await response.json();

            expect(response.status).toBe(400);
            expect(data.success).toBe(false);
            expect(data.error).toEqual(
                expect.objectContaining({ code: expect.any(String), message: expect.any(String) })
            );
            expect(data.step).toBe('payment');
            expect(mockRemovePaymentInstrumentFromBasket).toHaveBeenCalledTimes(1);
            expect(mockAddPaymentInstrumentToBasket).not.toHaveBeenCalled();
        });

        it('returns 400 with paymentProcessingFailed when addPaymentInstrumentToBasket throws', async () => {
            mockAddPaymentInstrumentToBasket.mockRejectedValue(new Error('Add failed'));

            const formData = createSavedPaymentFormData();
            const response = await action(formData, mockContext);
            const data = await response.json();

            expect(response.status).toBe(400);
            expect(data.success).toBe(false);
            expect(data.error).toEqual(
                expect.objectContaining({ code: expect.any(String), message: expect.any(String) })
            );
            expect(data.step).toBe('payment');
            expect(mockRemovePaymentInstrumentFromBasket).toHaveBeenCalledTimes(1);
            expect(mockAddPaymentInstrumentToBasket).toHaveBeenCalledTimes(1);
        });

        it('passes MasterCard through unchanged (does not rewrite to Master Card)', async () => {
            mockGetCustomerProfileForCheckout.mockResolvedValue({
                paymentInstruments: [
                    {
                        paymentInstrumentId: 'card_1',
                        paymentMethodId: 'CREDIT_CARD',
                        paymentCard: {
                            cardType: 'MasterCard',
                            holder: 'Jane Doe',
                            maskedNumber: '************4444',
                            expirationMonth: 12,
                            expirationYear: 2028,
                        },
                    },
                ],
            } as any);

            const formData = createSavedPaymentFormData();
            const response = await action(formData, mockContext);
            const data = await response.json();

            expect(response.status).toBe(200);
            expect(data.success).toBe(true);
            expect(mockAddPaymentInstrumentToBasket).toHaveBeenCalledWith(
                mockContext,
                BASKET_ID,
                expect.objectContaining({
                    paymentMethodId: 'CREDIT_CARD',
                    paymentCard: expect.objectContaining({ cardType: 'MasterCard' }),
                })
            );
            const paymentInfo = mockAddPaymentInstrumentToBasket.mock.calls[0][2] as {
                paymentCard?: { cardType?: string };
            };
            expect(paymentInfo.paymentCard?.cardType).not.toBe('Master Card');
            expect(paymentInfo.paymentCard?.cardType).not.toBe('Mastercard');
        });

        it('resolves Master Card from the site payment-methods catalog (not a hard-coded MasterCard)', async () => {
            const formData = new FormData();
            formData.append('useSavedPaymentMethod', 'false');
            formData.append('useDifferentBilling', 'false');
            formData.append('cardNumber', '5555555555554444');
            formData.append('cardholderName', 'Jane Doe');
            formData.append('expiryDate', '12/28');
            formData.append('cvv', '123');

            const response = await action(formData, mockContext);
            const data = await response.json();

            expect(response.status).toBe(200);
            expect(data.success).toBe(true);
            expect(mockGetPaymentMethodsForBasket).toHaveBeenCalledWith(mockContext, BASKET_ID);
            expect(mockAddPaymentInstrumentToBasket).toHaveBeenCalledWith(
                mockContext,
                BASKET_ID,
                expect.objectContaining({
                    paymentMethodId: 'CREDIT_CARD',
                    paymentCard: expect.objectContaining({ cardType: 'Master Card' }),
                })
            );
        });

        it('uses catalog MasterCard id when that is what BM returns', async () => {
            mockGetBasket.mockResolvedValue({
                current: createBasketWithoutPayment(),
                snapshot: { basketId: BASKET_ID },
            } as Awaited<ReturnType<typeof getBasket>>);
            mockGetPaymentMethodsForBasket.mockResolvedValue({
                applicablePaymentMethods: [
                    {
                        id: 'CREDIT_CARD',
                        cards: [
                            {
                                cardType: 'MasterCard',
                                numberPrefixes: ['51-55'],
                                numberLengths: ['16'],
                            },
                        ],
                    },
                ],
            } as Awaited<ReturnType<typeof getPaymentMethodsForBasket>>);

            const formData = new FormData();
            formData.append('useSavedPaymentMethod', 'false');
            formData.append('useDifferentBilling', 'false');
            formData.append('cardNumber', '5555555555554444');
            formData.append('cardholderName', 'Jane Doe');
            formData.append('expiryDate', '12/28');
            formData.append('cvv', '123');

            const response = await action(formData, mockContext);
            expect(response.status).toBe(200);
            expect(mockAddPaymentInstrumentToBasket).toHaveBeenCalledWith(
                mockContext,
                BASKET_ID,
                expect.objectContaining({
                    paymentMethodId: 'CREDIT_CARD',
                    paymentCard: expect.objectContaining({ cardType: 'MasterCard' }),
                })
            );
        });

        it('uses a non-CREDIT_CARD method id when that method owns the matching cards[]', async () => {
            mockGetBasket.mockResolvedValue({
                current: createBasketWithoutPayment(),
                snapshot: { basketId: BASKET_ID },
            } as Awaited<ReturnType<typeof getBasket>>);
            mockGetPaymentMethodsForBasket.mockResolvedValue({
                applicablePaymentMethods: [
                    { id: 'PAYPAL' },
                    {
                        id: 'CYBERSOURCE_CREDIT',
                        paymentProcessorId: 'CYBERSOURCE',
                        cards: [
                            {
                                cardType: 'MasterCard',
                                numberPrefixes: ['51-55'],
                                numberLengths: ['16'],
                            },
                        ],
                    },
                ],
            } as Awaited<ReturnType<typeof getPaymentMethodsForBasket>>);

            const formData = new FormData();
            formData.append('useSavedPaymentMethod', 'false');
            formData.append('useDifferentBilling', 'false');
            formData.append('cardNumber', '5555555555554444');
            formData.append('cardholderName', 'Jane Doe');
            formData.append('expiryDate', '12/28');
            formData.append('cvv', '123');

            const response = await action(formData, mockContext);
            expect(response.status).toBe(200);
            expect(mockAddPaymentInstrumentToBasket).toHaveBeenCalledWith(
                mockContext,
                BASKET_ID,
                expect.objectContaining({
                    paymentMethodId: 'CYBERSOURCE_CREDIT',
                    paymentCard: expect.objectContaining({ cardType: 'MasterCard' }),
                })
            );
        });

        it('fails closed when catalog cannot resolve cardType (does not invent BM ids)', async () => {
            mockGetBasket.mockResolvedValue({
                current: createBasketWithoutPayment(),
                snapshot: { basketId: BASKET_ID },
            } as Awaited<ReturnType<typeof getBasket>>);
            mockGetPaymentMethodsForBasket.mockResolvedValue({
                applicablePaymentMethods: [
                    {
                        id: 'CREDIT_CARD',
                        cards: [{ cardType: 'Visa', numberPrefixes: ['4'], numberLengths: ['16'] }],
                    },
                ],
            } as Awaited<ReturnType<typeof getPaymentMethodsForBasket>>);

            const formData = new FormData();
            formData.append('useSavedPaymentMethod', 'false');
            formData.append('useDifferentBilling', 'false');
            formData.append('cardNumber', '5555555555554444');
            formData.append('cardholderName', 'Jane Doe');
            formData.append('expiryDate', '12/28');
            formData.append('cvv', '123');

            const response = await action(formData, mockContext);
            const data = await response.json();

            expect(response.status).toBe(400);
            expect(data.success).toBe(false);
            expect(data.error).toEqual(
                expect.objectContaining({
                    message: 'Unable to determine card type for this payment method',
                })
            );
            expect(mockAddPaymentInstrumentToBasket).not.toHaveBeenCalled();
        });

        it('fails closed when payment-methods catalog cannot be loaded', async () => {
            mockGetBasket.mockResolvedValue({
                current: createBasketWithoutPayment(),
                snapshot: { basketId: BASKET_ID },
            } as Awaited<ReturnType<typeof getBasket>>);
            mockGetPaymentMethodsForBasket.mockRejectedValue(new Error('catalog unavailable'));

            const formData = new FormData();
            formData.append('useSavedPaymentMethod', 'false');
            formData.append('useDifferentBilling', 'false');
            formData.append('cardNumber', '5555555555554444');
            formData.append('cardholderName', 'Jane Doe');
            formData.append('expiryDate', '12/28');
            formData.append('cvv', '123');

            const response = await action(formData, mockContext);
            const data = await response.json();

            expect(response.status).toBe(400);
            expect(data.success).toBe(false);
            expect(mockAddPaymentInstrumentToBasket).not.toHaveBeenCalled();
        });
    });
});
