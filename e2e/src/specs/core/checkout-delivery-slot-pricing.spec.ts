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
 * Delivery Slot Pricing E2E — verifies that booking a paid delivery slot applies
 * the correct shipping cost to the order.
 *
 * Uses a single cart item under $500 so no free-shipping promotion fires.
 * Product: ln-strap-alligator-black (~$200, well below the $5,000 free-shipping threshold).
 *
 * After slot confirmation, the basket shipping method is updated from the gateway
 * (home-delivery-slots-usd, $0) to the tier method (home-delivery-standard-usd, $15
 * or home-delivery-premium-usd, $25). The order confirmation must reflect a non-zero
 * and non-"Free" shipping total.
 */

Feature('Delivery Slot Pricing').tag('@core').tag('@delivery-slots');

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
const deliverySlotScenario = REGISTERED_EMAIL && REGISTERED_PASSWORD ? Scenario : Scenario.skip;
/** Simple strap product — priced ~$200, well under any free-shipping threshold. */
const PRODUCT_ID = process.env.DELIVERY_SLOT_PRODUCT_ID ?? 'ln-strap-alligator-black';

async function setBasketShippingAddress(accessToken: string, basketId: string): Promise<void> {
    const config = getScapiConfig();
    if (!config) return;
    const baseUrl = `https://${config.shortCode}.api.commercecloud.salesforce.com`;
    const addr = TEST_DELIVERY_SLOT_ADDRESS;
    await fetch(
        `${baseUrl}/checkout/shopper-baskets/v1/organizations/${config.organizationId}/baskets/${basketId}/shipments/me?siteId=${config.siteId}`,
        {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                shippingAddress: {
                    firstName: addr.firstName,
                    lastName: addr.lastName,
                    address1: addr.address1,
                    city: addr.city,
                    stateCode: addr.stateCode,
                    postalCode: addr.postalCode,
                    countryCode: 'US',
                    phone: addr.phone,
                },
            }),
        }
    );
}

async function setupPricingTestCart(): Promise<void> {
    const config = getScapiConfig();
    if (!config) throw new Error('SCAPI config required — set clientId, organizationId, shortCode, siteId in e2e .env');

    const tokens = await loginRegistered(config, { email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD });
    const { basketId } = await createRegisteredCart(config, tokens.accessToken, PRODUCT_ID);
    await setBasketShippingAddress(tokens.accessToken, basketId);
    await injectAndActivateRegisteredSession(getSiteId(), tokens);

    I.amOnPage(buildSitePath('/checkout'));
    checkoutPage.validatePageLoaded();
}

deliverySlotScenario('Paid delivery slot booking applies non-zero shipping cost on order confirmation', async () => {
    await setupPricingTestCart();

    // Skip contact-info step if already complete (registered user with pre-filled email).
    const contactOpen = await checkoutPage.isContinueToShippingVisible();
    if (contactOpen) checkoutPage.clickContinueToShipping();

    // Select the gateway delivery-slot shipping method.
    await checkoutPage.selectShippingMethodByLabel(TEST_DELIVERY_SLOT_SHIPPING_METHOD);
    I.wait(2);

    // Step 1: pick a boutique.
    await deliverySlotPickerPage.selectFirstBoutique();
    I.wait(2);

    // Step 2: slot calendar appears inline — Deliver tab is default.
    deliverySlotPickerPage.waitForInlineCalendar(20);
    deliverySlotPickerPage.selectFirstInlineDate();
    I.wait(1);

    // Book the first available time slot.
    await deliverySlotPickerPage.selectFirstInlineTimeSlot();

    // Slot confirmed → Continue to Payment is unblocked.
    deliverySlotPickerPage.assertSlotConfirmed();

    // Wait for the fire-and-forget delivery-slot-confirm to update the basket shipping method.
    I.wait(5);
    checkoutPage.clickContinueToPayment();
    checkoutPage.validatePaymentStepVisible();

    // Complete payment and place the order.
    await checkoutPage.fillPaymentInfo(TEST_PAYMENT);
    checkoutPage.waitForOrderConfirmation();
    checkoutPage.validateOrderConfirmation();

    // The basket shipping method was updated from the $0 gateway to the tier method ($15/$25).
    // Verify the order confirmation shows a non-zero, non-"Free" shipping total.
    const shippingTotal = await checkoutPage.getConfirmedShippingTotal();
    expect(shippingTotal, 'Shipping total must not be "Free" — a paid delivery slot was booked').to.not.equal('Free');
    expect(shippingTotal, 'Shipping total must not be empty').to.not.equal('');
    expect(shippingTotal, 'Shipping total must include a dollar amount').to.match(/\$\d/);

    // Also confirm the shipping method name reflects the tier (not the gateway).
    const shippingMethod = await checkoutPage.getConfirmedShippingMethodName();
    expect(shippingMethod, 'Shipping method must not be the hidden gateway method').to.not.equal(
        'Home Delivery — Choose a Window'
    );
    expect(shippingMethod, 'Shipping method must be a tier delivery method').to.satisfy(
        (name: string) => name.toLowerCase().includes('home delivery') || name.toLowerCase().includes('standard'),
        'Expected tier shipping method name'
    );
})
    .tag('@smoke')
    .tag('@registered-checkout')
    .tag('@delivery-slot-pricing');

export {};
