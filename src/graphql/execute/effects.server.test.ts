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
import { RouterContextProvider } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { updateAuth } from '@/middlewares/auth.server';
import { destroyBasket, updateBasketResource } from '@/middlewares/basket.server';
import { effectHandlers } from './effects.server';

vi.mock('@/middlewares/auth.server', () => ({ updateAuth: vi.fn() }));
vi.mock('@/middlewares/basket.server', () => ({ destroyBasket: vi.fn(), updateBasketResource: vi.fn() }));

beforeEach(() => vi.clearAllMocks());

describe('effectHandlers', () => {
    test('basket stores the basket in the router context', () => {
        const routerContext = new RouterContextProvider();
        const basket = { basketId: 'b-1' };

        effectHandlers.basket({ routerContext }, basket);

        expect(updateBasketResource).toHaveBeenCalledWith(routerContext, basket);
    });

    test('basketCleared destroys the basket', () => {
        const routerContext = new RouterContextProvider();

        effectHandlers.basketCleared({ routerContext });

        expect(destroyBasket).toHaveBeenCalledWith(routerContext);
    });

    test('auth stores the new tokens', () => {
        const routerContext = new RouterContextProvider();
        const response = { access_token: 'new' } as never;

        effectHandlers.auth({ routerContext }, response);

        expect(updateAuth).toHaveBeenCalledWith(routerContext, response);
    });
});
