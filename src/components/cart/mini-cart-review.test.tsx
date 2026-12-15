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
import {
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    act,
    render,
    screen,
} from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import type { PropsWithChildren } from 'react';
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { mockConfig } from '@/test-utils/config';
import type { BasketItemWithProduct } from '@/hooks/use-mini-cart-data';
import MiniCartReview from './mini-cart-review';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import type { CartReviewState } from '@/extensions/store-locator/providers/cart-review-context';
import { reviewFixture } from '@/extensions/store-locator/components/store-cart-review/review.fixture';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

vi.mock('@/providers/cart-swap', () => ({
    CartSwapBoundary: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/hooks/use-cart-swap-pending', async (original) => ({
    ...(await original<typeof import('@/hooks/use-cart-swap-pending')>()),
    useCartSwapPending: () => false,
}));
vi.mock('@/components/cart/cart-quantity-picker', () => ({
    default: ({ value, max }: { value: string; max: number }) => (
        <input aria-label="Shortage quantity" value={value} max={max} readOnly />
    ),
}));
vi.mock('@/components/cart/cart-substitution-button', () => ({
    default: () => <button>Find a substitute</button>,
}));
vi.mock('@/components/buttons/remove-item-button-with-confirmation', () => ({
    RemoveItemButtonWithConfirmation: () => <button>Remove</button>,
}));
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
let review: CartReviewState | null = null;
const providerBasket = vi.fn();
vi.mock('@/extensions/store-locator/providers/cart-review', () => ({
    CartReviewProvider: ({ basket, children }: PropsWithChildren<{ basket: unknown }>) => {
        providerBasket(basket);
        return children;
    },
}));
vi.mock('@/extensions/store-locator/providers/cart-review-context', () => ({ useCartReview: () => review }));
vi.mock('@/extensions/store-locator/providers/context', () => ({
    useStoreCommerceState: () => ({
        selectedStoreInfo: { id: 'B', inventoryId: 'stock-B', fulfillmentMode: 'pickup' },
    }),
}));
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

const product: BasketItemWithProduct = {
    id: 'beetroot',
    productId: 'beetroot',
    itemId: 'line',
    productName: 'Beetroot',
    quantity: 1,
    inventoryId: 'stock-B',
    type: { item: true },
    price: 3.99,
    inventory: { id: 'site', stockLevel: 100, ats: 100, orderable: true },
    inventories: [{ id: 'stock-B', stockLevel: 0, ats: 0, orderable: false }],
};
function setup(
    products = [product],
    localInventoryEnabled = true,
    confirmedChangesEnabled = localInventoryEnabled,
    enableSubstitutions?: boolean
) {
    const basket = { basketId: 'cart', lastModified: 'v1', currency: 'GBP', productItems: products, orderTotal: 3.99 };
    const config = {
        ...mockConfig,
        pages: {
            ...mockConfig.pages,
            cart: { ...mockConfig.pages.cart, enableSubstitutions: enableSubstitutions ?? true },
        },
        features: {
            ...mockConfig.features,
            shopperContext: { ...mockConfig.features.shopperContext, confirmedChangesEnabled },
            localInventory: {
                ...mockConfig.features.localInventory,
                enabled: localInventoryEnabled,
            },
        },
    };
    const ui = () => (
        <ConfigProvider config={config}>
            <MiniCartReview basket={basket} products={products}>
                {({ warning, unavailableItemIds, checkoutBlocked }) => (
                    <>
                        {warning}
                        {products
                            .filter((item) => !unavailableItemIds.has(item.itemId))
                            .map((item) => (
                                <p key={item.itemId}>{item.productName}</p>
                            ))}
                        <button disabled={checkoutBlocked}>Checkout £3.99</button>
                    </>
                )}
            </MiniCartReview>
        </ConfigProvider>
    );
    const result = render(ui());
    return { ...result, basket, refresh: () => result.rerender(ui()) };
}

