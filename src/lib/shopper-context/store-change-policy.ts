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

import type { StoreCartSelection } from '@/lib/cart/store-cart/assessment';
import type { StoreSelectionConfig } from '@/types/config';

type ConfirmedChanges = NonNullable<StoreSelectionConfig['confirmedChanges']>;
export type StoreChangePolicyConfig = {
    pages?: { cart?: { allowMixedFulfillment?: boolean } };
    features?: {
        localInventory?: { enabled?: boolean };
        storeEntry?: { enabled?: boolean };
        shopperContext?: {
            enabled?: boolean;
            storeSelectionEnabled?: boolean;
            /** Derived public capability; never used as server authorization. */
            confirmedChangesEnabled?: boolean;
            /** Public currencies supported by the whole-basket workflow; no native method IDs. */
            confirmedChangesCurrencies?: readonly string[];
            storeSelection?: { confirmedChanges?: ConfirmedChanges };
        };
    };
};

/** Explicit whole-basket opt-in. Qualification and local stock alone never enable basket migration. */
export function resolveConfirmedStoreChangePolicy(
    config: StoreChangePolicyConfig,
    currency?: string
): ConfirmedChanges | null {
    const features = config.features;
    const shopper = features?.shopperContext;
    const policy = shopper?.storeSelection?.confirmedChanges;
    if (
        !policy ||
        !['sequential', 'recoverable-sequential'].includes(policy.strategy) ||
        !shopper?.enabled ||
        shopper.storeSelectionEnabled !== true ||
        !features?.localInventory?.enabled ||
        !features.storeEntry?.enabled
    )
        return null;
    if (config.pages?.cart?.allowMixedFulfillment !== false) {
        throw new Error(
            'Whole-basket confirmedChanges requires pages.cart.allowMixedFulfillment=false; mixed-shipment switching is not supported.'
        );
    }
    if (
        currency &&
        !Object.values(policy.shippingMethodsByCurrency[currency] ?? {}).some(
            (method) => typeof method === 'string' && !!method.trim()
        )
    )
        return null;
    return policy;
}

/** Server policy and its serialized public flag describe the same explicit whole-basket workflow. */
export function isStoreCartReviewEnabled(config: StoreChangePolicyConfig, currency?: string): boolean {
    if (config.features?.shopperContext?.storeSelection?.confirmedChanges) {
        return resolveConfirmedStoreChangePolicy(config, currency) !== null;
    }
    const shopper = config.features?.shopperContext;
    return (
        shopper?.confirmedChangesEnabled === true &&
        (!shopper.confirmedChangesCurrencies || (!!currency && shopper.confirmedChangesCurrencies.includes(currency)))
    );
}

/** Store-cart assignment currently supports ordinary delivery and pickup, independently of slot booking. */
export function isStoreCartFulfillmentMode(value: unknown): value is StoreCartSelection['fulfillmentMode'] {
    return value === 'pickup' || value === 'delivery';
}
