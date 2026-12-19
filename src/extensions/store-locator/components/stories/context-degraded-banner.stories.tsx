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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { waitForStorybookReady } from '@storybook/test-utils';
import { DegradedNotice } from '@/extensions/store-locator/components/context-degraded-banner';

const meta = {
    title: 'Extensions/Store Locator/Context Degraded Notice',
    component: DegradedNotice,
    tags: ['autodocs'],
    parameters: {
        layout: 'fullscreen',
        docs: {
            description: {
                component:
                    'Shown while store-specific data (prices, promotions, availability) is unavailable and the page renders catalog content only. Retry reloads the page; it never confirms a pending store change.',
            },
        },
    },
} satisfies Meta<typeof DegradedNotice>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Transient: Story = {
    args: { readiness: { status: 'degraded', kind: 'transient' } },
    tags: ['interaction'],
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await expect(canvas.getByRole('region')).toBeVisible();
        await expect(canvas.getByRole('button', { name: /try again|retry/i })).toBeEnabled();
    },
};

export const Conflict: Story = {
    args: { readiness: { status: 'degraded', kind: 'conflict' } },
    tags: ['interaction'],
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        // A rejected configuration cannot be fixed by retrying, so no retry action is offered.
        await expect(within(canvasElement).queryByRole('button')).not.toBeInTheDocument();
    },
};

export const PendingConfirmation: Story = {
    args: {
        readiness: { status: 'degraded', kind: 'pending-confirmation' },
    },
    tags: ['interaction'],
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await expect(canvas.getByRole('region')).toHaveTextContent(/will not confirm/i);
        await expect(canvas.getByRole('button', { name: /try again|retry/i })).toBeEnabled();
    },
};

export const RetryAfterWait: Story = {
    args: { readiness: { status: 'degraded', kind: 'transient', retryAfter: 30 } },
    tags: ['interaction'],
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        await expect(within(canvasElement).getByRole('button')).toHaveAttribute('aria-disabled', 'true');
    },
};