beforeEach(() => {
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    review = null;
    providerBasket.mockClear();
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
});
describe('mini-cart shortage review', () => {
    it('preserves the ordinary mini cart when substitutions and switching are disabled', () => {
        setup([product], false, false, false);
        expect(screen.queryByRole('region')).not.toBeInTheDocument();
        expect(screen.getByText('Beetroot')).toBeVisible();
        expect(screen.getByRole('button', { name: 'Checkout £3.99' })).toBeEnabled();
    });
    it('groups a real known shortage once and offers swap/remove while retaining native totals', async () => {
        setup();
        expect(screen.getByRole('region')).toHaveTextContent('1 item needs your attention');
        expect(screen.getAllByText('Beetroot')).toHaveLength(1);
        expect(screen.getByRole('textbox', { name: 'Shortage quantity' })).toHaveValue('1');
        expect(screen.getByRole('textbox', { name: 'Shortage quantity' })).toHaveAttribute('max', '1');
        expect(await screen.findByRole('button', { name: 'Find a substitute' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'Remove' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'Checkout £3.99' })).toBeDisabled();
        expect(screen.queryByText('Not counted')).not.toBeInTheDocument();
    });
    it.each([0, 10])('uses native site stock %s without local inventory or store selection', async (stock) => {
        setup(
            [
                {
                    ...product,
                    inventoryId: undefined,
                    inventories: undefined,
                    inventory: { id: 'site', stockLevel: stock, ats: stock, orderable: stock > 0 },
                },
            ],
            false
        );
        if (stock === 0) {
            expect(screen.getByRole('region')).toHaveTextContent('Beetroot');
            expect(await screen.findByRole('button', { name: 'Find a substitute' })).toBeVisible();
            expect(screen.getByRole('button', { name: 'Checkout £3.99' })).toBeDisabled();
        } else {
            expect(screen.queryByRole('region')).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'Find a substitute' })).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Checkout £3.99' })).toBeEnabled();
        }
    });
    it('uses pickup A stock in a mixed cart while browsing store B', async () => {
        setup(
            [
                {
                    ...product,
                    inventoryId: 'stock-A',
                    inventory: { id: 'site', stockLevel: 100, ats: 100, orderable: true },
                    inventories: [
                        { id: 'stock-A', stockLevel: 0, ats: 0, orderable: false },
                        { id: 'stock-B', stockLevel: 100, ats: 100, orderable: true },
                    ],
                },
            ],
            true,
            false
        );
        expect(screen.getByRole('region')).toHaveTextContent('Beetroot');
        expect(await screen.findByRole('button', { name: 'Find a substitute' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'Checkout £3.99' })).toBeDisabled();
    });
    it('mounts one swap controller rather than all 80 basket lines when only one is unavailable', async () => {
        const healthy = Array.from({ length: 79 }, (_, i) => ({
            ...product,
            id: `healthy-${i}`,
            productId: `healthy-${i}`,
            itemId: `healthy-line-${i}`,
            productName: `Healthy ${i}`,
            inventories: [{ id: 'stock-B', stockLevel: 100, ats: 100, orderable: true }],
        }));
        setup([product, ...healthy]);
        expect(await screen.findAllByText('Find a substitute')).toHaveLength(1);
        expect(screen.getByRole('region')).toHaveTextContent('1 item needs your attention');
    });
    it('does not manufacture a shortage from missing availability', () => {
        setup([{ ...product, inventory: undefined, inventories: undefined }]);
        expect(screen.queryByRole('region')).not.toBeInTheDocument();
        expect(screen.getByText('Beetroot')).toBeVisible();
        expect(screen.getByRole('button', { name: 'Checkout £3.99' })).toBeEnabled();
    });
    it('aggregates duplicate SKU quantities against the selected inventory', () => {
        const stocked = { ...product, inventories: [{ id: 'stock-B', stockLevel: 1, ats: 1, orderable: true }] };
        setup([stocked, { ...stocked, itemId: 'line-2' }]);
        expect(screen.getByRole('region')).toHaveTextContent('2 items need your attention');
        expect(screen.getByRole('button', { name: 'Checkout £3.99' })).toBeDisabled();
    });
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    it('allows a retained old-inventory shortage only after a bound assessment verifies it', () => {
        const { refresh, basket } = setup([{ ...product, inventoryId: 'stock-A' }]);
        expect(screen.queryByRole('region')).not.toBeInTheDocument();
        expect(providerBasket).toHaveBeenLastCalledWith(basket);
        const assessment = reviewFixture(1);
        assessment.lines[0] = { ...assessment.lines[0], itemId: 'line', productId: 'beetroot', options: [] };
        review = {
            storeName: 'Tampa',
            assessment,
            loading: false,
            mutationPending: false,
            inventoryBlocked: true,
            retry: vi.fn(),
        };
        act(refresh);
        expect(screen.getByRole('region')).toHaveTextContent('Beetroot');
        expect(screen.getByRole('button', { name: 'Checkout £3.99' })).toBeDisabled();
    });
    it('retains a whole recipe with healthy parent stock when the bound component assessment reports a shortage', () => {
        const recipe = {
            ...product,
            productName: 'Avocado toast',
            type: { bundle: true },
            inventoryId: 'stock-A',
            inventories: [{ id: 'stock-B', stockLevel: 100, ats: 100, orderable: true }],
            bundledProductItems: [{ itemId: 'ingredient', productId: 'avocado', quantity: 2 }],
        };
        const assessment = reviewFixture(1);
        assessment.lines[0] = {
            ...assessment.lines[0],
            itemId: 'line',
            productId: 'beetroot',
            options: [],
            status: 'insufficient-quantity',
            inventoryMatches: false,
            components: [
                {
                    itemId: 'ingredient',
                    productId: 'avocado',
                    name: 'Avocado',
                    quantity: 2,
                    skuQuantity: 3,
                    availableQuantity: 2,
                    inventoryMatches: false,
                    status: 'insufficient-quantity',
                    options: [],
                },
            ],
        };
        review = {
            storeName: 'Tampa',
            assessment,
            loading: false,
            mutationPending: false,
            inventoryBlocked: true,
            retry: vi.fn(),
        };
        setup([recipe]);
        expect(screen.getByRole('region')).toHaveTextContent('Avocado toast');
        expect(screen.getByText(/Your recipe stays together/)).toBeVisible();
        expect(screen.queryByRole('button', { name: 'Find a substitute' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Remove' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'Checkout £3.99' })).toBeDisabled();
    });
    it.each([
        'choice',
        'automatic',
    ])('shows a bound unavailable %s gift without ordinary Swap or unauthorized removal', (kind) => {
        const assessment = reviewFixture(1);
        assessment.lines[0] = {
            ...assessment.lines[0],
            itemId: 'line',
            productId: 'beetroot',
            options: [],
            status: 'unavailable',
        };
        review = {
            storeName: 'Tampa',
            assessment,
            loading: false,
            mutationPending: false,
            inventoryBlocked: true,
            retry: vi.fn(),
        };
        setup([
            {
                ...product,
                productName: 'Promotional gift',
                inventoryId: 'stock-A',
                bonusProductLineItem: true,
                bonusDiscountLineItemId: kind === 'choice' ? 'entitlement' : undefined,
                inventories: [{ id: 'stock-B', stockLevel: 100, ats: 100, orderable: true }],
            },
        ]);
        expect(screen.getByRole('region')).toHaveTextContent('Promotional gift');
        expect(screen.queryByRole('button', { name: 'Find a substitute' })).not.toBeInTheDocument();
        if (kind === 'choice') {
            expect(screen.getByText(/Remove it to choose another eligible gift/)).toBeVisible();
            expect(screen.getByRole('button', { name: 'Remove' })).toBeVisible();
        } else {
            expect(screen.getByText(/automatic promotional gift is unavailable/)).toBeVisible();
            expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
        }
        expect(screen.getByRole('button', { name: 'Checkout £3.99' })).toBeDisabled();
    });
    it('blocks checkout while the current context is being verified and exposes retry on failure', () => {
        review = {
            storeName: 'Tampa',
            loading: true,
            mutationPending: false,
            inventoryBlocked: true,
            retry: vi.fn(),
        };
        const { refresh } = setup([{ ...product, inventories: undefined }]);
        expect(screen.getByRole('status')).toHaveTextContent('Checking your items at Tampa');
        expect(screen.getByRole('button', { name: 'Checkout £3.99' })).toBeDisabled();
        review = { ...review, loading: false, error: 'unverified' };
        act(refresh);
        expect(screen.getByRole('alert')).toHaveTextContent('could not verify');
        expect(screen.getByRole('button', { name: 'Check again' })).toBeVisible();
    });
    it('unblocks the footer after a fresh assessment and replenished product stock', () => {
        const assessment = reviewFixture(1);
        assessment.inventoryReady = true;
        assessment.status = 'ready';
        assessment.lines[0].status = 'available';
        review = {
            storeName: 'Tampa',
            assessment,
            loading: false,
            mutationPending: false,
            inventoryBlocked: false,
            retry: vi.fn(),
        };
        setup([{ ...product, inventories: [{ id: 'stock-B', stockLevel: 40, ats: 40, orderable: true }] }]);
        expect(screen.queryByRole('region')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Checkout £3.99' })).toBeEnabled();
    });
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
});
