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
import type { ShopperBasketsV2 } from '@/scapi';
import { removePaymentInstrumentFromBasket } from '@/lib/api/basket.server';
import { selectPrimaryPaymentInstrumentsToRemove } from '@/lib/payment/payment-utils';

/**
 * Recovery removes only an exact Salesforce Payments instrument.
 */
export async function removePrimaryPaymentInstruments(
    context: Readonly<RouterContextProvider>,
    basket: ShopperBasketsV2.schemas['Basket'],
    options?: { paymentMethodId?: string }
): Promise<ShopperBasketsV2.schemas['Basket']> {
    const basketId = basket.basketId;
    if (!basketId) {
        return basket;
    }

    const toRemove = selectPrimaryPaymentInstrumentsToRemove(basket.paymentInstruments ?? [], options);
    let current = basket;
    for (const instrument of toRemove) {
        current = await removePaymentInstrumentFromBasket(context, basketId, instrument.paymentInstrumentId);
    }
    return current;
}
