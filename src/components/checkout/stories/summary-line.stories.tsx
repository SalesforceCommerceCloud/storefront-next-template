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
import { expect, within } from 'storybook/test';
import CheckoutSummaryLine from '../summary-line';
import { checkoutStrictA11yParameters } from '@/components/checkout/storybook/checkout-strict-a11y-parameters';

const meta: Meta<typeof CheckoutSummaryLine> = {
    title: 'Checkout/Summary Line',
    component: CheckoutSummaryLine,
    tags: ['autodocs', 'interaction'],
    parameters: {
        ...checkoutStrictA11yParameters,
        layout: 'padded',
        docs: {
            description: {
                component:
                    'One label and amount pair for an order summary description list. The caller supplies already-formatted amounts; `total` makes the row bold.',
            },
        },
    },
    argTypes: {
        label: { control: 'text', description: 'Row label' },
        amount: { control: 'text', description: 'Already-formatted amount' },
        total: { control: 'boolean', description: 'Bold total row' },
    },
    decorators: [
        (Story) => (
            <dl className="grid max-w-sm grid-cols-2 gap-y-2 text-sm">
                <Story />
            </dl>
        ),
    ],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
    args: { label: 'Subtotal', amount: '$42.00' },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByText('Subtotal').tagName).toBe('DT');
        await expect(canvas.getByText('$42.00').tagName).toBe('DD');
    },
};

export const Total: Story = {
    args: { label: 'Order total', amount: '$47.99', total: true },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByText('Order total')).toHaveClass('font-bold');
        await expect(canvas.getByText('$47.99')).toHaveClass('font-bold');
    },
};

export const SummaryList: Story = {
    render: () => (
        <>
            <CheckoutSummaryLine label="Subtotal" amount="$42.00" />
            <CheckoutSummaryLine label="Shipping" amount="$5.99" />
            <CheckoutSummaryLine label="Tax" amount="$0.00" />
            <CheckoutSummaryLine label="Order total" amount="$47.99" total />
        </>
    ),
    play: async ({ canvasElement }) => {
        await expect(canvasElement.querySelectorAll('dt')).toHaveLength(4);
    },
};
