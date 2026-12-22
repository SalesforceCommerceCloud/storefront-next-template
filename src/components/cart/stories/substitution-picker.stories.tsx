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
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within, fn, userEvent } from 'storybook/test';
import SubstitutionPicker from '@/components/cart/substitution-picker';

const meta = {
    title: 'Cart/Substitution Picker',
    component: SubstitutionPicker,
    tags: ['store-switch-regression', 'interaction'],
    args: {
        basket: { basketId: 'story-basket', lastModified: 'story-v1', currency: 'GBP' },
        product: { itemId: 'line', productId: 'original', quantity: 1 },
        onClose: fn(),
        onApply: fn(),
        onRetry: fn(),
        loading: false,
        response: {
            success: true,
            choices: {
                basketId: 'story-basket',
                basketLastModified: 'story-v1',
                itemId: 'line',
                productId: 'original',
                quantity: 1,
                categoryId: 'category',
                currency: 'GBP',
                storeId: 'store',
                storeName: 'Story store',
                products: [{ productId: 'replacement', name: 'Replacement product', unitPrice: 2.5 }],
            },
        },
    },
    parameters: {
        docs: {
            description: {
                component:
                    'Presentation data is explicitly doubled. No native basket or stock acceptance is established.',
            },
        },
    },
} satisfies Meta<typeof SubstitutionPicker>;
export default meta;
type Story = StoryObj<typeof meta>;
export const SameCategoryChoice: Story = {
    play: async ({ canvasElement, args }) => {
        const page = within(canvasElement);
        await userEvent.click(await page.findByRole('button', { name: 'Swap for Replacement product' }));
        await expect(args.onApply).toHaveBeenCalledWith(meta.args.response.choices, 'replacement');
    },
};
