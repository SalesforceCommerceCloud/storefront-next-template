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
 * How a storefront applies the effects of an operation to its own request: the basket resource and cookie, and
 * the SLAS tokens. A local operation applies them as its resolvers cause them; the remote `execute` applies the ones a
 * BFF deployment sends back.
 *
 * This object is the source of the effects' names and payload types: `src/graphql/generated/effect-types.ts` is
 * generated from it (`pnpm graphql:generate`), so every handler declares the type of its payload and no other module
 * needs to list the effects.
 */
import type { RouterContextProvider } from 'react-router';
import type { EffectHandlers } from '@salesforce/storefront-next-runtime/graphql';
import type { GraphqlEffects } from '@/graphql/generated/effect-types';
import { updateAuth } from '@/middlewares/auth.server';
import { destroyBasket, updateBasketResource } from '@/middlewares/basket.server';
import type { AuthResponse, ShopperBasketsV2 } from '@/scapi';

export const effectHandlers = {
    /** The shopper signed in again; the storefront stores the new SLAS tokens. */
    auth: ({ routerContext }, response: AuthResponse) => updateAuth(routerContext, response),
    /** The operation created or changed the basket; the storefront stores the full basket. */
    basket: ({ routerContext }, basket: ShopperBasketsV2.schemas['Basket']) =>
        updateBasketResource(routerContext, basket),
    /** The basket is gone (for example it became an order). */
    basketCleared: ({ routerContext }) => destroyBasket(routerContext),
} satisfies EffectHandlers<GraphqlEffects, { routerContext: Readonly<RouterContextProvider> }>;
