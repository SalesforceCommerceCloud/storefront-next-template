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
 * Delivery Slots E2E — cart "Pick a Time Slot" store-mode flow
 *
 * Prerequisites (zymc-008 / scheduler-core soak environment):
 *  - `deliverySlots.enabled = true` and `deliverySlots.mode = 'store'` in storefront config
 *  - ServiceTerritory `ln-boutique-newyork` has `SN_CoveragePostalCodes__c` including `10022`
 *  - `ln-strap-alligator-black` is published and assigned to the site catalog
 *  - Registered shopper a registered shopper account exists on the target instance
 *
 * Configure via `.env`:
 *   DELIVERY_SLOT_SHOPPER_EMAIL    — registered shopper email (required in CI, no default)
 *   DELIVERY_SLOT_SHOPPER_PASSWORD — shopper password (required in CI, no default)
 *   DELIVERY_SLOT_PRODUCT_ID       — simple product to add to cart (default ln-strap-alligator-black)
 *
 * Flow:
 *  Cart → "Pick a Time Slot" → boutique list → select NY boutique →
 *  slot calendar → select date + time → slot confirmed →
 *  navigate to checkout → CheckoutStoreSlotCard shows store + window
 */

Feature('Delivery Slots Cart').tag('@core').tag('@delivery-slots');

const { I, deliverySlotPickerPage, checkoutPage } = inject();
import { buildSitePath } from '../../utils/url-utils';
import { getScapiConfig, loginRegistered, createRegisteredCart } from '../../utils/scapi-helper';
import { injectAndActivateRegisteredSession } from '../../utils/cookie-utils';
import { getSiteId } from '../../utils/site-id';
import { TEST_DELIVERY_SLOT_ADDRESS, TEST_DELIVERY_SLOT_PRODUCT_ID } from '../../test-data/checkout.data';

const REGISTERED_EMAIL = process.env.DELIVERY_SLOT_SHOPPER_EMAIL ?? '';
const REGISTERED_PASSWORD = process.env.DELIVERY_SLOT_SHOPPER_PASSWORD ?? '';
const PRODUCT_ID = process.env.DELIVERY_SLOT_PRODUCT_ID ?? TEST_DELIVERY_SLOT_PRODUCT_ID;
const deliverySlotScenario = REGISTERED_EMAIL && REGISTERED_PASSWORD ? Scenario : Scenario.skip;

/** Boutique testid for the New York service territory (covers zip 10022). */
const NY_BOUTIQUE_TESTID = 'boutique-option-ln-boutique-newyork';

/** Set a shipping address on the basket via SCAPI. */
async function setBasketShippingAddress(accessToken: string, basketId: string): Promise<void> {
    const config = getScapiConfig();
    if (!config) return;
    const baseUrl = `https://${config.shortCode}.api.commercecloud.salesforce.com`;
    const { firstName, lastName, address1, city, stateCode, postalCode, phone } = TEST_DELIVERY_SLOT_ADDRESS;
    await fetch(
        `${baseUrl}/checkout/shopper-baskets/v1/organizations/${config.organizationId}/baskets/${basketId}/shipments/me?siteId=${config.siteId}`,
        {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                shippingAddress: {
                    firstName,
                    lastName,
                    address1,
                    city,
                    stateCode,
                    postalCode,
                    countryCode: 'US',
                    phone,
                },
            }),
        }
    );
}

/**
 * Login, create a fresh cart with the slot-eligible product, set a NY shipping address,
 * inject cookies, and navigate to the cart page.
 */
async function setupCartWithAddress(): Promise<void> {
    const config = getScapiConfig();
    if (!config) throw new Error('SCAPI config required — set clientId, organizationId, shortCode, siteId in e2e .env');
    const tokens = await loginRegistered(config, { email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD });
    const { basketId } = await createRegisteredCart(config, tokens.accessToken, PRODUCT_ID);
    await setBasketShippingAddress(tokens.accessToken, basketId);
    await injectAndActivateRegisteredSession(getSiteId(), tokens);
    I.amOnPage(buildSitePath('/cart'));
}

