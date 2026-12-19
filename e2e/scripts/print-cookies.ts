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
import { getScapiConfig, loginRegistered, createRegisteredCart } from '../src/utils/scapi-helper';
import { buildRegisteredSessionCookieOps } from '../src/utils/api-login-utils';
import { getSiteId } from '../src/utils/site-id';
import { config as loadDotenv } from 'dotenv';
import path from 'path';
loadDotenv({ path: path.join(process.cwd(), '.env') });

const BASE = 'https://cc-sharks-luxury-zymc008.sfdc-ckzqgc-ecom1.exp-delivery-soak.com';

async function main() {
    const cfg = getScapiConfig();
    if (!cfg) throw new Error('no cfg');
    const tokens = await loginRegistered(cfg, { email: 'jabba_luxury@starwars.com', password: 'Compl1a#t' });
    console.log('✓ Logged in');
    const { basketId } = await createRegisteredCart(cfg, tokens.accessToken, 'ln-strap-alligator-black');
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
    console.log('✓ Cart ready (basketId:', basketId, ')');

    const ops = buildRegisteredSessionCookieOps(getSiteId(), tokens, BASE);

    console.log('\n=== COOKIES — Paste in DevTools > Application > Cookies ===');
    console.log('Domain: cc-sharks-luxury-zymc008.sfdc-ckzqgc-ecom1.exp-delivery-soak.com\n');
    for (const c of ops.add) {
        console.log(`${c.name}=${c.value}`);
    }
    console.log('\n=== Navigate to ===');
    console.log(`${BASE}/Luxury/en-US/checkout`);
    process.exit(0);
}

void main();
