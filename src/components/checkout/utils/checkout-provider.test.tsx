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
import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShopperBasketsV2 } from '@/scapi';
import CheckoutProvider from './checkout-context';
import { CHECKOUT_STEPS, type CustomerProfile } from './checkout-context-types';
import { useCheckoutContext } from '@/hooks/use-checkout';

type Basket = ShopperBasketsV2.schemas['Basket'];

const shippingAddress = {
    firstName: 'John',
    lastName: 'Doe',
    address1: '123 Main St',
    city: 'Anytown',
    stateCode: 'CA',
    postalCode: '12345',
    countryCode: 'US',
};
const addressedBasketWithoutMethod: Basket = {
    basketId: 'basket-1',
    customerInfo: { email: 'shopper@example.com' },
    productItems: [{ productId: 'p1', quantity: 1, shipmentId: 'delivery' }],
    shipments: [{ shipmentId: 'delivery', shippingAddress }],
};
const addressedBasketWithMethod: Basket = {
    ...addressedBasketWithoutMethod,
    shipments: [{ shipmentId: 'delivery', shippingAddress, shippingMethod: { id: 'standard', name: 'Standard' } }],
};
const pickupBasket: Basket = {
    ...addressedBasketWithMethod,
    productItems: [{ productId: 'p1', quantity: 1, shipmentId: 'pickup' }],
    shipments: [{ shipmentId: 'pickup', c_fromStoreId: 'store-a', shippingAddress, shippingMethod: { id: '005' } }],
};
const unaddressedDeliveryBasket: Basket = {
    ...addressedBasketWithMethod,
    shipments: [
        ...(pickupBasket.shipments ?? []),
        { shipmentId: 'delivery', shippingMethod: { id: 'standard', name: 'Standard' } },
    ],
};

let mockBasket: Basket;
vi.mock('@/providers/basket', () => ({
    useBasket: () => mockBasket,
}));

// Capture the live context so tests can inspect the resolved step.
let ctx: ReturnType<typeof useCheckoutContext>;
function Capture() {
    ctx = useCheckoutContext();
    return null;
}

function renderProvider(customerProfile?: CustomerProfile) {
    const shippingDefaultSet = Promise.resolve(undefined);
    const provider = () => (
        <CheckoutProvider customerProfile={customerProfile} shippingDefaultSet={shippingDefaultSet}>
            <Capture />
        </CheckoutProvider>
    );
    const { rerender } = render(provider());

    return (basket: Basket) => {
        mockBasket = basket;
        rerender(provider());
    };
}

describe('CheckoutProvider', () => {
    beforeEach(() => {
        mockBasket = addressedBasketWithMethod;
    });

    it('holds a guest at Shipping Options on entry even when the basket computes to Payment', () => {
        renderProvider();
        expect(ctx.computedStep).toBe(CHECKOUT_STEPS.PAYMENT);
        expect(ctx.step).toBe(CHECKOUT_STEPS.SHIPPING_OPTIONS);
    });

    it('holds a guest at Shipping Options on entry when no method is applied', () => {
        mockBasket = addressedBasketWithoutMethod;
        renderProvider();
        expect(ctx.computedStep).toBe(CHECKOUT_STEPS.SHIPPING_OPTIONS);
        expect(ctx.step).toBe(CHECKOUT_STEPS.SHIPPING_OPTIONS);
    });

    it('keeps a guest at Shipping Options when a different basket response applies a method', () => {
        mockBasket = addressedBasketWithoutMethod;
        const replaceBasket = renderProvider();
        expect(ctx.step).toBe(CHECKOUT_STEPS.SHIPPING_OPTIONS);

        replaceBasket(addressedBasketWithMethod);

        expect(ctx.computedStep).toBe(CHECKOUT_STEPS.PAYMENT);
        expect(ctx.step).toBe(CHECKOUT_STEPS.SHIPPING_OPTIONS);
    });

    it('returns a pickup guest at Payment to Shipping Address and requires a shipping-method confirmation', () => {
        mockBasket = pickupBasket;
        const replaceBasket = renderProvider();
        act(() => ctx.pinToStep?.(CHECKOUT_STEPS.PAYMENT));
        expect(ctx.step).toBe(CHECKOUT_STEPS.PAYMENT);
        expect(ctx.editingStep).toBe(CHECKOUT_STEPS.PAYMENT);

        replaceBasket(unaddressedDeliveryBasket);

        expect(ctx.step).toBe(CHECKOUT_STEPS.SHIPPING_ADDRESS);
        expect(ctx.editingStep).toBe(CHECKOUT_STEPS.SHIPPING_ADDRESS);

        replaceBasket(addressedBasketWithMethod);
        act(() => ctx.exitEditMode());
        expect(ctx.step).toBe(CHECKOUT_STEPS.SHIPPING_OPTIONS);

        act(() => ctx.exitEditMode());
        expect(ctx.step).toBe(CHECKOUT_STEPS.PAYMENT);
    });

    it('reopens Shipping Address for a returning shopper who reached Payment without editing a step', () => {
        mockBasket = pickupBasket;
        const replaceBasket = renderProvider({
            customer: { customerId: 'returning-shopper', login: 'shopper@example.com' },
            addresses: [{ ...shippingAddress, addressId: 'saved-address' }],
            paymentInstruments: [],
        });
        expect(ctx.step).toBe(CHECKOUT_STEPS.PAYMENT);
        expect(ctx.editingStep).toBeNull();

        replaceBasket(unaddressedDeliveryBasket);

        expect(ctx.computedStep).toBe(CHECKOUT_STEPS.SHIPPING_ADDRESS);
        expect(ctx.step).toBe(CHECKOUT_STEPS.SHIPPING_ADDRESS);
        expect(ctx.editingStep).toBe(CHECKOUT_STEPS.SHIPPING_ADDRESS);
    });
});
