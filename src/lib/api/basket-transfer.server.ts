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
 * The SCAPI steps that hand a guest basket to a registered shopper: the transfer and the repricing that follows it.
 *
 * These functions take a Shopper Baskets client, not a router context, so every caller can use them: the sign-in
 * flows (`mergeBasket` in `basket.server.ts`, which adds login recovery and the request's basket resource) and the
 * GraphQL `transferBasket` mutation. Failure handling stays with the caller, because each reports it in its own form.
 */
import type { ShopperBasketsV2 } from '@/scapi';
import type { AppClients } from '@/scapi/custom-clients';
import type { SiteContext } from '@salesforce/storefront-next-runtime/site-context';

type Basket = ShopperBasketsV2.schemas['Basket'];
type BasketsClient = AppClients['shopperBasketsV2'];

/** The part of the site context that decides the currency of a basket without one. */
export type BasketCurrencySite = Pick<SiteContext, 'currency'> & { site: Pick<SiteContext['site'], 'defaultCurrency'> };

/**
 * The currency to price a basket in: the basket's own, else the one the request resolved, else the site default.
 */
export function resolveBasketCurrency(basket: Pick<Basket, 'currency'> | undefined, site: BasketCurrencySite): string {
    return basket?.currency || site.currency || site.site.defaultCurrency;
}

/**
 * Moves the guest basket of the token's `usid` to the registered customer the token belongs to. The customer's details
 * are copied onto the basket.
 *
 * @param options.merge - Merge the guest basket into the customer's basket (SCAPI default: false; recommended: true).
 * @param options.overrideExisting - With `merge` false, replace the customer's basket instead of failing with a 409. Sent only when true.
 * @returns The transferred basket, or undefined when neither shopper had one (SCAPI answers 204).
 */
export async function transferGuestBasket(
    client: Pick<BasketsClient, 'transferBasket'>,
    options: { merge: boolean; overrideExisting?: boolean }
): Promise<Basket | undefined> {
    const { data } = await client.transferBasket({
        params: {
            query: {
                merge: options.merge,
                ...(options.overrideExisting && { overrideExisting: true }),
                populateCustomerDetails: true,
            },
        },
    });
    return data;
}

/**
 * Recalculates a basket's totals and promotions for the shopper that now owns it. A transfer alone does not establish
 * the registered shopper's qualification, so this follows it.
 *
 * @param currency - The currency to price in; omit it to keep the basket's existing currency.
 */
export async function recalculateBasket(
    client: Pick<BasketsClient, 'updateBasket'>,
    basketId: string,
    currency?: string
): Promise<Basket> {
    // Updating the currency forces the recalculation (the PWA Kit pattern).
    const body: { currency?: string } = {};
    if (currency) body.currency = currency;
    const { data } = await client.updateBasket({ params: { path: { basketId } }, body });
    return data;
}
