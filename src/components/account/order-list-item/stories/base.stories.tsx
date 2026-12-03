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
import { OrderListItem } from '../base';
import sharedMeta from './index.stories';

const meta: Meta<typeof OrderListItem> = {
    ...sharedMeta,
    title: 'Account/Orders/Order List Item/Base Renderer',
    component: OrderListItem,
};

export default meta;
type Story = StoryObj<typeof meta>;

/** Exercise the shared renderer directly, before vertical count or total-label wrappers. */
export const Default: Story = {
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('#ORD-2024-001')).toBeVisible();
    },
};

export const ContextualTotal: Story = {
    args: { totalLabel: 'Estimated' },
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('Estimated', { exact: true })).toBeVisible();
    },
};
