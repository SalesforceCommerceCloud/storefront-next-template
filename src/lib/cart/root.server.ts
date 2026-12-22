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
import type { MiddlewareFunction, RouterContextProvider } from 'react-router';
import createBasketMiddleware, { basketResourceContext } from '@/middlewares/basket.server';
import type { BasketSnapshot } from '@/lib/basket/cookie';
import { shopperConfigurationsLoaderMiddleware } from '@/middlewares/shopper-configurations-loader.server';

/** Register after site resolution, before any lazy preference reads. */
export const rootCommercePreferenceMiddlewares: MiddlewareFunction<Response>[] = [
    shopperConfigurationsLoaderMiddleware,
];

/** Register after authentication, shopper context and optional store selection. */
export const rootCommerceMiddlewares: MiddlewareFunction<Response>[] = [createBasketMiddleware()];

export type RootCommerceLoaderData = { basketSnapshot: BasketSnapshot | null };

/** Seed the client from existing request state without loading or creating a basket. */
export function loadRootCommerceData(context: Readonly<RouterContextProvider>): RootCommerceLoaderData {
    return { basketSnapshot: context.get(basketResourceContext)?.snapshot ?? null };
}
