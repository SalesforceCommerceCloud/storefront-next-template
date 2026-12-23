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
import { SiteProvider } from '@salesforce/storefront-next-runtime/site-context';
import { expect, within } from 'storybook/test';
import { waitForStorybookReady } from '@storybook/test-utils';
import ProductTile from '@/components/product-tile';
import DynamicImageProvider from '@/providers/dynamic-image';
import { mockConfig, mockLocale, mockSiteObject } from '@/test-utils/config';
import type { BadgeDetail } from '@/types/config';
import { ProductTileProvider } from '../context';
import { mockProductSearchItem } from '../../__mocks__/product-search-hit-data';

// Mirrors the catalog-backed badge list in `verticals/grocery/config.server.ts`.
const groceryBadges: BadgeDetail[] = [
    { propertyName: 'c_onOffer', source: 'promotion', label: 'On Offer', color: 'red', priority: 90 },
    { propertyName: 'c_localInventoryLow', source: 'inventory', label: 'Low Stock', color: 'orange', priority: 80 },
    { propertyName: 'c_storageType', value: 'frozen', label: 'Frozen', color: 'blue', priority: 70 },
    { propertyName: 'c_storageType', value: 'fresh', label: 'Fresh', color: 'green', priority: 60 },
    { propertyName: 'c_isOrganic', label: 'Organic', color: 'green', priority: 50 },
    { propertyName: 'c_isGlutenFree', label: 'Gluten-Free', color: 'yellow', priority: 40 },
    { propertyName: 'c_isVegan', label: 'Vegan', color: 'purple', priority: 30 },
];

const groceryConfig = {
    ...mockConfig,
    global: { ...mockConfig.global, badges: groceryBadges },
};

function withHit(extra: Record<string, unknown>, hit: Record<string, unknown> = {}) {
    return {
        ...mockProductSearchItem,
        // The shared fixture carries promotions; clear them so only the case under test applies.
        productPromotions: undefined,
        ...hit,
        representedProduct: { ...mockProductSearchItem.representedProduct, ...extra },
    } as typeof mockProductSearchItem;
}

const meta: Meta<typeof ProductTile> = {
    title: 'Products/Product Tile/Grocery Badges',
    component: ProductTile,
    tags: ['interaction'],
    parameters: {
        layout: 'centered',
        docs: {
            description: {
                component:
                    'Catalog-backed Grocery badges. Tiles show at most 2, highest `priority` first. ' +
                    'Missing catalog data renders no badge.',
            },
        },
    },
    decorators: [
        (Story) => (
            <ConfigProvider config={groceryConfig}>
                <SiteProvider
                    site={mockSiteObject}
                    locale={mockLocale}
                    language={mockSiteObject.defaultLocale}
                    currency={mockSiteObject.defaultCurrency}>
                    <DynamicImageProvider value={{ widths: ['50vw', '50vw', '15vw'] }}>
                        <ProductTileProvider>
                            <div className="w-48">
                                <Story />
                            </div>
                        </ProductTileProvider>
                    </DynamicImageProvider>
                </SiteProvider>
            </ConfigProvider>
        ),
    ],
};

export default meta;
type Story = StoryObj<typeof ProductTile>;

async function badgeLabels(canvasElement: HTMLElement) {
    await waitForStorybookReady(canvasElement);
    return Array.from(canvasElement.querySelectorAll('.product-image [data-slot="badge"]')).map((el) => el.textContent);
}

/** Two enum/boolean attributes match: both show, ordered by priority (Fresh 60, Organic 50). */
export const EnumAndBoolean: Story = {
    args: { product: withHit({ c_storageType: 'fresh', c_isOrganic: true }) },
    play: async ({ canvasElement }) => {
        await expect(await badgeLabels(canvasElement)).toEqual(['Fresh', 'Organic']);
    },
};

/** Five badges match: the tile caps at two, highest priority first (On Offer, Low Stock). */
export const CappedAtTwoByPriority: Story = {
    args: {
        product: withHit(
            { c_storageType: 'frozen', c_isOrganic: true, c_isVegan: true },
            // `c_localInventoryLow` is set on the hit itself by the server-side inventory pass.
            { c_localInventoryLow: true, productPromotions: [{ promotionId: 'promo-1', calloutMsg: 'Save 20%' }] }
        ),
    },
    play: async ({ canvasElement }) => {
        await expect(await badgeLabels(canvasElement)).toEqual(['On Offer', 'Low Stock']);
    },
};

/** Dietary claims are never inferred: with no catalog data the tile has no badges. */
export const NoCatalogData: Story = {
    args: { product: withHit({}) },
    play: async ({ canvasElement }) => {
        await expect(await badgeLabels(canvasElement)).toEqual([]);
        await expect(within(canvasElement).queryByText('Vegan')).not.toBeInTheDocument();
    },
};
