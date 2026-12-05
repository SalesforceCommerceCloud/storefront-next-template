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

const { I } = inject();

/**
 * Page object for the DeliverySlotPicker calendar component.
 *
 * The picker is rendered inline inside the shipping method expansion
 * (`DeliverySlotMethodExpansion`) when a home-delivery method with
 * `c_supportsDeliverySlots=true` is selected during checkout.
 */
class DeliverySlotPickerPage {
    locators = {
        /** Root container for the slot picker (scoped to shipping options card) */
        pickerRoot: locate('[data-testid="sf-toggle-card-shipping-options-content"]').as('Delivery Slot Picker'),
        /** Date grid buttons — enabled delivery dates (excludes disabled nav arrows) */
        dateButton: locate(
            '[data-testid="sf-toggle-card-shipping-options-content"] button[aria-label]:not([disabled])'
        ).as('Delivery Date Button'),
        /** Time-slot buttons rendered after a date is selected */
        timeSlotButton: locate('[data-testid="sf-toggle-card-shipping-options-content"] button')
            .withText('AM')
            .or(locate('[data-testid="sf-toggle-card-shipping-options-content"] button').withText('PM'))
            .as('Delivery Time Slot Button'),
        /** Countdown/confirmed slot banner rendered when heldSaId is set */
        confirmedSlot: locate('[data-testid="delivery-slot-confirmed"]').as('Confirmed Delivery Slot'),
        /** Warning notice shown when the postal code has no delivery coverage */
        notCoveredNotice: locate('[data-testid="delivery-slot-not-covered"]').as('Not Covered Notice'),
        /** "Collect at a Store" CTA inside the not-covered notice */
        switchToCollectButton: locate('[data-testid="delivery-slot-switch-to-collect"]').as('Switch to Collect Button'),
        /** Inline store/territory dropdown shown after clicking "Collect at a Store" */
        collectTerritorySelect: locate('select#delivery-store-select').as('Collect Territory Select'),

        // ── CheckoutStoreSlotCard (store-mode checkout) ───────────────────────
        /** Checkout store slot card — visible in store-mode checkout shipping step */
        checkoutStoreSlotCard: locate('[data-testid="checkout-store-slot-card"]').as('Checkout Store Slot Card'),
        /** Store name inside the checkout slot card */
        checkoutSlotStoreName: locate('[data-testid="checkout-store-slot-name"]').as('Checkout Slot Store Name'),
        /** Slot window (date + time) shown in checkout slot card */
        checkoutSlotWindow: locate('[data-testid="checkout-store-slot-window"]').as('Checkout Slot Window'),
        /** Edit button in checkout slot card — ToggleCard renders aria-label="Edit" */
        checkoutSlotChangeBtn: locate('[data-testid="checkout-store-slot-card"] button[aria-label="Edit"]').as(
            'Checkout Slot Change Button'
        ),

        // ── StoreSlotPanel (cart two-step drawer) ─────────────────────────────
        /** Sheet content — present in DOM only while StoreSlotPanel is open */
        storePanelContent: locate('[data-slot="sheet-content"]').as('Store Slot Panel'),
        /** Sheet title — "Choose a store" (step 1) or boutique name (step 2) */
        storePanelTitle: locate('[data-slot="sheet-title"]').as('Store Slot Panel Title'),
        /** "Choose boutique" button in StoreSlotPanel step 1 */
        chooseBoutiqueBtn: locate('button').withText('Choose boutique').as('Choose Boutique Button'),
        /**
         * First boutique card — rendered by BoutiqueDirectory inside StoreLocatorSheet.
         * Radix Sheet uses portals so this is globally accessible (not scoped to sheet-content).
         */
        firstBoutique: locate('[data-testid^="boutique-option-"]').first().as('First Boutique'),
        /** "Change" CTA shown in step 2 header */
        changeStoreBtn: locate('[data-slot="sheet-content"] button').withText('Change').as('Change Store Button'),
        /** Date buttons inside StoreSlotPanel (step 2 slot calendar) */
        panelDateButton: locate('[data-slot="sheet-content"] button[aria-label]:not([disabled])').as(
            'Panel Date Button'
        ),
        /** AM/PM slot buttons inside StoreSlotPanel */
        panelTimeSlotButton: locate('[data-slot="sheet-content"] button')
            .withText('AM')
            .or(locate('[data-slot="sheet-content"] button').withText('PM'))
            .as('Panel Time Slot Button'),

        // ── StoreSlotPanel inline (checkout address mode) ─────────────────────
        /** Date buttons when StoreSlotPanel renders inline (no sheet wrapper) */
        inlineDateButton: locate('button[aria-label]:not([disabled])').as('Inline Date Button'),
        /** AM/PM time slot buttons in inline context */
        inlineTimeSlotButton: locate('button')
            .withText('AM')
            .or(locate('button').withText('PM'))
            .as('Inline Time Slot Button'),
        /** "Deliver" mode tab button */
        deliverModeTab: locate('button').withText('Deliver').as('Deliver Mode Tab'),
        /** "Collect" mode tab button */
        collectModeTab: locate('button').withText('Collect').as('Collect Mode Tab'),
    };

