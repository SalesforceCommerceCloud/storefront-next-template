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
 * Cart-to-checkout slot preservation E2E (store mode)
 *
 * Prerequisites:
 *  - MRT bundle built with `PUBLIC__app__deliverySlots__mode=store`
 *  - `deliverySlots.enabled = true`
 *  - Boutique Collect Slots WorkTypeGroup provisioned in Core
 *  - `ln-strap-alligator-black` published and assigned to the site catalog
 *
 * Flow:
 *  1. Book a collect slot from the cart (via StoreSlotPanel)
 *  2. Navigate to checkout — CheckoutStoreSlotCard shows the pre-selected store + slot
 *  3. Click "Change" — StoreSlotPanel opens to pick a different boutique/slot
 *
 * Requires registered shopper (slot reservation returns 401 for guest).
 */

Feature('Cart to Checkout Slot Preservation').tag('@core').tag('@delivery-slots');

const { I, cartPage, checkoutPage, deliverySlotPickerPage } = inject();
import { buildSitePath } from '../../utils/url-utils';
import { getScapiConfig, loginRegistered, createRegisteredCart } from '../../utils/scapi-helper';
import { injectAndActivateRegisteredSession } from '../../utils/cookie-utils';
import { getSiteId } from '../../utils/site-id';
import { TEST_DELIVERY_SLOT_ADDRESS, TEST_DELIVERY_SLOT_SHIPPING_METHOD } from '../../test-data/checkout.data';

const REGISTERED_EMAIL = process.env.DELIVERY_SLOT_SHOPPER_EMAIL ?? '';
const REGISTERED_PASSWORD = process.env.DELIVERY_SLOT_SHOPPER_PASSWORD ?? '';
const deliverySlotScenario = REGISTERED_EMAIL && REGISTERED_PASSWORD ? Scenario : Scenario.skip;
const DELIVERY_SLOT_PRODUCT_ID = process.env.DELIVERY_SLOT_PRODUCT_ID ?? 'ln-strap-alligator-black';

async function setupCartWithProduct(): Promise<void> {
    const config = getScapiConfig();
    if (!config) throw new Error('Delivery slot setup requires SCAPI config.');

    const tokens = await loginRegistered(config, { email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD });
    const { basketId } = await createRegisteredCart(config, tokens.accessToken, DELIVERY_SLOT_PRODUCT_ID);

    // Pre-set a US shipping address so the checkout shipping step renders immediately.
    const baseUrl = `https://${config.shortCode}.api.commercecloud.salesforce.com`;
    await fetch(
        `${baseUrl}/checkout/shopper-baskets/v1/organizations/${config.organizationId}/baskets/${basketId}/shipments/me?siteId=${config.siteId}`,
        {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${tokens.accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                shippingAddress: {
                    firstName: TEST_DELIVERY_SLOT_ADDRESS.firstName,
                    lastName: TEST_DELIVERY_SLOT_ADDRESS.lastName,
                    address1: TEST_DELIVERY_SLOT_ADDRESS.address1,
                    city: TEST_DELIVERY_SLOT_ADDRESS.city,
                    stateCode: TEST_DELIVERY_SLOT_ADDRESS.stateCode,
                    postalCode: TEST_DELIVERY_SLOT_ADDRESS.postalCode,
                    countryCode: 'US',
                    phone: TEST_DELIVERY_SLOT_ADDRESS.phone,
                },
            }),
        }
    );

    await injectAndActivateRegisteredSession(getSiteId(), tokens);

    I.amOnPage(buildSitePath('/'));
    I.waitForElement('body', 10);
    I.amOnPage(buildSitePath('/cart'));
    cartPage.validatePageLoaded();
}

deliverySlotScenario(
    'Shopper selects delivery slot at checkout (address mode — slot selection via gateway radio)',
    async () => {
        await setupCartWithProduct();

        // ── Step 1: navigate to checkout ───────────────────────────────────────
        // In address mode, slot selection happens at checkout (not from cart).
        I.amOnPage(buildSitePath('/checkout'));
        checkoutPage.validatePageLoaded();
        I.wait(2);

        const contactOpen = await checkoutPage.isContinueToShippingVisible();
        if (contactOpen) {
            checkoutPage.clickContinueToShipping();
            I.wait(3);
        }

        // ── Step 2: select gateway radio → StoreSlotPanel boutique picker ──────
        await checkoutPage.selectShippingMethodByLabel(TEST_DELIVERY_SLOT_SHIPPING_METHOD);
        I.wait(2);

        // Select boutique → calendar appears inline.
        await deliverySlotPickerPage.selectFirstBoutique();
        I.wait(2);
        deliverySlotPickerPage.waitForInlineCalendar(20);

        // ── Step 3: pick a deliver slot ────────────────────────────────────────
        deliverySlotPickerPage.selectFirstInlineDate();
        I.wait(1);
        await deliverySlotPickerPage.selectFirstInlineTimeSlot();

        // Slot confirmed → Continue to Payment is unblocked.
        deliverySlotPickerPage.assertSlotConfirmed();
        I.wait(5);
        checkoutPage.clickContinueToPayment();
        checkoutPage.validatePaymentStepVisible();
    }
).tag('@cart-to-checkout-slot');

export {};
