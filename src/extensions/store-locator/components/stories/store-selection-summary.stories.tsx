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
import StoreSelectionSummary from '../store-selection-summary';
import { StoreLocatorContext } from '@/extensions/store-locator/providers/context';
import { createStoreLocatorStore } from '@/extensions/store-locator/stores/store-locator-store';
const store = createStoreLocatorStore();
const meta = {
    title: 'Extensions/Store Locator/Store Selection Summary',
    component: StoreSelectionSummary,
    tags: ['store-switch-regression', 'interaction'],
    args: {},
} satisfies Meta<typeof StoreSelectionSummary>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Selected: Story = {
    decorators: [
        (Story) => (
            <StoreLocatorContext.Provider value={store}>
                <Story />
            </StoreLocatorContext.Provider>
        ),
    ],
    args: {
        selection: { id: 'story-store', name: 'Story store', inventoryId: 'story-stock', fulfillmentMode: 'pickup' },
        entry: { enabled: true, fulfillmentModes: ['pickup', 'delivery'] },
    },
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('Story store')).toBeVisible();
    },
};