    /** Wait for the slot calendar to become visible after a shipping method is chosen. */
    waitForCalendar(timeoutSec = 15): void {
        I.waitForElement(this.locators.dateButton, timeoutSec);
    }

    /** Select the first available (enabled) date. */
    selectFirstDate(): void {
        I.click(this.locators.dateButton.first());
    }

    /** Select the first available time slot after a date is clicked. */
    async selectFirstTimeSlot(): Promise<void> {
        I.waitForElement(this.locators.timeSlotButton, 10);
        // Use Playwright's native click (not page.evaluate) so React 19's synthetic
        // event delegation fires correctly from the pointer event sequence.
        await (I.usePlaywrightTo('click first time slot', async ({ page }) => {
            const container = page.locator('[data-testid="sf-toggle-card-shipping-options-content"]');
            const btn = container.locator('button').filter({ hasText: /AM|PM/ }).first();
            await btn.waitFor({ state: 'visible', timeout: 5000 });
            await btn.click();
        }) as unknown as Promise<void>);
    }

    /** Assert that a slot has been confirmed (hold created). */
    assertSlotConfirmed(timeoutSec = 45): void {
        I.waitForElement(this.locators.confirmedSlot, timeoutSec);
        I.seeElement(this.locators.confirmedSlot);
    }

    /** Assert the picker is NOT visible (delivery not covered for this address). */
    assertCalendarNotVisible(): void {
        I.dontSeeElement(this.locators.dateButton);
    }

    /** Assert the "not covered" notice is shown (delivery unavailable for this postal code). */
    assertNotCoveredNoticeVisible(): void {
        I.seeElement(this.locators.notCoveredNotice);
    }

    /** Assert the "Collect at a Store" CTA is visible inside the not-covered notice. */
    assertSwitchToCollectVisible(): void {
        I.seeElement(this.locators.switchToCollectButton);
    }

    /** Click "Collect at a Store" to open StoreSlotPanel in collect mode. */
    clickSwitchToCollect(): void {
        I.click(this.locators.switchToCollectButton);
    }

