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
import { createContext, useContext } from 'react';
import type { ShopperBasketsV2 } from '@/scapi';
type Basket = ShopperBasketsV2.schemas['Basket'];
type Result = { success?: boolean; basket?: Basket };
/** Native lastModified is an ISO timestamp. Keep the view locked until it catches up or becomes newer. */
export function isCartSwapRefreshPending(result: Result | undefined, basket: Basket | null | undefined): boolean {
    if (
        !result?.success ||
        !result.basket?.basketId ||
        result.basket.basketId !== basket?.basketId ||
        !result.basket.lastModified ||
        !basket.lastModified
    )
        return false;
    const updated = Date.parse(result.basket.lastModified);
    const presented = Date.parse(basket.lastModified);
    // Unknown revision formats cannot establish that the view has caught up.
    return Number.isFinite(updated) && Number.isFinite(presented)
        ? updated > presented
        : result.basket.lastModified !== basket.lastModified;
}
export const CartSwapContext = createContext(false);
export function useCartSwapPending(): boolean {
    return useContext(CartSwapContext);
}
