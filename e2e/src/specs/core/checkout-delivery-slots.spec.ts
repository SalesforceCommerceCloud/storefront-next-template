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
 * Delivery Slots E2E — checkout shipping-method step
 *
 * Prerequisites (zymc-008 / scheduler-core soak environment):
 *  - `deliverySlots.enabled = true` in storefront config
 *  - Shipping method `home-delivery-standard-usd` has `c_supportsDeliverySlots = true`
 *  - ServiceTerritory "London Boutique" has `SN_CoveragePostalCodes__c` including `90210`
 *  - `ln-strap-alligator-black` is published and assigned to the site catalog
 *
 * These tests use `apiLoginFlow` for the registered-user path so login itself is not
 * under test here. The registered session is required because the slot reservation
 * endpoint returns 401 for guest sessions (tied to `b2cCustomerId__c` on Core SA).
 *
 * Configure via `.env`:
 *   DELIVERY_SLOT_SHOPPER_EMAIL   — registered shopper email (required in CI, no default)
 *   DELIVERY_SLOT_SHOPPER_PASSWORD — shopper password (required in CI, no default)
 *   DELIVERY_SLOT_PRODUCT_ID       — simple product to add to cart (default ln-strap-alligator-black)
 */

Feature('Delivery Slots Checkout').tag('@core').tag('@delivery-slots');

const { I, checkoutPage, deliverySlotPickerPage } = inject();
import { expect } from 'chai';
import {
    TEST_DELIVERY_SLOT_ADDRESS,
    TEST_DELIVERY_SLOT_SHIPPING_METHOD,
    TEST_PAYMENT,
} from '../../test-data/checkout.data';
import { buildSitePath } from '../../utils/url-utils';
import { getScapiConfig, loginRegistered, createRegisteredCart } from '../../utils/scapi-helper';
import { injectAndActivateRegisteredSession } from '../../utils/cookie-utils';
import { getSiteId } from '../../utils/site-id';

const REGISTERED_EMAIL = process.env.DELIVERY_SLOT_SHOPPER_EMAIL ?? '';
const REGISTERED_PASSWORD = process.env.DELIVERY_SLOT_SHOPPER_PASSWORD ?? '';
const DELIVERY_SLOT_PRODUCT_ID = process.env.DELIVERY_SLOT_PRODUCT_ID ?? 'ln-strap-alligator-black';
const deliverySlotScenario = REGISTERED_EMAIL && REGISTERED_PASSWORD ? Scenario : Scenario.skip;

/**
 * Log in as a registered shopper, pre-populate cart with the delivery-slot-eligible
 * product via SCAPI, inject session cookies, then navigate to checkout.
 *
 * Uses `loginRegistered` + `createRegisteredCart` so the browser session always
 * starts clean and the basket is freshly populated, even when the product PDP
 * returns a non-200 on the target environment.
 */
/** Set a US shipping address on the registered shopper's basket via SCAPI. */
async function setBasketShippingAddress(
    accessToken: string,
    basketId: string,
    address: typeof TEST_DELIVERY_SLOT_ADDRESS
): Promise<void> {
    const config = getScapiConfig();
    if (!config) return;
    const baseUrl = `https://${config.shortCode}.api.commercecloud.salesforce.com`;
    await fetch(
        `${baseUrl}/checkout/shopper-baskets/v1/organizations/${config.organizationId}/baskets/${basketId}/shipments/me?siteId=${config.siteId}`,
        {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                shippingAddress: {
                    firstName: address.firstName,
                    lastName: address.lastName,
                    address1: address.address1,
                    city: address.city,
                    stateCode: address.stateCode,
                    postalCode: address.postalCode,
                    countryCode: 'US',
                    phone: address.phone,
                },
            }),
        }
    );
}

async function setupDeliverySlotCart(addressOverride?: typeof TEST_DELIVERY_SLOT_ADDRESS): Promise<void> {
    const config = getScapiConfig();
    if (!config) {
        throw new Error(
            'Delivery slot cart setup requires SCAPI config. ' +
                'Set clientId, organizationId, shortCode, siteId in the e2e .env.'
        );
    }

    const tokens = await loginRegistered(config, { email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD });
    const { basketId } = await createRegisteredCart(config, tokens.accessToken, DELIVERY_SLOT_PRODUCT_ID);

    // Pre-set the basket shipping address via SCAPI so DeliverySlotMethodExpansion can
    // read postalCode from useBasket() without depending on UI form-fill timing.
    const addr = addressOverride ?? TEST_DELIVERY_SLOT_ADDRESS;
    await setBasketShippingAddress(tokens.accessToken, basketId, addr);

    await injectAndActivateRegisteredSession(getSiteId(), tokens);

    I.amOnPage(buildSitePath('/checkout'));
    checkoutPage.validatePageLoaded();
}

