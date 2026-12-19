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
import { expect, within, userEvent, waitFor } from 'storybook/test';
import { useMemo } from 'react';
import { ConfigProvider, useConfig } from '@salesforce/storefront-next-runtime/config';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { CartReviewProvider } from '@/extensions/store-locator/providers/cart-review';
import { StoreLocatorContext } from '@/extensions/store-locator/providers/context';
import { createStoreLocatorStore } from '@/extensions/store-locator/stores/store-locator-store';
import CartContent from '@/components/cart/cart-content';
import { mockConfig } from '@/test-utils/config';
import { reviewFixture } from '../review.fixture';

const emptyBonus = Promise.resolve({});
/** Actual cart components/provider; only the initial server basket and assessment below are doubles. */
function RealCartFixture() {
    const config = useConfig(),
        { site } = useSite();
    const fixture = useMemo(() => {
        const assessment = reviewFixture(3);
        assessment.selection.siteId = site?.id ?? 'site';
        const store = createStoreLocatorStore({
            identityScope: 'fixture-guest',
            contextRevision: assessment.selection.contextRevision,
            selectedStoreInfo: { id: 'B', name: 'Store B', inventoryId: 'stock-B', fulfillmentMode: 'pickup' },
        });
        return {
            store,
            initialReview: { success: true as const, assessment },
            basket: {
                basketId: assessment.basketId,
                lastModified: 'fixture-v1',
                currency: 'GBP',
                productSubTotal: 15,
                productTotal: 15,
                orderTotal: 15,
                productItems: assessment.lines.map((line) => ({
                    itemId: line.itemId,
                    productId: line.productId,
                    productName: line.name,
                    inventoryId: line.inventoryMatches ? 'stock-B' : 'stock-A',
                    quantity: line.quantity,
                    optionItems: line.options.map((option) => ({
                        optionId: option.optionId,
                        optionValueId: option.value,
                    })),
                    basePrice: 3.75,
                    price: line.quantity * 3.75,
                    priceAfterItemDiscount: line.quantity * 3.75,
                })),
            },
            products: Object.fromEntries(
                assessment.lines.map((line) => [
                    line.itemId,
                    {
                        id: line.productId,
                        name: line.name,
                        type: { item: true },
                        currency: 'GBP',
                        price: 3.75,
                        inventory:
                            line.status === 'insufficient-quantity'
                                ? { id: 'stock-B', orderable: true, ats: 1, stockLevel: 1 }
                                : { id: 'site-stock', orderable: true, ats: 10 },
                    },
                ])
            ),
        };
    }, [site?.id]);
    const enabledConfig = {
        ...config,
        pages: { ...config.pages, cart: { ...config.pages.cart, enableSubstitutions: true } },
        features: {
            ...config.features,
            storeEntry: {
                fulfillmentModes: ['pickup', 'delivery'] as ('pickup' | 'delivery')[],
                ...config.features.storeEntry,
                enabled: true,
            },
            shopperContext: {
                ...config.features.shopperContext,
                enabled: true,
                storeSelectionEnabled: true,
                confirmedChangesEnabled: true,
            },
        },
    };
    return (
        <ConfigProvider config={enabledConfig}>
            <StoreLocatorContext.Provider value={fixture.store}>
                <p role="note" className="p-4 border-b">
                    Interactive cart fixture: basket, prices and stock are demonstration data. Native store switching
                    and replacements are unavailable.
                </p>
                <CartReviewProvider basket={fixture.basket} initialReview={fixture.initialReview}>
                    <CartContent
                        basket={fixture.basket}
                        productsByItemId={fixture.products}
                        bonusProductsById={{}}
                        ruleBasedBonusProductsPromise={emptyBonus}
                    />
                </CartReviewProvider>
            </StoreLocatorContext.Provider>
        </ConfigProvider>
    );
}
const meta = {
    title: 'Extensions/Store Locator/Real Cart Review',
    component: RealCartFixture,
    tags: ['store-switch-regression', 'interaction', 'native-cart-review'],
    parameters: {
        layout: 'fullscreen',
        mockRoutes: [
            {
                path: '/resource/cart-substitutes',
                loader: ({ request }: { request: Request }) => {
                    const assessment = reviewFixture(3);
                    const itemId = new URL(request.url).searchParams.get('itemId');
                    const line = assessment.lines.find((item) => item.itemId === itemId);
                    if (!line) return { success: false, code: 'CART_SUBSTITUTES_STALE' };
                    return {
                        success: true,
                        choices: {
                            basketId: assessment.basketId,
                            basketLastModified: 'fixture-v1',
                            itemId,
                            productId: line.productId,
                            quantity: line.quantity,
                            categoryId: 'fixture-category',
                            currency: 'GBP',
                            storeId: 'B',
                            storeName: 'Store B',
                            products: [{ productId: 'fixture-pears', name: 'Fresh pears', unitPrice: 3.75 }],
                        },
                    };
                },
            },
            {
                path: '/resource/store-cart-review',
                loader: () => {
                    const assessment = reviewFixture(3);
                    assessment.selection.siteId = mockConfig.defaultSiteId;
                    return { success: true, assessment };
                },
            },
        ],
        docs: {
            description: {
                component:
                    'Production CartContent and CartReviewProvider with explicitly doubled server inputs. Proves cart wiring and cancel behavior; does not establish native switch/replacement acceptance.',
            },
        },
    },
} satisfies Meta<typeof RealCartFixture>;
export default meta;
type Story = StoryObj<typeof meta>;
export const RetainedItems: Story = {
    play: async ({ canvasElement }) => {
        const page = within(canvasElement);
        await expect(page.getByTestId('store-cart-review')).toBeVisible();
        await expect(page.getAllByText(/Continue to Checkout/i)).toHaveLength(2);
        for (const action of page.getAllByText(/Continue to Checkout/i))
            await expect(action.closest('button')).toBeDisabled();
        await expect(page.getByTestId('remove-item-line-0')).toBeInTheDocument();
        await userEvent.click(page.getByRole('button', { name: 'Remove Product 1' }));
        const dialog = await within(document.body).findByRole('alertdialog');
        await userEvent.click(within(dialog).getByRole('button', { name: /keep item/i }));
        await waitFor(() => expect(dialog).not.toBeInTheDocument());
        await expect(page.getByTestId('remove-item-line-0')).toBeInTheDocument();
        // Product 1 has native options and cannot be replaced with an unrelated SKU.
        await expect(
            page.queryByRole('button', { name: 'Choose replacement: Fresh pears for Product 1' })
        ).not.toBeInTheDocument();
        const swap = await page.findByRole('button', { name: /(?:substitute|swap).*Product 2/i }, { timeout: 10000 });
        await userEvent.click(swap);
        const picker = await within(document.body).findByRole('dialog');
        await expect(
            await within(picker).findByRole('button', { name: 'Swap for Fresh pears' }, { timeout: 10000 })
        ).toBeVisible();
        await userEvent.click(within(picker).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(picker).not.toBeInTheDocument());
        await expect(swap).toHaveFocus();
        await expect(page.getByTestId('remove-item-line-0')).toBeInTheDocument();
    },
};
