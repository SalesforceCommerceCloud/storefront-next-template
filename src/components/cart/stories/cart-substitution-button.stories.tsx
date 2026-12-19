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
import type { PropsWithChildren } from 'react';
import { ConfigProvider, useConfig } from '@salesforce/storefront-next-runtime/config';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within, userEvent, waitFor } from 'storybook/test';
import CartSubstitutionButton from '@/components/cart/cart-substitution-button';
function SubstitutionPolicy({ children }: PropsWithChildren) {
    const config = useConfig();
    return (
        <ConfigProvider
            config={{
                ...config,
                pages: { ...config.pages, cart: { ...config.pages.cart, enableSubstitutions: true } },
            }}>
            {children}
        </ConfigProvider>
    );
}
const product = {
    itemId: 'line',
    productId: 'apple',
    id: 'apple',
    productName: 'Apples',
    quantity: 2,
    type: { item: true },
    inventory: { id: 'site', orderable: false, stockLevel: 0, ats: 0 },
};
const basket = { basketId: 'cart', lastModified: 'v1', currency: 'GBP', productItems: [product] };
const meta = {
    title: 'Cart/Same Category Substitutes',
    component: CartSubstitutionButton,
    tags: ['interaction', 'story7-substitutes'],
    args: { basket, product },
    decorators: [
        (Story) => (
            <SubstitutionPolicy>
                <main className="p-6">
                    <p>Presentation fixture only. The normal cart calls the live same-category endpoint.</p>
                    <Story />
                </main>
            </SubstitutionPolicy>
        ),
    ],
    parameters: {
        mockRoutes: [
            {
                path: '/resource/cart-substitutes',
                loader: () => ({
                    success: true,
                    choices: {
                        basketId: 'cart',
                        basketLastModified: 'v1',
                        itemId: 'line',
                        productId: 'apple',
                        quantity: 2,
                        categoryId: 'fruit',
                        currency: 'GBP',
                        storeId: 'B',
                        products: [
                            { productId: 'pear', name: 'Fresh pears', unitPrice: 3.75 },
                            { productId: 'orange', name: 'Oranges', unitPrice: 2.25 },
                        ],
                    },
                }),
            },
        ],
    },
} satisfies Meta<typeof CartSubstitutionButton>;
export default meta;
type Story = StoryObj<typeof meta>;
export const CategorySelection: Story = {
    play: async ({ canvasElement }) => {
        const page = within(canvasElement);
        await userEvent.click(page.getByRole('button', { name: /for Apples$/ }));
        const body = within(document.body),
            dialog = await body.findByRole('dialog');
        await expect(await within(dialog).findByRole('button', { name: 'Swap for Fresh pears' })).toBeEnabled();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(dialog).not.toBeInTheDocument());
        await expect(page.getByRole('button', { name: /for Apples$/ })).toBeVisible();
    },
};
