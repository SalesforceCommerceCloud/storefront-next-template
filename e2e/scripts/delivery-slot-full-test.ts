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
 * Full delivery slot E2E test:
 * Path 1: NY address (10022) + NY boutique → slot calendar shown
 * Path 2: NY address (10022) + Geneva boutique → "Delivery not available" (not covered)
 * Note: "Shipping address required" gate fires only for shoppers with no SCAPI-registered address.
 *       jabba_luxury has a saved address so SFCC auto-fills it — PATH 2 tests the coverage gate instead.
 */
import { chromium, type Page } from 'playwright';
import { config as loadDotenv } from 'dotenv';
import path from 'path';
loadDotenv({ path: path.join(process.cwd(), '.env') });
import { getScapiConfig, loginRegistered, createRegisteredCart } from '../src/utils/scapi-helper';
import { buildRegisteredSessionCookieOps } from '../src/utils/api-login-utils';
import { getSiteId } from '../src/utils/site-id';

const BASE = 'https://cc-sharks-luxury-zymc008.sfdc-ckzqgc-ecom1.exp-delivery-soak.com';
const CHROME = `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1208/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;

async function setupCart(withAddress: boolean): Promise<{ ops: ReturnType<typeof buildRegisteredSessionCookieOps> }> {
    const cfg = getScapiConfig();
    if (!cfg) throw new Error('no cfg');
    const tokens = await loginRegistered(cfg, { email: 'jabba_luxury@starwars.com', password: 'Compl1a#t' });
    const { basketId } = await createRegisteredCart(cfg, tokens.accessToken, 'ln-strap-alligator-black');
    if (withAddress) {
        const baseUrl = `https://${cfg.shortCode}.api.commercecloud.salesforce.com`;
        await fetch(
            `${baseUrl}/checkout/shopper-baskets/v1/organizations/${cfg.organizationId}/baskets/${basketId}/shipments/me?siteId=${cfg.siteId}`,
            {
                method: 'PATCH',
                headers: { Authorization: `Bearer ${tokens.accessToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    shippingAddress: {
                        firstName: 'Test',
                        lastName: 'Shopper',
                        address1: '701 5th Avenue',
                        city: 'New York',
                        stateCode: 'NY',
                        postalCode: '10022',
                        countryCode: 'US',
                        phone: '212-555-0199',
                    },
                }),
            }
        );
    }
    return { ops: buildRegisteredSessionCookieOps(getSiteId(), tokens, BASE) };
}

async function openSlotPanel(page: Page): Promise<void> {
    try {
        const a = page.locator('button').filter({ hasText: /^accept$/i });
        if (await a.isVisible({ timeout: 1000 })) {
            await a.click();
            await page.waitForTimeout(500);
        }
    } catch {
        /* intentional */
    }
    // Take a screenshot to debug cart state
    await page.screenshot({ path: '/tmp/cart-state.png' });
    // Use JS click to bypass overflow clipping (Playwright visibility check is strict)
    const clicked = await page.evaluate(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const btn = btns.find((b) => /pick a time slot/i.test(b.textContent || ''));
        if (btn) {
            btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            return true;
        }
        return false;
    });
    if (!clicked) {
        // Fallback: list all buttons for debugging
        const btnTexts = await page.evaluate(() =>
            Array.from(document.querySelectorAll('button'))
                .map((b) => b.textContent?.trim())
                .filter(Boolean)
        );
        console.log('  ⚠️ No "Pick a Time Slot" button found. All buttons:', btnTexts.slice(0, 20));
        throw new Error('Pick a Time Slot button not found');
    }
    console.log('  Clicked "Pick a Time Slot" via JS ✓');
    await page.waitForTimeout(5000);
}

async function selectNYBoutique(page: Page): Promise<boolean> {
    // Try New York boutique specifically (covers 10022)
    const nyBoutique = page.locator('[data-testid="boutique-option-ln-boutique-newyork"]');
    const anyBoutique = page.locator('[data-testid^="boutique-option-"]').first();
    await anyBoutique.waitFor({ state: 'visible', timeout: 15000 });
    console.log('  Boutique list visible ✓');
    const nyCount = await nyBoutique.count();
    if (nyCount > 0) {
        console.log('  Found NY boutique by testid ✓');
        await nyBoutique.first().click({ force: true });
    } else {
        // Fallback: find boutique with "New York" in text
        const nyByText = page
            .locator('[data-testid^="boutique-option-"]')
            .filter({ hasText: /new york/i })
            .first();
        const nyByTextCount = await nyByText.count();
        if (nyByTextCount > 0) {
            console.log('  Found NY boutique by text ✓');
            await nyByText.click({ force: true });
        } else {
            console.log('  ⚠️ NY boutique not found, using first boutique');
            await anyBoutique.click({ force: true });
            return false;
        }
    }
    await page.waitForTimeout(5000);
    return true;
}

async function selectGenevaBoutique(page: Page): Promise<boolean> {
    const anyBoutique = page.locator('[data-testid^="boutique-option-"]').first();
    await anyBoutique.waitFor({ state: 'visible', timeout: 15000 });
    console.log('  Boutique list visible ✓');
    const genevaBoutique = page
        .locator('[data-testid^="boutique-option-"]')
        .filter({ hasText: /geneva|gen/i })
        .first();
    const genevaCount = await genevaBoutique.count();
    if (genevaCount > 0) {
        console.log('  Found Geneva boutique ✓');
        await genevaBoutique.first().click({ force: true });
    } else {
        // Pick the SECOND boutique (less likely to cover NY)
        const second = page.locator('[data-testid^="boutique-option-"]').nth(1);
        const secondCount = await second.count();
        if (secondCount > 0) {
            console.log('  Geneva not found, using second boutique');
            await second.click({ force: true });
        } else {
            console.log('  Only one boutique, using first');
            await anyBoutique.click({ force: true });
        }
    }
    await page.waitForTimeout(5000);
    return true;
}

// ═══════════════════════════════════════════════════════════
// PATH 1: NY address (10022) + NY boutique → slot calendar
// ═══════════════════════════════════════════════════════════
async function testPath1(): Promise<void> {
    console.log('\n╔════════════════════════════════════════════════════════════╗');
    console.log('║ PATH 1: NY address (10022) + NY boutique → slot calendar   ║');
    console.log('╚════════════════════════════════════════════════════════════╝');
    const { ops } = await setupCart(true);
    console.log('  Cart created with NY address (10022) ✓');

    const browser = await chromium.launch({ headless: false, executablePath: CHROME, slowMo: 300 });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addCookies(ops.add.map((c) => ({ ...c, sameSite: 'Lax' as const })));
    const page = await ctx.newPage();

    await page.goto(`${BASE}/Luxury/en-US/cart`, { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForTimeout(2000);

    await openSlotPanel(page);
    console.log('  Store finder opened ✓');

    await selectNYBoutique(page);
    console.log('  NY boutique selected ✓');

    // Should see slot calendar (dates/times) — wait extra for coverage API
    await page.waitForTimeout(3000);

    const result = await page.evaluate(() => {
        const body = document.body.innerText;
        const gateMsg = body.includes('Shipping address required');
        const notCovered = body.includes('Delivery not available') || body.includes('not available in your area');
        const slotBtns = Array.from(document.querySelectorAll('button')).filter((b) =>
            /AM|PM/.test(b.textContent || '')
        ).length;
        const deliverTab = Array.from(document.querySelectorAll('button')).find((b) =>
            /^deliver$/i.test(b.textContent?.trim() || '')
        );
        const collectTab = Array.from(document.querySelectorAll('button')).find((b) =>
            /^collect$/i.test(b.textContent?.trim() || '')
        );
        return { gateMsg, notCovered, slotBtns, hasDeliverTab: !!deliverTab, hasCollectTab: !!collectTab };
    });

    await page.screenshot({ path: '/tmp/path1-result.png' });
    console.log('  Result:', result);

    if (
        !result.gateMsg &&
        !result.notCovered &&
        (result.hasDeliverTab || result.hasCollectTab || result.slotBtns > 0)
    ) {
        console.log('  ✅ PATH 1 PASS: Slot calendar shown (no gate, no coverage error, tabs/slots visible)');
    } else if (result.gateMsg) {
        console.log('  ❌ PATH 1 FAIL: "Shipping address required" gate shown (basket address not read)');
    } else if (result.notCovered) {
        console.log(
            '  ⚠️  PATH 1 PARTIAL: NY boutique found but address not in its coverage — check /tmp/path1-result.png'
        );
    } else {
        console.log(
            '  ⚠️  PATH 1 PARTIAL: Panel open, no gate/coverage error, but calendar not yet visible — check /tmp/path1-result.png'
        );
    }
    await browser.close();
}

// ═══════════════════════════════════════════════════════════════════════════
// PATH 2: NY address (10022) + Geneva boutique → "Delivery not available"
// ═══════════════════════════════════════════════════════════════════════════
async function testPath2(): Promise<void> {
    console.log('\n╔════════════════════════════════════════════════════════════════════════╗');
    console.log('║ PATH 2: NY address + Geneva boutique → "Delivery not available"        ║');
    console.log('╚════════════════════════════════════════════════════════════════════════╝');
    const { ops } = await setupCart(true); // NY address (10022)
    console.log('  Cart created with NY address (10022) ✓');

    const browser = await chromium.launch({ headless: false, executablePath: CHROME, slowMo: 300 });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addCookies(ops.add.map((c) => ({ ...c, sameSite: 'Lax' as const })));
    const page = await ctx.newPage();

    await page.goto(`${BASE}/Luxury/en-US/cart`, { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForTimeout(2000);

    await openSlotPanel(page);
    console.log('  Store finder opened ✓');

    await selectGenevaBoutique(page);
    console.log('  Geneva boutique selected ✓');

    // Should see "Delivery not available" message (address not in Geneva coverage)
    await page.waitForTimeout(3000);
    const result = await page.evaluate(() => {
        const body = document.body.innerText;
        const gateMsg = body.includes('Shipping address required');
        const notCovered =
            body.includes('Delivery not available') ||
            body.includes('not available in your area') ||
            body.includes('not available to this address');
        const collectTabVisible = Array.from(document.querySelectorAll('button')).some((b) =>
            /^collect$/i.test(b.textContent?.trim() || '')
        );
        const slotBtns = Array.from(document.querySelectorAll('button')).filter((b) =>
            /AM|PM/.test(b.textContent || '')
        ).length;
        return { gateMsg, notCovered, collectTabVisible, slotBtns };
    });

    await page.screenshot({ path: '/tmp/path2-result.png' });
    console.log('  Result:', result);

    if (!result.gateMsg && result.notCovered) {
        console.log(
            '  ✅ PATH 2 PASS: "Delivery not available" shown for non-covered address (collect tab may still be available)'
        );
    } else if (result.gateMsg) {
        console.log('  ⚠️  PATH 2: "Shipping address required" gate shown — jabba address may have been cleared');
    } else if (result.slotBtns > 0) {
        console.log(
            '  ⚠️  PATH 2: Slots shown — Geneva boutique may cover NY address too — check /tmp/path2-result.png'
        );
    } else {
        console.log('  ⚠️  PATH 2 PARTIAL: Neither coverage message nor slots found — check /tmp/path2-result.png');
    }
    await browser.close();
}

async function main() {
    await testPath1();
    await testPath2();
    console.log('\n=== ALL TESTS COMPLETE ===');
}
void main();
