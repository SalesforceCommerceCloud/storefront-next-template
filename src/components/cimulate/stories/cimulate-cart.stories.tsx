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

import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { waitForStorybookReady } from '@storybook/test-utils';
import { Button } from '@/components/ui/button';
import { CART_ACTION_EVENT, mapBasketToWidgetCart, type WidgetCartResult } from '@/lib/cimulate/cart';
import { resourceRoutes } from '@/route-paths';
import { CimulateCart } from '../cimulate-cart';

const basket = {
    basketId: 'storybook-basket',
    productItems: [{ itemId: 'line', productId: 'shirt', productName: 'Linen shirt', quantity: 2 }],
};

function CartPreview() {
    const [result, respond] = useState<WidgetCartResult>();
    return (
        <>
            <CimulateCart />
            <Button
                onClick={() =>
                    window.dispatchEvent(new CustomEvent(CART_ACTION_EVENT, { detail: { action: 'get', respond } }))
                }>
                View Cart
            </Button>
            <div role="status">
                {result?.ok
                    ? result.cart.items.map((item) => (
                          <p key={item.itemId}>
                              {item.name} × {item.quantity}
                          </p>
                      ))
                    : result?.error}
            </div>
        </>
    );
}

const meta = {
    title: 'Cart/Shopper Agent/Direct Cart',
    component: CimulateCart,
    tags: ['interaction'],
    beforeEach() {
        const originalFetch = window.fetch;
        window.fetch = (input, init) => {
            const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
            if (url.pathname !== resourceRoutes.cimulateCart || init?.method !== 'POST')
                return originalFetch(input, init);
            return Promise.resolve(
                Response.json({
                    ok: true,
                    state: {
                        session: 'story',
                        recoveryKey: 'story-shopper',
                        basket,
                        cart: mapBasketToWidgetCart(basket, '/checkout'),
                    },
                })
            );
        };
        return () => {
            window.fetch = originalFetch;
        };
    },
    render: () => <CartPreview />,
} satisfies Meta<typeof CimulateCart>;

export default meta;

export const ViewCart: StoryObj<typeof meta> = {
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await userEvent.click(canvas.getByRole('button', { name: 'View Cart' }));
        await expect(await canvas.findByText('Linen shirt × 2')).toBeVisible();
    },
};
