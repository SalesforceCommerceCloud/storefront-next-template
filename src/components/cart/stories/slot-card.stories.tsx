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
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { waitForStorybookReady } from '@storybook/test-utils';
import SlotCard, { type CartBookedSlot } from '../slot-card';

const slot: CartBookedSlot = {
    id: 'sample-booked-slot',
    mode: 'delivery',
    startTime: '2030-06-05T10:00:00Z',
    endTime: '2030-06-05T12:00:00Z',
    timeZone: 'Europe/London',
};
const meta = {
    title: 'Cart/Slot Card',
    component: SlotCard,
    tags: ['autodocs', 'interaction', 'cart-fulfillment'],
    parameters: {
        layout: 'padded',
        docs: {
            description: {
                component:
                    'Summarizes an existing fulfillment booking and opens its context dialog. A hold countdown appears only when its owner supplies an expiry.',
            },
        },
    },
    argTypes: {
        locale: { control: 'select', options: ['en-GB', 'en-US'], description: 'Date and time display locale.' },
        slot: { table: { disable: true } },
        labels: { table: { disable: true } },
        onOpenContext: { table: { disable: true } },
        className: { table: { disable: true } },
    },
    args: {
        slot,
        locale: 'en-GB',
        onOpenContext: fn(),
        labels: {
            delivery: 'Delivery',
            pickup: 'Collection',
            change: 'Change',
            rebook: 'Rebook',
            expired: 'Your slot hold has expired',
            held: (minutes: number, seconds: number) => `Held for ${minutes} min ${seconds} sec`,
        },
    },
} satisfies Meta<typeof SlotCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Booked: Story = {
    play: async ({ canvasElement, args }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        const button = canvas.getByRole('button', { name: /Delivery.*Wednesday.*5 June.*11:00.*13:00.*Change/ });
        await userEvent.click(button);
        await expect(args.onOpenContext).toHaveBeenCalledOnce();
        await userEvent.keyboard('{Enter}');
        await expect(args.onOpenContext).toHaveBeenCalledTimes(2);
    },
};
export const Countdown: Story = {
    render: (args) => (
        <SlotCard {...args} slot={{ ...slot, holdExpiresAt: new Date(Date.now() + 600_000).toISOString() }} />
    ),
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        await expect(await within(canvasElement).findByText(/Held for/)).toBeVisible();
    },
};
export const Expired: Story = {
    args: { slot: { ...slot, holdExpiresAt: '2000-01-01T00:00:00Z' } },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        await expect(await within(canvasElement).findByRole('button', { name: /Rebook/ })).toHaveAttribute(
            'data-state',
            'expired'
        );
        await expect(within(canvasElement).getByRole('status')).toHaveTextContent('Your slot hold has expired');
    },
};
export const NoSlot: Story = {
    args: { slot: null },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        await waitFor(() => expect(within(canvasElement).queryByRole('button')).not.toBeInTheDocument());
    },
};
export const Collection: Story = { args: { slot: { ...slot, mode: 'pickup' } } };

/** Compact treatment used by vertically configured storefronts. */
export const CompactBooked: Story = { args: { presentation: 'compact' } };
