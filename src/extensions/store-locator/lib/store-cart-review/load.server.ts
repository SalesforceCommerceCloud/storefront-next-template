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
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import type { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { StoreSelectionError } from '@/extensions/store-locator/lib/store-selection-error';
import { assessCurrentStoreCart } from '@/extensions/store-locator/lib/store-cart-review/service.server';
import { isStoreCartReviewEnabled } from '@/extensions/store-locator/lib/store-cart-review/config';
import type { CartReviewResponse } from '@/extensions/store-locator/providers/cart-review-context';

/** Initial cart review is server-loaded; uncertainty blocks checkout without hiding retained items. */
export async function loadStoreCartReview(
    context: Readonly<RouterContextProvider>,
    signal?: AbortSignal
): Promise<CartReviewResponse | undefined> {
    if (!isStoreCartReviewEnabled(getConfig(context), context.get(siteContext)?.currency)) return undefined;
    try {
        return { success: true, assessment: await assessCurrentStoreCart(context, signal) };
    } catch (error) {
        if (error instanceof Response || (error instanceof Error && error.name === 'AuthTokenInvalidError'))
            throw error;
        return {
            success: false,
            code:
                error instanceof StoreCartError || error instanceof StoreSelectionError
                    ? error.code
                    : 'STORE_CART_UNVERIFIED',
        };
    }
}
