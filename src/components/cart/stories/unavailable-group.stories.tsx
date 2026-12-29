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
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { mockConfig } from '@/test-utils/config';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import UnavailableGroup from '@/components/cart/unavailable-group';
import { RemoveItemButtonWithConfirmation } from '@/components/buttons/remove-item-button-with-confirmation';

const line = { itemId: 'line', productId: 'shirt-blue-m', productName: 'Original shirt', quantity: 1 };
const product = {
    ...line,
    id: line.productId,
    type: { variant: true },
    inventory: { id: 'site', orderable: false, stockLevel: 0, ats: 0 },
    imageGroups: [{ viewType: 'small', images: [{ link: '/images/content-placeholder.svg', alt: '' }] }],
};
const meta = {
    title: 'Cart/Unavailable Group',
    component: UnavailableGroup,
    tags: ['interaction', 'story7-substitutes'],
    decorators: [
        (Story) => (
            <ConfigProvider
                config={{
                    ...mockConfig,
                    pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, enableSubstitutions: true } },
                }}>
                <Story />
            </ConfigProvider>
        ),
    ],
    args: {
        basket: { basketId: 'story-cart', lastModified: 'v1', currency: 'USD', productItems: [line] },
        products: [product],
        unavailableIds: new Set(['line']),
        renderRemove: (item) => <RemoveItemButtonWithConfirmation itemId={String(item.itemId)} />,
    },
} satisfies Meta<typeof UnavailableGroup>;
export default meta;
type Story = StoryObj<typeof meta>;
export const KnownShortage: Story = {
    play: async ({ canvasElement }) => {
        const region = within(canvasElement).getByRole('region');
        await expect(within(region).getByText('Original shirt')).toBeVisible();
        await expect(await within(region).findByRole('button', { name: /for Original shirt$/ })).toBeEnabled();
        await expect(within(region).getByRole('button', { name: 'Remove' })).toBeEnabled();
    },
};
export const MultipleShortages: Story = {
    args: {
        basket: {
            basketId: 'story-cart',
            lastModified: 'v1',
            currency: 'USD',
            productItems: [line, { ...line, itemId: 'line-2', productId: 'shirt-red-m', productName: 'Red shirt' }],
        },
        products: [
            product,
            { ...product, itemId: 'line-2', productId: 'shirt-red-m', id: 'shirt-red-m', productName: 'Red shirt' },
        ],
        unavailableIds: new Set(['line', 'line-2']),
    },
    play: async ({ canvasElement }) => {
        const region = within(canvasElement).getByRole('region');
        await expect(within(region).getByText('Original shirt')).toBeVisible();
        await expect(within(region).getByText('Red shirt')).toBeVisible();
        await expect(within(region).getAllByRole('button', { name: 'Remove' })).toHaveLength(2);
    },
};
export const NoShortage: Story = {
    args: { unavailableIds: new Set() },
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).queryByRole('region')).not.toBeInTheDocument();
    },
};
