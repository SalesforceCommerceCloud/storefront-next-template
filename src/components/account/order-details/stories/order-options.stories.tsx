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
import { OrderOptions } from '../order-options';

const meta: Meta<typeof OrderOptions> = {
    title: 'Account/Orders/Order Details/Saved Options',
    component: OrderOptions,
    parameters: { layout: 'padded' },
    tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const SavedDisplayText: Story = {
    args: {
        product: { id: 'native-options', options: [{ id: 'Preparation', name: 'Preparation' }] },
        item: {
            optionItems: [{ optionId: 'Preparation', optionValueId: 'sliced', itemText: 'Sliced' }],
        },
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement);
        await expect(canvas.getByText('Preparation:')).toBeVisible();
        await expect(canvas.getByText('Sliced', { exact: true })).toBeVisible();
    },
};

/** Saved native IDs remain readable without current catalog display text. */
export const SavedValueFallback: Story = {
    args: { item: { optionItems: [{ optionId: 'Preparation', optionValueId: 'whole' }] } },
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('whole', { exact: true })).toBeVisible();
    },
};
