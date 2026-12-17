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
import SharePreviewBanner from '../index';

const meta: Meta<typeof SharePreviewBanner> = {
    title: 'Core/Share Preview Banner',
    component: SharePreviewBanner,
    parameters: {
        mockRoutes: [
            {
                path: '/action/exit-share-preview',
                action: () => Response.json({ success: true }),
            },
        ],
    },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
    args: {
        expiry: Math.floor(Date.now() / 1000) + 3 * 24 * 60 * 60,
    },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        const banner = canvas.getByTestId('share-preview-banner');
        await expect(banner).toBeInTheDocument();
        await expect(canvas.getByRole('button', { name: /reset context/i })).toBeInTheDocument();
    },
};

export const WithoutExpiry: Story = {
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await expect(canvas.getByTestId('share-preview-banner')).toBeInTheDocument();
        await expect(canvas.getByText(/you are viewing a custom preview/i)).toBeInTheDocument();
    },
};
