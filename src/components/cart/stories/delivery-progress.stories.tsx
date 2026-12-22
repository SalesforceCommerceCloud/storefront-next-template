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
import { waitForStorybookReady } from '@storybook/test-utils';
import DeliveryProgress from '../delivery-progress';

const meta = {
    title: 'Cart/Delivery Progress',
    component: DeliveryProgress,
    tags: ['autodocs', 'interaction', 'cart-fulfillment'],
    parameters: {
        layout: 'padded',
        docs: {
            description: {
                component:
                    'Displays a native basket amount against the merchant delivery threshold in the same currency. An omitted threshold hides the component.',
            },
        },
    },
    argTypes: {
        amount: { control: 'number', description: 'Native merchandise amount.' },
        threshold: { control: 'number', description: 'Merchant amount required for free delivery.' },
        currency: { control: 'select', options: ['GBP', 'USD', 'JPY'], description: 'Currency of both amounts.' },
        locale: { control: 'select', options: ['en-GB', 'en-US', 'ja-JP'], description: 'Money display locale.' },
        labels: { table: { disable: true } },
        className: { table: { disable: true } },
    },
    args: {
        amount: 20,
        threshold: 50,
        currency: 'GBP',
        locale: 'en-GB',
        labels: {
            remaining: (amount: string) => `Add ${amount} for free delivery`,
            threshold: (amount: string) => `Free delivery from ${amount}`,
            success: 'You have free delivery',
            progress: 'Progress towards free delivery',
        },
    },
} satisfies Meta<typeof DeliveryProgress>;
export default meta;
type Story = StoryObj<typeof meta>;

export const BelowThreshold: Story = {
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await expect(canvas.getByRole('progressbar')).toHaveAttribute('value', '40');
        await expect(canvas.getByRole('status')).toHaveTextContent('Add £30.00 for free delivery');
    },
};
export const AtThreshold: Story = {
    args: { amount: 50 },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        await expect(within(canvasElement).getByRole('status')).toHaveTextContent('You have free delivery');
    },
};
export const AboveThreshold: Story = {
    args: { amount: 75 },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        await expect(within(canvasElement).getByRole('progressbar')).toHaveAttribute('value', '100');
    },
};
export const Disabled: Story = {
    args: { threshold: undefined },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        await expect(within(canvasElement).queryByRole('progressbar')).not.toBeInTheDocument();
    },
};

/** Compact treatment used by vertically configured storefronts. */
export const CompactBelowThreshold: Story = {
    args: {
        presentation: 'compact',
        labels: {
            remaining: (amount: string) => `${amount} to free delivery`,
            threshold: (amount: string) => `Free from ${amount}`,
            success: 'Free delivery',
            progress: 'Progress towards free delivery',
        },
    },
};
