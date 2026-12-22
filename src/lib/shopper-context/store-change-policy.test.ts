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

import { describe, expect, it } from 'vitest';
import {
    resolveConfirmedStoreChangePolicy,
    isStoreCartReviewEnabled,
    type StoreChangePolicyConfig,
} from '@/lib/shopper-context/store-change-policy';
import { extractClientConfig } from '@/lib/app-config-client';
import type { AppConfig } from '@/types/config';
const policy = {
    strategy: 'recoverable-sequential' as const,
    shippingMethodsByCurrency: { GBP: { pickup: 'pickup-gbp' } },
};
function grocery(): StoreChangePolicyConfig {
    return {
        pages: { cart: { allowMixedFulfillment: false } },
        features: {
            storeEntry: { enabled: true },
            localInventory: { enabled: true },
            shopperContext: {
                enabled: true,
                storeSelectionEnabled: true,
                storeSelection: { confirmedChanges: policy },
            },
        },
    };
}
describe('explicit whole-basket switch policy', () => {
    it.each([
        {},
        { shopperContext: { enabled: true } },
        {
            shopperContext: { enabled: true, storeSelectionEnabled: true },
            localInventory: { enabled: true },
            storeEntry: { enabled: true },
        },
    ])('does not opt qualification or inventory into migration', (features) => {
        expect(resolveConfirmedStoreChangePolicy({ features })).toBeNull();
    });
    it('does not accept a manually supplied browser capability as server policy', () => {
        const config = grocery();
        if (!config.features?.shopperContext) throw new Error('Missing fixture');
        config.features.shopperContext.storeSelection = undefined;
        config.features.shopperContext.confirmedChangesEnabled = true;
        expect(resolveConfirmedStoreChangePolicy(config)).toBeNull();
        expect(extractClientConfig(config as AppConfig).features.shopperContext.confirmedChangesEnabled).toBe(false);
    });
    it.each([
        'sequential',
        'recoverable-sequential',
    ] as const)('enables the %s spelling and derives the same public flag', (strategy) => {
        const config = grocery();
        if (!config.features?.shopperContext?.storeSelection?.confirmedChanges) throw new Error('Missing policy');
        config.features.shopperContext.storeSelection.confirmedChanges = { ...policy, strategy };
        expect(resolveConfirmedStoreChangePolicy(config)).toEqual({ ...policy, strategy });
        const client = extractClientConfig(config as AppConfig);
        expect(client.features.shopperContext.confirmedChangesEnabled).toBe(true);
        expect(JSON.stringify(client)).not.toContain('pickup-gbp');
    });
    it.each([
        undefined,
        true,
    ])('rejects mixed-enabled confirmed switching instead of converting another mode (%s)', (allowMixedFulfillment) => {
        const config = grocery();
        config.pages = { cart: { allowMixedFulfillment } };
        expect(() => resolveConfirmedStoreChangePolicy(config)).toThrow('allowMixedFulfillment=false');
        expect(() => extractClientConfig(config as AppConfig)).toThrow('allowMixedFulfillment=false');
    });
    it.each([
        'localInventory',
        'storeEntry',
        'shopperContext',
    ] as const)('does not advertise incomplete %s prerequisites', (feature) => {
        const config = grocery();
        const prerequisite = config.features?.[feature];
        if (!prerequisite) throw new Error('Missing fixture capability');
        prerequisite.enabled = false;
        expect(resolveConfirmedStoreChangePolicy(config)).toBeNull();
        expect(extractClientConfig(config as AppConfig).features.shopperContext.confirmedChangesEnabled).toBe(false);
    });
});

it('uses ordinary-cart behavior for unmapped currencies without leaking native method IDs', () => {
    const config = grocery();
    expect(resolveConfirmedStoreChangePolicy(config, 'GBP')).toEqual(policy);
    expect(resolveConfirmedStoreChangePolicy(config, 'EUR')).toBeNull();
    const client = extractClientConfig(config as AppConfig);
    expect(client.features.shopperContext.confirmedChangesCurrencies).toEqual(['GBP']);
    expect(isStoreCartReviewEnabled(client, 'GBP')).toBe(true);
    expect(isStoreCartReviewEnabled(client, 'EUR')).toBe(false);
    expect(isStoreCartReviewEnabled(client)).toBe(false);
    expect(JSON.stringify(client)).not.toContain('pickup-gbp');
});
