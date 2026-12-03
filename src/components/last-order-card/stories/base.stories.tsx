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
import { LastOrderCard } from '../base';
import sharedMeta, { Default as SharedDefault } from './index.stories';

const meta: Meta<typeof LastOrderCard> = {
    ...sharedMeta,
    title: 'Home/Last Order Card/Base Renderer',
    component: LastOrderCard,
    args: { ...sharedMeta.args, ...SharedDefault.args },
};

export default meta;
type Story = StoryObj<typeof meta>;

/** Reuse the order fixture/providers while rendering the shared implementation directly. */
export const Default: Story = {
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByRole('heading', { name: /GN0001842/ })).toBeVisible();
    },
};

export const ReordersDisabled: Story = {
    args: { allowReorders: false },
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).queryByRole('button')).not.toBeInTheDocument();
    },
};
