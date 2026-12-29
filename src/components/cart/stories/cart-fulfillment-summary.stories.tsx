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
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { waitForStorybookReady } from '@storybook/test-utils';
import { mockConfig } from '@/test-utils/config';
import CartFulfillmentSummary from '../cart-fulfillment-summary';

const openContext = fn();
const meta = {
    title: 'Cart/Cart Fulfillment Summary',
    component: CartFulfillmentSummary,
    tags: ['autodocs', 'interaction'],
    parameters: { snapshot: false },
    decorators: [
        (Story) => (
            <ConfigProvider
                config={{ ...mockConfig, features: { ...mockConfig.features, deliveryProgress: { enabled: true } } }}>
                <Story />
            </ConfigProvider>
        ),
    ],
    args: {
        basket: {
            basketId: 'story-basket',
            productTotal: 20,
            currency: 'GBP',
            productItems: [{ itemId: 'line', productId: 'sku', quantity: 1, shipmentId: 'delivery' }],
            shipments: [{ shipmentId: 'delivery', shippingMethod: { id: 'standard' } }],
            approachingDiscounts: [
                {
                    type: 'shipping',
                    shipmentId: 'delivery',
                    shippingMethods: [{ id: 'standard' }],
                    discount: { type: 'free' },
                    promotionLink: { promotionId: 'shipping-offer' },
                    conditionThreshold: 50,
                    merchandiseTotal: 20,
                },
            ],
        },
        hasDeliveryItems: true,
        fulfillmentContext: {
            bookedSlot: {
                id: 'story-booked-slot',
                mode: 'delivery',
                startTime: '2030-06-05T10:00:00Z',
                endTime: '2030-06-05T12:00:00Z',
                timeZone: 'Europe/London',
            },
            openContext,
        },
    },
} satisfies Meta<typeof CartFulfillmentSummary>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Delivery: Story = {
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await expect(await canvas.findByRole('progressbar')).toHaveAttribute('value', '40');
        openContext.mockClear();
        await userEvent.click(await canvas.findByRole('button'));
        await expect(openContext).toHaveBeenCalledOnce();
    },
};

export const DeliveryHold: Story = {
    render: (args) => (
        <CartFulfillmentSummary
            {...args}
            fulfillmentContext={{
                ...meta.args.fulfillmentContext,
                bookedSlot: {
                    ...meta.args.fulfillmentContext.bookedSlot,
                    holdExpiresAt: new Date(Date.now() + 84 * 60_000).toISOString(),
                },
            }}
        />
    ),
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        await expect(await within(canvasElement).findByText(/Held for 1 hr \d+ min/)).toBeVisible();
    },
};

export const ShortDeliveryHold: Story = {
    render: (args) => (
        <CartFulfillmentSummary
            {...args}
            fulfillmentContext={{
                ...meta.args.fulfillmentContext,
                bookedSlot: {
                    ...meta.args.fulfillmentContext.bookedSlot,
                    holdExpiresAt: new Date(Date.now() + 26 * 60_000).toISOString(),
                },
            }}
        />
    ),
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        await expect(await within(canvasElement).findByText(/Held for (25|26) mins/)).toBeVisible();
    },
};

export const FreeDeliveryApplied: Story = {
    args: {
        basket: {
            ...meta.args.basket,
            approachingDiscounts: [],
            shipments: [{ shipmentId: 'delivery', shippingMethod: { id: 'standard' }, shippingTotal: 0 }],
            shippingItems: [
                {
                    itemId: 'shipping',
                    shipmentId: 'delivery',
                    priceAdjustments: [
                        {
                            promotionId: 'shipping-offer',
                            custom: false,
                            manual: false,
                            appliedDiscount: { type: 'free' },
                        },
                    ],
                },
            ],
        },
    },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        const progress = await canvas.findByRole('progressbar');
        await expect(progress).toHaveAttribute('value', '1');
        await expect(progress).toHaveAttribute('max', '1');
    },
};

export const Pickup: Story = {
    args: {
        hasDeliveryItems: false,
        fulfillmentContext: {
            ...meta.args.fulfillmentContext,
            bookedSlot: { ...meta.args.fulfillmentContext.bookedSlot, mode: 'pickup' },
        },
    },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await expect(await canvas.findByRole('button')).toBeVisible();
        await expect(canvas.queryByRole('progressbar')).not.toBeInTheDocument();
    },
};

export const NoBookingOrDelivery: Story = {
    args: { fulfillmentContext: undefined, hasDeliveryItems: false },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await expect(canvas.queryByRole('button')).not.toBeInTheDocument();
        await expect(canvas.queryByRole('progressbar')).not.toBeInTheDocument();
    },
};
