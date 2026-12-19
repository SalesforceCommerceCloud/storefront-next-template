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
import { expect, userEvent, within } from 'storybook/test';
import { waitForStorybookReady } from '@storybook/test-utils';
import BaseCartContent from '../base-cart-content';
import { basketWithOneItem, inBasketProductDetails } from '@/components/__mocks__/basket-with-dress';
import { SiteProvider } from '@salesforce/storefront-next-runtime/site-context';
import { mockLocale, mockSiteObject } from '@/test-utils/config';
// @sfdc-extension-line SFDC_EXT_BOPIS
import PickupProvider from '@/extensions/bopis/context/pickup-context';

// Complete the shared fixture's unquoted shipping/tax fields without changing its accepted order total.
const basket = { ...basketWithOneItem, shippingTotal: 0, taxTotal: 1.89 };
const productsByItemId = Object.fromEntries(
    (basket.productItems ?? []).flatMap((item) => {
        const product = inBasketProductDetails.data?.find((candidate) => candidate.id === item.productId);
        return product && item.itemId ? [[item.itemId, { ...product, imageGroups: [] }]] : [];
    })
);
const productsById = Object.fromEntries(Object.values(productsByItemId).map((product) => [product.id, product]));
const noBonusProducts = Promise.resolve({});

const meta = {
    title: 'Cart/Retained Base Cart Content',
    component: BaseCartContent,
    tags: ['autodocs', 'interaction'],
    parameters: {
        layout: 'fullscreen',
        miniCartData: { basket, productsById },
        scapiMock: { data: Object.values(productsByItemId) },
        docs: {
            description: {
                component:
                    'Mounts the retained canonical CartContent implementation itself. The public cart layout stories use an inline composition; this story covers the real orchestration, item controls and empty-basket branch.',
            },
        },
    },
    decorators: [
        (Story, { args }) => (
            <SiteProvider
                site={mockSiteObject}
                locale={mockLocale}
                language={mockSiteObject.defaultLocale}
                currency={args.basket?.currency ?? 'GBP'}>
                {/* @sfdc-extension-line SFDC_EXT_BOPIS */}
                <PickupProvider basket={args.basket}>
                    <Story />
                    {/* @sfdc-extension-line SFDC_EXT_BOPIS */}
                </PickupProvider>
            </SiteProvider>
        ),
    ],
    args: { basket, productsByItemId, bonusProductsById: {}, ruleBasedBonusProductsPromise: noBonusProducts },
} satisfies Meta<typeof BaseCartContent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WithItems: Story = {
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await expect(canvas.getByRole('heading', { level: 1 })).toHaveTextContent('1');
        await expect(await canvas.findByText('Button Front Jacket')).toBeVisible();
        // The real cart lazy-loads this action. Settle its Suspense boundary before checking or snapshotting the line.
        await expect(await canvas.findByRole('button', { name: 'Add to Wishlist' })).toBeVisible();
        const gift = canvas.getByRole('checkbox', { name: 'This is a gift.' });
        await expect(gift).not.toBeChecked();
        await userEvent.click(gift);
        await expect(gift).toBeChecked();
        await userEvent.click(gift);
        await expect(gift).not.toBeChecked();
    },
};
export const Empty: Story = {
    args: { basket: undefined, productsByItemId: {} },
    parameters: { miniCartData: { basket: undefined, productsById: {} } },
    play: async ({ canvasElement }) => {
        await waitForStorybookReady(canvasElement);
        const canvas = within(canvasElement);
        await expect(canvas.getByTestId('sf-cart-empty')).toBeVisible();
        await expect(canvas.queryByText('Button Front Jacket')).not.toBeInTheDocument();
    },
};
