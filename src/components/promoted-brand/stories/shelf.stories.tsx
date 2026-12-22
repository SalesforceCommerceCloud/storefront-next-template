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
import DynamicImageProvider from '@/providers/dynamic-image';
import { mockStandardProductHit } from '../../__mocks__/product-search-hit-data';
import { PromotedBrandShelf, type BrandCreative } from '../shelf';

const products = Array(5)
    .fill(mockStandardProductHit)
    .map((p, i) => ({ ...p, productId: `${p.productId}-${i}` }));

const creative: BrandCreative = {
    src: 'https://via.placeholder.com/820x520',
    alt: 'Harbor Fizz. Sparkling refreshment.',
    href: '/c/harbor-fizz',
    brand: 'Harbor Fizz',
    tagline: 'Sparkling refreshment.',
};

const meta: Meta<typeof PromotedBrandShelf> = {
    title: 'Layout/Promoted Brand/Shelf',
    component: PromotedBrandShelf,
    tags: ['autodocs', 'interaction'],
    parameters: {
        layout: 'fullscreen',
    },
    decorators: [
        (Story: React.ComponentType) => (
            <DynamicImageProvider value={{ widths: ['100vw', '100vw', '45vw'] }}>
                <div className="p-4">
                    <Story />
                </div>
            </DynamicImageProvider>
        ),
    ],
};

export default meta;
type Story = StoryObj<typeof PromotedBrandShelf>;

export const Default: Story = {
    args: {
        creative,
        hits: products,
    },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        // Brand name appears in both the tagline overlay and the shelf header row
        await expect(canvas.getAllByText('Harbor Fizz')).toHaveLength(2);
    },
};

export const WithoutTagline: Story = {
    args: {
        creative: { ...creative, tagline: undefined },
        hits: products,
    },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await expect(canvas.getByText('Harbor Fizz')).toBeInTheDocument();
    },
};

export const EmptyHits: Story = {
    args: {
        creative,
        hits: [],
    },
    parameters: {
        docs: {
            description: {
                story: 'Shelf renders nothing when no products are available for the brand category.',
            },
        },
    },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        await expect(canvasElement.querySelector('[data-slot="promoted-brand"]')).not.toBeInTheDocument();
    },
};
