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
import CheckoutContactDetails from '../contact-details';
import { checkoutStrictA11yParameters } from '@/components/checkout/storybook/checkout-strict-a11y-parameters';

const meta: Meta<typeof CheckoutContactDetails> = {
    title: 'Checkout/Contact Details',
    component: CheckoutContactDetails,
    tags: ['autodocs', 'interaction'],
    parameters: {
        ...checkoutStrictA11yParameters,
        layout: 'padded',
        docs: {
            description: {
                component:
                    'Read-only summary of the saved contact step. The caller supplies already-formatted values and any extra hints as children.',
            },
        },
    },
    argTypes: {
        email: { control: 'text', description: 'Contact email' },
        phone: { control: 'text', description: 'Optional contact phone' },
        children: { control: false, table: { disable: true } },
    },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
    args: { email: 'shopper@example.com', phone: '+1 (415) 555-0100' },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByText('shopper@example.com')).toBeInTheDocument();
        await expect(canvas.getByText('+1 (415) 555-0100')).toBeInTheDocument();
    },
};

export const EmailOnly: Story = {
    args: { email: 'shopper@example.com' },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByText('shopper@example.com')).toBeInTheDocument();
        await expect(canvas.queryByText(/\+1/)).not.toBeInTheDocument();
    },
};

export const WithHint: Story = {
    args: {
        email: 'shopper@example.com',
        phone: '+1 (415) 555-0100',
        children: <p className="text-muted-foreground">Your order updates go to this email.</p>,
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByText('Your order updates go to this email.')).toBeInTheDocument();
    },
};