deliverySlotScenario(
    'Registered shopper selects a delivery slot during checkout and can Continue to Payment',
    async () => {
        await setupDeliverySlotCart();

        // Address (10022/NY) is pre-set in basket via SCAPI in setupDeliverySlotCart.
        const contactOpen = await checkoutPage.isContinueToShippingVisible();
        if (contactOpen) checkoutPage.clickContinueToShipping();

        // Click gateway radio → StoreSlotPanel boutique picker appears inline.
        await checkoutPage.selectShippingMethodByLabel(TEST_DELIVERY_SLOT_SHIPPING_METHOD);
        I.wait(2);

        // Select a boutique — StoreLocatorSheet opens (Radix portal), boutique cards globally accessible.
        await deliverySlotPickerPage.selectFirstBoutique();
        I.wait(2);

        // After boutique selected, inline panel advances to step 2 (calendar).
        // Deliver tab is active by default.
        deliverySlotPickerPage.waitForInlineCalendar(20);

        // Pick first date and first time slot.
        deliverySlotPickerPage.selectFirstInlineDate();
        I.wait(1);
        await deliverySlotPickerPage.selectFirstInlineTimeSlot();

        // Slot confirmed → Continue to Payment is unblocked.
        deliverySlotPickerPage.assertSlotConfirmed();
        // Brief pause: delivery-slot-confirm fires async (fire-and-forget) and updates the basket
        // shipping method from the gateway to the tier method. Allow it to complete before advancing.
        I.wait(5);
        checkoutPage.clickContinueToPayment();
        checkoutPage.validatePaymentStepVisible();

        // Complete payment and place order.
        await checkoutPage.fillPaymentInfo(TEST_PAYMENT);
        checkoutPage.waitForOrderConfirmation();
        checkoutPage.validateOrderConfirmation();

        // Confirm the delivery slot shipping method was applied.
        const deliveryMethod = await checkoutPage.getConfirmedShippingMethodName();
        expect(deliveryMethod, 'Order confirmation should show the delivery slot shipping method').to.equal(
            'Standard Home Delivery'
        );
    }
)
    .tag('@smoke')
    .tag('@registered-checkout');

deliverySlotScenario('Shopper selects Collect mode in checkout and books a collect slot', async () => {
    // With the StoreSlotPanel inline flow, the shopper picks a boutique first,
    // then chooses Deliver or Collect mode from the calendar tabs.
    await setupDeliverySlotCart();

    const contactOpen = await checkoutPage.isContinueToShippingVisible();
    if (contactOpen) checkoutPage.clickContinueToShipping();

    // Click gateway radio → boutique picker.
    await checkoutPage.selectShippingMethodByLabel(TEST_DELIVERY_SLOT_SHIPPING_METHOD);
    I.wait(2);

    // Select boutique → calendar appears.
    await deliverySlotPickerPage.selectFirstBoutique();
    I.wait(2);
    deliverySlotPickerPage.waitForInlineCalendar(20);

    // Switch to Collect mode.
    await deliverySlotPickerPage.clickCollectTab();
    I.wait(2);
    deliverySlotPickerPage.waitForInlineCalendar(20);

    // Pick first collect date and slot.
    deliverySlotPickerPage.selectFirstInlineDate();
    I.wait(1);
    await deliverySlotPickerPage.selectFirstInlineTimeSlot();

    // Collect slot confirmed → Continue to Payment is unblocked.
    deliverySlotPickerPage.assertSlotConfirmed();
    // Brief pause: delivery-slot-confirm fires async and updates basket shipping method.
    I.wait(5);
    checkoutPage.clickContinueToPayment();
    checkoutPage.validatePaymentStepVisible();

    // Complete payment and place order.
    await checkoutPage.fillPaymentInfo(TEST_PAYMENT);
    checkoutPage.waitForOrderConfirmation();
    checkoutPage.validateOrderConfirmation();

    // Confirm the collect shipping method was applied.
    const collectMethod = await checkoutPage.getConfirmedShippingMethodName();
    expect(collectMethod, 'Order confirmation should show the collect-in-store shipping method').to.equal(
        'Collect in Store'
    );
}).tag('@registered-checkout');

deliverySlotScenario(
    'Shopper can switch between Deliver and Collect modes and time slot prices are shown',
    async () => {
        await setupDeliverySlotCart();

        const contactOpen = await checkoutPage.isContinueToShippingVisible();
        if (contactOpen) checkoutPage.clickContinueToShipping();

        // Click gateway radio → boutique picker.
        await checkoutPage.selectShippingMethodByLabel(TEST_DELIVERY_SLOT_SHIPPING_METHOD);
        I.wait(2);

        // Select boutique — panel advances to calendar.
        await deliverySlotPickerPage.selectFirstBoutique();
        I.wait(2);
        deliverySlotPickerPage.waitForInlineCalendar(20);

        // Default is Deliver mode — select a date and check slot prices.
        deliverySlotPickerPage.selectFirstInlineDate();
        I.wait(1);
        // Deliver slots should show a non-empty price suffix (e.g. "$15.00" or "Free" if method is $0).
        I.waitForElement(deliverySlotPickerPage.locators.inlineTimeSlotButton, 10);
        I.seeElement(deliverySlotPickerPage.locators.deliverModeTab);

        // Switch to Collect mode — slots reload.
        deliverySlotPickerPage.clickCollectTab();
        I.wait(2);
        deliverySlotPickerPage.waitForInlineCalendar(20);
        deliverySlotPickerPage.selectFirstInlineDate();
        I.wait(1);
        // Collect slots should show "Free" (collect-in-store-usd = $0).
        I.waitForElement(deliverySlotPickerPage.locators.inlineTimeSlotButton, 10);
        await deliverySlotPickerPage.assertFirstSlotPrice('Free');

        // Switch back to Deliver and book a slot.
        deliverySlotPickerPage.clickDeliverTab();
        I.wait(2);
        deliverySlotPickerPage.waitForInlineCalendar(20);
        deliverySlotPickerPage.selectFirstInlineDate();
        I.wait(1);
        await deliverySlotPickerPage.selectFirstInlineTimeSlot();

        deliverySlotPickerPage.assertSlotConfirmed();
        I.wait(5);
        checkoutPage.clickContinueToPayment();
        checkoutPage.validatePaymentStepVisible();
    }
).tag('@registered-checkout');

export {};
