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

import type { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { resolveConfirmedStoreChangePolicy } from '@/lib/shopper-context/store-change-policy';
import type { PickupShippingMethodOptions } from '@/lib/shipping/pickup-method';

/** Use merchant-configured IDs even when the native method projection omits pickup metadata. */
export function getCheckoutShippingMethodOptions(
    context: Readonly<RouterContextProvider>,
    basketCurrency?: string,
    recognizeLegacyCurrencySuffixes = true
): PickupShippingMethodOptions {
    const site = context.get(siteContext);
    const currency = basketCurrency ?? site?.currency;
    const policy = resolveConfirmedStoreChangePolicy(getConfig(context), currency);
    const pickupMethodId = currency ? policy?.shippingMethodsByCurrency[currency]?.pickup : undefined;

    return {
        // Options and submissions recognize legacy suffixes. Auto-default selection keeps the merchant's flag.
        pickupCurrencies: recognizeLegacyCurrencySuffixes ? site?.site.supportedCurrencies : undefined,
        pickupMethodIds: pickupMethodId ? [pickupMethodId] : [],
    };
}
