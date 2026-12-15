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
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { expect, within } from 'storybook/test';
import { waitForStorybookReady } from '@storybook/test-utils';
import { mockConfig } from '@/test-utils/config';
import DeliveryOptions from '@/components/fulfillment/delivery-options';
import { StoreLocatorStateProvider } from '@/extensions/store-locator/providers/store-locator';

function WholeBasketSelection({ mode, hasSelection = true }: { mode: 'pickup' | 'delivery'; hasSelection?: boolean }) {
    const config = {
        ...mockConfig,
        pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, allowMixedFulfillment: false } },
        features: {
            ...mockConfig.features,
            storeEntry: {
                enabled: true,
                fulfillmentModes: ['pickup', 'delivery'] as ('pickup' | 'delivery')[],
            },
        },
    };
    return (
        <ConfigProvider config={config}>
            <StoreLocatorStateProvider
                selectedStoreInfo={
                    hasSelection
                        ? {
                              id: 'store-a',
                              name: 'St. Petersburg Central',
                              inventoryId: 'inventory-a',
                              fulfillmentMode: mode,
                          }
                        : null
                }>
                <DeliveryOptions product={{ id: 'product-1' }} quantity={1} />
            </StoreLocatorStateProvider>
        </ConfigProvider>
    );
}
const meta = {
    title: 'Fulfillment/Whole Basket Selection',
    component: WholeBasketSelection,
    args: { mode: 'pickup', hasSelection: true },
    tags: ['autodocs'],
    parameters: { layout: 'padded' },
} satisfies Meta<typeof WholeBasketSelection>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Collection: Story = {
    tags: ['interaction'],
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await expect(canvas.queryByRole('radio')).not.toBeInTheDocument();
        await expect(canvas.getByRole('region', { name: 'Shopping store' })).toHaveTextContent(
            'St. Petersburg Central'
        );
        await expect(canvas.getByRole('button', { name: /Change shopping store/ })).toHaveAttribute(
            'aria-haspopup',
            'dialog'
        );
    },
};
export const Delivery: Story = { args: { mode: 'delivery' } };
export const ChooseStore: Story = { args: { hasSelection: false } };
