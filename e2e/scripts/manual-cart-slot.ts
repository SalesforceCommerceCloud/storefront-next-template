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
 * Manual testing helper: logs in as jabba_luxury, adds the slot-eligible product to cart,
 * injects session cookies, and opens Chrome at the cart page ready to test.
 *
 * Usage:
 *   cd packages/template/e2e
 *   ./node_modules/.bin/tsx scripts/manual-cart-slot.ts
 */
import { chromium } from 'playwright';
import { config as loadDotenv } from 'dotenv';
import path from 'path';
loadDotenv({ path: path.join(process.cwd(), '.env') });
import { getScapiConfig, loginRegistered, createRegisteredCart } from '../src/utils/scapi-helper';
import { buildRegisteredSessionCookieOps } from '../src/utils/api-login-utils';
import { getSiteId } from '../src/utils/site-id';

const BASE = 'https://cc-sharks-luxury-zymc008.sfdc-ckzqgc-ecom1.exp-delivery-soak.com';
const CHROME = `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1208/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;

async function main() {
    console.log('🔐 Logging in as jabba_luxury@starwars.com...');
    const cfg = getScapiConfig();
    if (!cfg) throw new Error('No SCAPI config — check e2e .env');

    const tokens = await loginRegistered(cfg, { email: 'jabba_luxury@starwars.com', password: 'Compl1a#t' });
    console.log('✓ Login OK');

    console.log('🛒 Creating cart with ln-strap-alligator-black...');
    const { basketId } = await createRegisteredCart(cfg, tokens.accessToken, 'ln-strap-alligator-black');

    // Set shipping address — pass 'london' as env var ADDR to use London W1K
    const useLondon = process.env.ADDR === 'london';
    const shippingAddress = useLondon
        ? {
              firstName: 'Test',
              lastName: 'Shopper',
              address1: '1 Grosvenor Square',
              city: 'London',
              stateCode: '',
              postalCode: 'W1K',
              countryCode: 'GB',
              phone: '+44-20-7123-4567',
          }
        : {
              firstName: 'Test',
              lastName: 'Shopper',
              address1: '701 5th Avenue',
              city: 'New York',
              stateCode: 'NY',
              postalCode: '10022',
              countryCode: 'US',
              phone: '212-555-0199',
          };
    const baseUrl = `https://${cfg.shortCode}.api.commercecloud.salesforce.com`;
    await fetch(
        `${baseUrl}/checkout/shopper-baskets/v1/organizations/${cfg.organizationId}/baskets/${basketId}/shipments/me?siteId=${cfg.siteId}`,
        {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${tokens.accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ shippingAddress }),
        }
    );
    console.log(`✓ Cart ready (${useLondon ? 'London W1K' : 'NY 10022'} address set, basketId:`, basketId, ')');

    const ops = buildRegisteredSessionCookieOps(getSiteId(), tokens, BASE);

    console.log('🌐 Opening Chrome at cart page...');
    const browser = await chromium.launch({
        headless: false,
        executablePath: CHROME,
        slowMo: 0,
        args: ['--start-maximized'],
    });
    const ctx = await browser.newContext({ viewport: null });
    await ctx.addCookies(ops.add.map((c) => ({ ...c, sameSite: 'Lax' as const })));
    const page = await ctx.newPage();
    await page.goto(`${BASE}/Luxury/en-US/cart`, { waitUntil: 'networkidle', timeout: 30000 });

    console.log('');
    console.log('✅ Browser open at cart page — test manually!');
    console.log('   Cart has: ln-strap-alligator-black (NY address 10022 set)');
    console.log('   Click "🕐 Pick a Time Slot" to start the flow.');
    console.log('');
    console.log('   Press Ctrl+C when done to close.');

    // Keep alive until Ctrl+C
    await new Promise<void>(() => {
        /* keep process alive until Ctrl+C */
    });
}

void main();
