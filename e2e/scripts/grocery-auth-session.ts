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
 * Generates a Playwright storageState for the grocery-zymc008 soak env.
 *
 * Usage:
 *   cd packages/template/e2e
 *   EMAIL=jabba_grocery@starwars.com PASSWORD=<password> npx ts-node scripts/grocery-auth-session.ts
 *
 * Output: grocery-auth.json — pass to Playwright storageState or inject via DevTools.
 *
 * DevTools injection:
 *   Open Chrome DevTools → Application → Cookies → grocery-zymc008 domain
 *   Paste each NAME=VALUE pair from the console output.
 *   Navigate to: https://cc-sharks-grocery-zymc008.sfdc-ckzqgc-ecom1.exp-delivery-soak.com/GroceryNext/en-GB/
 */

import { loginRegistered } from '../src/utils/scapi-helper';
import { buildRegisteredSessionCookieOps } from '../src/utils/api-login-utils';
import { writeFileSync } from 'fs';

const BASE = 'https://cc-sharks-grocery-zymc008.sfdc-ckzqgc-ecom1.exp-delivery-soak.com';
const DOMAIN = 'cc-sharks-grocery-zymc008.sfdc-ckzqgc-ecom1.exp-delivery-soak.com';
const SITE_ID = 'GroceryNext';

const cfg = {
    clientId: 'c09a78ef-4fdc-4351-8d13-d9cd010a28d0',
    organizationId: 'f_ecom_zymc_008',
    shortCode: 'sandbox-001',
    siteId: SITE_ID,
};

async function main() {
    const email = process.env.EMAIL;
    const password = process.env.PASSWORD;
    if (!email || !password) {
        console.error('Usage: EMAIL=<email> PASSWORD=<password> npx ts-node scripts/grocery-auth-session.ts');
        process.exit(1);
    }

    console.log(`Logging in as ${email} on ${SITE_ID}…`);
    const tokens = await loginRegistered(cfg, { email, password });
    console.log('✓ Logged in');

    const ops = buildRegisteredSessionCookieOps(SITE_ID, tokens, BASE);

    // Build Playwright storageState
    const storageState = {
        cookies: ops.add.map((c) => ({
            name: c.name,
            value: c.value,
            domain: DOMAIN,
            path: '/',
            expires: -1,
            httpOnly: false,
            secure: true,
            sameSite: 'None' as const,
        })),
        origins: [],
    };

    writeFileSync('grocery-auth.json', JSON.stringify(storageState, null, 2));
    console.log('✓ Wrote grocery-auth.json');

    console.log('\n=== COOKIES — Paste in DevTools > Application > Cookies ===');
    console.log(`Domain: ${DOMAIN}\n`);
    for (const c of ops.add) {
        console.log(`${c.name}=${c.value}`);
    }
    console.log('\n=== Navigate to ===');
    console.log(`${BASE}/GroceryNext/en-GB/`);

    process.exit(0);
}

void main();