    /**
     * Select the first real territory from the inline collect store dropdown.
     * Uses executeScript because CodeceptJS selectOption requires the visible text,
     * which varies; this picks the first non-placeholder option by value.
     */
    selectFirstCollectTerritory(): void {
        I.waitForElement(this.locators.collectTerritorySelect, 10);
        I.executeScript(() => {
            const sel = document.querySelector<HTMLSelectElement>('select#delivery-store-select');
            if (!sel) return;
            const first = Array.from(sel.options).find((o) => o.value !== '');
            if (first) {
                sel.value = first.value;
                sel.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });
    }
    // ── CheckoutStoreSlotCard methods (store-mode checkout) ──────────────────

    /** Assert the checkout store slot card is visible (store mode only). */
    assertCheckoutStoreSlotCardVisible(): void {
        I.waitForElement(this.locators.checkoutStoreSlotCard, 10);
        I.seeElement(this.locators.checkoutStoreSlotCard);
    }

    /** Assert the checkout slot card shows a specific store name. */
    assertCheckoutSlotStoreName(name: string): void {
        I.see(name, this.locators.checkoutSlotStoreName);
    }

    /** Assert the checkout slot card shows a confirmed slot window (not empty). */
    assertCheckoutSlotWindowVisible(timeoutSec = 10): void {
        I.waitForElement(this.locators.checkoutSlotWindow, timeoutSec);
        I.seeElement(this.locators.checkoutSlotWindow);
    }

    /** Click the "Change" / "Choose" button in the checkout slot card. */
    clickCheckoutSlotChange(): void {
        I.click(this.locators.checkoutSlotChangeBtn);
    }

    // ── Cart slot panel ───────────────────────────────────────────────────────

    /**
     * Open the "Pick a Time Slot" panel from the cart page.
     *
     * The button is in the DOM but clipped by its parent's overflow — Playwright's
     * visibility check fails. Dispatching a click event from JS bypasses the check
     * while still firing React's synthetic event handler (uses event delegation).
     */
    async openCartSlotPanel(): Promise<void> {
        await (I.usePlaywrightTo('open cart slot panel via JS click', async ({ page }) => {
            // Wait for button to be in DOM
            await page.waitForFunction(
                () =>
                    Array.from(document.querySelectorAll('button')).some((b) =>
                        /pick a time slot/i.test(b.textContent || '')
                    ),
                { timeout: 10000 }
            );
            const clicked = page.evaluate(() => {
                const btn = Array.from(document.querySelectorAll('button')).find((b) =>
                    /pick a time slot/i.test(b.textContent || '')
                );
                if (btn) {
                    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                    return true;
                }
                return false;
            });
            if (!(await clicked)) throw new Error('"Pick a Time Slot" button not found in DOM');
        }) as unknown as Promise<void>);
        I.wait(2);
    }

    /**
     * Select a specific boutique by its data-testid (e.g. 'boutique-option-ln-boutique-newyork').
     * Multiple Radix Sheet portals may duplicate the testid — always clicks the first visible match.
     */
    async selectBoutiqueByTestId(testId: string): Promise<void> {
        await (I.usePlaywrightTo(`click boutique ${testId}`, async ({ page }) => {
            const btn = page.locator(`[data-testid="${testId}"]`).first();
            await btn.waitFor({ state: 'visible', timeout: 15000 });
            await btn.click({ force: true });
        }) as unknown as Promise<void>);
    }

    /**
     * Assert that a slot was booked from the cart:
     *   1. StoreSlotPanel closes (sheet content removed from DOM).
     *   2. Pre-selected slot cookies are written (c_preSelectedDeliverySlotId present).
     */
    async assertCartSlotBooked(timeoutSec = 15): Promise<void> {
        this.assertStorePanelClosed(timeoutSec);
        await (I.usePlaywrightTo('assert pre-selected slot cookie written', async ({ page }) => {
            const origin = page.url().replace(/\/Luxury\/.*$/, '');
            const cookies = await page.context().cookies(origin);
            const slotCookie = cookies.find(
                (c: { name: string; value: string }) => c.name === 'c_preSelectedDeliverySlotId'
            );
            if (!slotCookie?.value)
                throw new Error('c_preSelectedDeliverySlotId cookie not set after cart slot booking');
        }) as unknown as Promise<void>);
    }

    // ── StoreSlotPanel methods (cart two-step drawer) ─────────────────────────

    /** Assert StoreSlotPanel is open (sheet content rendered in DOM). */
    assertStorePanelOpen(): void {
        I.waitForElement(this.locators.storePanelContent, 5);
        I.seeElement(this.locators.storePanelContent);
    }

    /** Assert step 1 — panel shows "Choose a store" title + "Choose boutique" button. */
    assertStorePanelStep1(): void {
        I.see('Choose a store', this.locators.storePanelTitle);
        I.seeElement(this.locators.chooseBoutiqueBtn);
    }

    /** Click "Choose boutique" to open the StoreLocatorSheet inside the panel. */
    clickChooseBoutique(): void {
        I.click(this.locators.chooseBoutiqueBtn);
    }

    /**
     * Select the first boutique from the BoutiqueDirectory.
     * Uses Playwright native click with force:true — CodeceptJS I.click() does not reliably
     * trigger React event handlers on boutique cards. Diagnostic confirmed force click works.
     * Radix Sheet uses portals — boutique buttons are globally accessible in DOM.
     */
    async selectFirstBoutique(): Promise<void> {
        I.waitForElement(this.locators.firstBoutique, 20);
        await (I.usePlaywrightTo('click first boutique with force', async ({ page }) => {
            const btn = page.locator('[data-testid^="boutique-option-"]').first();
            await btn.waitFor({ state: 'visible', timeout: 20000 });
            await btn.click({ force: true });
        }) as unknown as Promise<void>);
    }

    /** Assert step 2 — title has changed from "Choose a store" and "Change" CTA is visible. */
    assertStorePanelStep2(): void {
        I.waitForElement(this.locators.changeStoreBtn, 10);
        I.seeElement(this.locators.changeStoreBtn);
    }

    /** Wait for the slot calendar inside StoreSlotPanel (step 2). */
    waitForPanelCalendar(timeoutSec = 20): void {
        I.waitForElement(this.locators.panelDateButton, timeoutSec);
    }

    /** Select the first available date inside StoreSlotPanel. */
    selectFirstPanelDate(): void {
        I.click(this.locators.panelDateButton.first());
    }

    /** Select the first available time slot inside StoreSlotPanel via Playwright native click. */
    async selectFirstPanelTimeSlot(): Promise<void> {
        I.waitForElement(this.locators.panelTimeSlotButton, 10);
        await (I.usePlaywrightTo('click first panel time slot', async ({ page }) => {
            const container = page.locator('[data-slot="sheet-content"]');
            const btn = container.locator('button').filter({ hasText: /AM|PM/ }).first();
            await btn.waitFor({ state: 'visible', timeout: 5000 });
            await btn.click();
        }) as unknown as Promise<void>);
    }

    /** Assert StoreSlotPanel closed (sheet content removed from DOM). */
    assertStorePanelClosed(timeoutSec = 15): void {
        I.waitForInvisible(this.locators.storePanelContent, timeoutSec);
    }

    // ── StoreSlotPanel inline methods (checkout address mode) ─────────────────

    /** Wait for calendar date buttons in inline panel (no sheet wrapper). */
    waitForInlineCalendar(timeoutSec = 20): void {
        I.waitForElement(this.locators.inlineDateButton, timeoutSec);
    }

    /** Select the first available date in the inline panel. */
    selectFirstInlineDate(): void {
        I.click(this.locators.inlineDateButton.first());
    }

    /** Select first AM/PM time slot in inline panel via Playwright native click. */
    async selectFirstInlineTimeSlot(): Promise<void> {
        I.waitForElement(this.locators.inlineTimeSlotButton, 10);
        await (I.usePlaywrightTo('click first inline time slot', async ({ page }) => {
            const btn = page.locator('button').filter({ hasText: /AM|PM/ }).first();
            await btn.waitFor({ state: 'visible', timeout: 5000 });
            await btn.click({ force: true });
        }) as unknown as Promise<void>);
    }

    /** Click the "Deliver" mode tab in the slot calendar. */
    async clickDeliverTab(): Promise<void> {
        await (I.usePlaywrightTo('click Deliver tab', async ({ page }) => {
            const btn = page
                .locator('button')
                .filter({ hasText: /^Deliver$/ })
                .first();
            await btn.waitFor({ state: 'visible', timeout: 5000 });
            await btn.click({ force: true });
        }) as unknown as Promise<void>);
    }

    /** Click the "Collect" mode tab in the slot calendar. */
    async clickCollectTab(): Promise<void> {
        await (I.usePlaywrightTo('click Collect tab', async ({ page }) => {
            const btn = page
                .locator('button')
                .filter({ hasText: /^Collect$/ })
                .first();
            await btn.waitFor({ state: 'visible', timeout: 5000 });
            await btn.click({ force: true });
        }) as unknown as Promise<void>);
    }

    /** Assert the first visible time slot button contains the given price text (e.g. "$15.00" or "Free"). */
    async assertFirstSlotPrice(priceText: string): Promise<void> {
        await (I.usePlaywrightTo(`assert first slot price contains ${priceText}`, async ({ page }) => {
            const btn = page.locator('button').filter({ hasText: /AM|PM/ }).first();
            await btn.waitFor({ state: 'visible', timeout: 5000 });
            const text = (await btn.textContent()) ?? '';
            if (!text.includes(priceText)) {
                throw new Error(`Expected slot button to contain "${priceText}" but got: "${text.trim()}"`);
            }
        }) as unknown as Promise<void>);
    }
}

export = new DeliverySlotPickerPage();
