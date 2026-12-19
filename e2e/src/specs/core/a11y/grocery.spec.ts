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

import { beginScan, navigateTo, scanAndAssert } from '../../../utils/a11y-utils';

Feature('Accessibility Tests — Grocery native routes').tag('@a11y').tag('@grocery-a11y').retry(2);

const { I, storefrontPage } = inject();
// These two routes are compiled only by the Grocery vertical. Other verticals
// retain their canonical PLP/PDP scans; Grocery must render the real native content.
const groceryScenario = process.env.VERTICAL === 'grocery' ? Scenario : Scenario.skip;

async function waitForNativeProduct(surface: 'market' | 'product'): Promise<void> {
    await I.usePlaywrightTo(`wait for native Grocery ${surface} scan content`, async ({ page }) => {
        await page.locator('main h1').waitFor({ state: 'visible' });
        if (surface === 'market') {
            await page.locator('main a[href*="/shop/gn-chicken-breast"]').first().waitFor({ state: 'visible' });
            await page.locator('#grocery-search').waitFor({ state: 'visible' });
        } else {
            await page
                .getByRole('heading', { level: 1, name: 'Boneless chicken breast' })
                .waitFor({ state: 'visible' });
            await page.getByRole('radiogroup').first().waitFor({ state: 'visible' });
        }
        await page.waitForFunction(() => !!document.documentElement.lang.trim() && !!document.title.trim());
    });
    await storefrontPage.handleTrackingConsent(false);
}

groceryScenario('Grocery market accessibility', async () => {
    const viewport = await beginScan('grocery-market');
    navigateTo('/market?q=chicken');
    await waitForNativeProduct('market');
    await scanAndAssert('grocery-market', viewport);
}).tag('@grocery-market');

groceryScenario('Grocery product accessibility', async () => {
    const viewport = await beginScan('grocery-product');
    navigateTo('/shop/gn-chicken-breast');
    await waitForNativeProduct('product');
    await scanAndAssert('grocery-product', viewport);
}).tag('@grocery-product');

export {};