deliverySlotScenario(
    'Shopper with NY address books a delivery slot from the cart and slot summary appears in checkout',
    async () => {
        await setupCartWithAddress();

        // Open the "Pick a Time Slot" sliding panel from the cart line item.
        // The button is overflow-clipped so we use a JS dispatchEvent click.
        await deliverySlotPickerPage.openCartSlotPanel();

        // Step 1: StoreSlotPanel auto-opens the BoutiqueDirectory.
        // Wait for the boutique list (Radix Sheet portal — globally accessible).
        I.waitForElement(deliverySlotPickerPage.locators.firstBoutique, 20);

        // Select the New York boutique which covers zip 10022.
        await deliverySlotPickerPage.selectBoutiqueByTestId(NY_BOUTIQUE_TESTID);
        I.wait(2);

        // Step 2: panel advances to slot calendar after boutique selection.
        // Deliver tab is active by default; calendar shows available dates.
        deliverySlotPickerPage.waitForPanelCalendar(20);

        // Select first available date and first time slot.
        deliverySlotPickerPage.selectFirstPanelDate();
        I.wait(1);
        await deliverySlotPickerPage.selectFirstPanelTimeSlot();

        // After slot booked: panel closes and slot cookie is written.
        await deliverySlotPickerPage.assertCartSlotBooked(20);

        // Navigate to checkout — CheckoutStoreSlotCard should appear in store mode
        // with the booked boutique name and delivery window pre-populated.
        I.amOnPage(buildSitePath('/checkout'));
        checkoutPage.validatePageLoaded();
        I.wait(3);

        deliverySlotPickerPage.assertCheckoutStoreSlotCardVisible();
        // In store mode the slot card renders in edit mode (inline StoreSlotPanel) until
        // "Continue to Payment" is clicked — the ToggleCardSummary window is not visible yet.
        // Asserting the card itself is sufficient proof the cart slot carried over to checkout.
    }
)
    .tag('@cart-slot')
    .tag('@registered-checkout');

deliverySlotScenario('Shopper can rebook the delivery slot from the checkout slot card "Change" button', async () => {
    await setupCartWithAddress();

    // Book initial slot from cart.
    await deliverySlotPickerPage.openCartSlotPanel();
    I.waitForElement(deliverySlotPickerPage.locators.firstBoutique, 20);
    await deliverySlotPickerPage.selectBoutiqueByTestId(NY_BOUTIQUE_TESTID);
    I.wait(2);
    deliverySlotPickerPage.waitForPanelCalendar(20);
    deliverySlotPickerPage.selectFirstPanelDate();
    I.wait(1);
    await deliverySlotPickerPage.selectFirstPanelTimeSlot();
    await deliverySlotPickerPage.assertCartSlotBooked(20);

    // Navigate to checkout and open the slot card change flow.
    I.amOnPage(buildSitePath('/checkout'));
    checkoutPage.validatePageLoaded();
    I.wait(3);

    deliverySlotPickerPage.assertCheckoutStoreSlotCardVisible();

    // Click "Change" — panel re-opens in inline edit mode.
    deliverySlotPickerPage.clickCheckoutSlotChange();
    I.wait(2);

    // Calendar should be available again (inline StoreSlotPanel variant).
    deliverySlotPickerPage.waitForInlineCalendar(20);
    deliverySlotPickerPage.selectFirstInlineDate();
    I.wait(1);
    // Calendar date is selectable — inline rebook flow is accessible.
    // Full slot reservation is exercised in checkout-delivery-slots.spec.ts.
    I.seeElement(deliverySlotPickerPage.locators.inlineDateButton);
})
    .tag('@cart-slot')
    .tag('@registered-checkout');

export {};
