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
/** @sfdc-extension-file SFDC_EXT_DELIVERY_SLOTS */
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { mockConfig } from '@/test-utils/config';
import CartSlotBridge from '../cart-slot-bridge';

const meta = {
    title: 'Cart/Cart Slot Bridge',
    component: CartSlotBridge,
    tags: ['autodocs', 'interaction'],
    parameters: { snapshot: false },
    args: { children: () => null },
} satisfies Meta<typeof CartSlotBridge>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The real opt-out gate never constructs a reservation or loads a booking editor. */
export const Disabled: Story = {
    render: () => (
        <ConfigProvider
            config={{
                ...mockConfig,
                deliverySlots: {
                    enabled: false,
                    provider: 'bff',
                    standardWorkTypeGroupName: 'Standard Home Delivery',
                    premiumWorkTypeGroupName: 'Premium Home Delivery',
                    horizonDays: 14,
                    holdDurationMinutes: 30,
                    countdownThresholdMinutes: 5,
                    maxBookingsPerCustomer: 2,
                    mode: 'store',
                },
            }}>
            <CartSlotBridge>
                {(context) => <p>{context ? 'Booking selected' : 'No booking selected'}</p>}
            </CartSlotBridge>
        </ConfigProvider>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByText('No booking selected')).toBeVisible();
        await expect(canvas.queryByRole('dialog')).not.toBeInTheDocument();
        await expect(canvas.queryByRole('button')).not.toBeInTheDocument();
    },
};
