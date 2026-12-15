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
import { expect, fn, userEvent, within } from 'storybook/test';
import BasketPaymentRemoval from '@/components/checkout/basket-payment-removal';
import { resourceRoutes } from '@/route-paths';

const meta = {
    title: 'Checkout/Basket Payment Removal',
    component: BasketPaymentRemoval,
    tags: ['autodocs', 'interaction'],
    args: { onRemoved: fn() },
    parameters: {
        docs: {
            description: {
                component:
                    'Explicit native basket-card selection removal. Story actions use doubles and do not establish native payment acceptance.',
            },
        },
        mockRoutes: [
            {
                path: resourceRoutes.basketPaymentSelection,
                action: async ({ request }: { request: Request }) => ({
                    success: true,
                    version: 'a'.repeat(64),
                    removed: (await request.formData()).get('intent') === 'remove',
                }),
            },
        ],
    },
} satisfies Meta<typeof BasketPaymentRemoval>;
export default meta;
type Story = StoryObj<typeof meta>;
export const ReviewSelection: Story = {
    play: async ({ canvasElement, args }) => {
        await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Review payment selection' }));
        const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog');
        await expect(dialog).toHaveAccessibleDescription(/saved cards/i);
        await userEvent.click(await within(dialog).findByRole('button', { name: 'Remove payment selection' }));
        await expect(args.onRemoved).toHaveBeenCalledTimes(1);
    },
};
