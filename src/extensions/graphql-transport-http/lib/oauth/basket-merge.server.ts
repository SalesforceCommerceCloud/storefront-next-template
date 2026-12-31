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
import { mergeBasket } from '@/lib/api/basket.server';
import type { ShopperBasketsV2 } from '@/scapi';

/** Merchant-customizable basket handoff after the OAuth guest identity is validated. */
export async function mergeOAuthBasket(
    context: Readonly<RouterContextProvider>
): Promise<ShopperBasketsV2.schemas['Basket'] | undefined> {
    return mergeBasket(context);
}
