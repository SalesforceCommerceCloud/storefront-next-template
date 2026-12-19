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
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, useLoaderData } from 'react-router';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import CartContent from '@/components/cart/cart-content';
import BasketProvider from '@/providers/basket';
// @sfdc-extension-line SFDC_EXT_BOPIS
import PickupProvider from '@/extensions/bopis/context/pickup-context';
import cartFulfillmentEnUS from '@/lib/cart/locales/en-US.json';
import { hasCartStockShortage } from '@/lib/cart/substitution-policy';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { mockConfig } from '@/test-utils/config';
import { resourceRoutes } from '@/route-paths';
import {
    createSelectionCartFixture,
    removeSelectionFixtureItems,
    type SelectionCartFixture,
} from '@/components/cart/__mocks__/selection-cart';

const settings = vi.hoisted(() => ({
    departmentOrder: ['produce', 'dairy', 'bakery'] as readonly string[],
    slotMode: 'address' as 'address' | 'store',
    catalogGrouping: false,
    enableSubstitutions: false,
    availabilityEnabled: false,
    navigationRoot: undefined as Promise<any> | undefined,
    wishlistPromise: undefined as Promise<string[]> | undefined,
    withBooking: false,
    openContext: vi.fn(),
    pickupStores: new Map<string, { id: string; name: string }>(),
}));
vi.mock('@/lib/config.ui', async (original) => {
    const actual = await original<typeof import('@/lib/config.ui')>();
    return {
        ...actual,
        uiConfig: {
            ...actual.uiConfig,
            pages: {
                ...actual.uiConfig.pages,
                cart: {
                    ...actual.uiConfig.pages.cart,
                    bulkSelection: true,
                    get catalogDepartmentGrouping() {
                        return settings.catalogGrouping;
                    },
                    countMode: 'lines',
                    get departmentOrder() {
                        return settings.departmentOrder;
                    },
                },
            },
        },
    };
});
vi.mock('@/components/cart/cart-item-add-to-wishlist-button', async () => {
    const { useState } = await import('react');
    return {
        CartItemAddToWishlistButton: ({
            product,
            wishlistProductIds,
        }: {
            product: { id?: string };
            wishlistProductIds?: readonly string[];
        }) => {
            const [saved, setSaved] = useState(wishlistProductIds?.includes(product.id ?? '') ?? false);
            return (
                <button onClick={() => setSaved(!saved)}>
                    {product.id} {saved ? 'saved' : 'unsaved'}
                </button>
            );
        },
    };
});
vi.mock('@/hooks/use-scapi-fetcher', () => ({
    useScapiFetcher: () => ({
        load: vi.fn(),
        submit: vi.fn(),
        data: null,
        errors: undefined,
        success: false,
        state: 'idle',
    }),
}));
vi.mock('@/hooks/use-deferred-render', () => ({
    useDeferredRenderSequence: () => 0,
}));

const { t } = getTranslation();
const EMPTY_BONUS_PRODUCTS = Promise.resolve({});
const label = (name: string) => t('cart:selection.item', { name });

function LoadedCart() {
    const { basket, productsByItemId } = useLoaderData<SelectionCartFixture>();
    return (
        <AllProvidersWrapper
            currency="GBP"
            config={{
                ...mockConfig,
                pages: {
                    ...mockConfig.pages,
                    cart: { ...mockConfig.pages.cart, enableSubstitutions: settings.enableSubstitutions },
                },
                features: { ...mockConfig.features, storeAvailability: { enabled: settings.availabilityEnabled } },
                // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
                deliverySlots: {
                    enabled: true,
                    provider: 'bff',
                    mode: settings.slotMode,
                    horizonDays: 14,
                    holdDurationMinutes: 30,
                    countdownThresholdMinutes: 5,
                    maxBookingsPerCustomer: 2,
                },
                // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
            }}>
            {/* @sfdc-extension-line SFDC_EXT_BOPIS */}
            <PickupProvider basket={basket} initialPickupStores={settings.pickupStores}>
                <BasketProvider basket={basket}>
                    <CartContent
                        basket={basket}
                        navigationRoot={settings.navigationRoot}
                        wishlistProductIdsPromise={settings.wishlistPromise}
                        productsByItemId={productsByItemId}
                        bonusProductsById={{}}
                        ruleBasedBonusProductsPromise={EMPTY_BONUS_PRODUCTS}
                        fulfillmentContext={
                            settings.withBooking
                                ? {
                                      bookedSlot: {
                                          id: 'fixture-slot',
                                          mode: 'delivery',
                                          startTime: '2030-01-01T10:00:00Z',
                                          endTime: '2030-01-01T11:00:00Z',
                                      },
                                      openContext: settings.openContext,
                                  }
                                : undefined
                        }
                    />
                </BasketProvider>
                {/* @sfdc-extension-line SFDC_EXT_BOPIS */}
            </PickupProvider>
        </AllProvidersWrapper>
    );
}

/** Real loader/fetcher/revalidation and row stack, with a deliberately local action. */
function renderCart(
    data = createSelectionCartFixture(),
    revalidationGate?: Promise<void>,
    failRemoval = false,
    removalGate?: Promise<void>
) {
    const initialBasket = data.basket;
    const initialProducts = data.productsByItemId;
    let actionStarted = false;
    const loader = vi.fn(() =>
        revalidationGate && (data.basket !== initialBasket || actionStarted)
            ? revalidationGate.then(() => ({ ...data }))
            : { ...data }
    );
    const action = vi.fn(async ({ request }: { request: Request }) => {
        actionStarted = true;
        if (removalGate) await removalGate;
        if (failRemoval) return { success: false, error: { message: 'Removal failed' } };
        const values = (await request.formData()).getAll('itemId');
        const ids = values.filter((value): value is string => typeof value === 'string');
        data.basket = removeSelectionFixtureItems(data.basket, ids);
        return { success: true, basket: data.basket };
    });
    const router = createMemoryRouter(
        [
            {
                id: 'cart',
                path: '/cart',
                loader,
                element: <LoadedCart />,
                HydrateFallback: () => null,
            },
            { path: resourceRoutes.cartItemsRemove, action },
            { path: resourceRoutes.cartItemRemove, action },
        ],
        { initialEntries: ['/cart'] }
    );
    const view = render(<RouterProvider router={router} />);
    return {
        ...view,
        data,
        initialBasket,
        initialProducts,
        loader,
        action,
        router,
    };
}

async function enterSelection() {
    await userEvent.click(await screen.findByRole('button', { name: cartFulfillmentEnUS.selection.select }));
}

describe('full CartContent selection integration with in-memory routes', () => {
    beforeEach(() => {
        settings.departmentOrder = ['produce', 'dairy', 'bakery'];
        settings.slotMode = 'address';
        settings.catalogGrouping = false;
        settings.enableSubstitutions = false;
        settings.availabilityEnabled = false;
        settings.navigationRoot = undefined;
        settings.wishlistPromise = undefined;
        settings.withBooking = false;
        settings.openContext.mockReset();
        settings.pickupStores = new Map();
        vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network is permitted in this fixture'));
        document.documentElement.style.removeProperty('--cart-mobile-summary-spacer');
        document.documentElement.style.removeProperty('scroll-padding-bottom');
    });
    afterEach(() => vi.restoreAllMocks());

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'keeps measured Undo when an ordinary recommendation is added',
        async () => {
            const data = createSelectionCartFixture();
            const originalItems = data.basket.productItems ?? [];
            data.basket.productItems = originalItems.filter((item) => item.itemId === 'line-apples');
            const view = renderCart(data);
            const remove = await screen.findByRole('button', { name: /^remove$/i });
            await userEvent.click(remove);
            const undo = screen.getByRole('button', { name: /undo/i });
            data.basket = { ...data.basket, productItems: [originalItems[1], originalItems[2]] };
            await act(async () => {
                await view.router.revalidate();
            });
            await screen.findByText('Bread');
            expect(screen.getByRole('button', { name: /undo/i })).toBe(undo);
            await userEvent.click(undo);
            expect(screen.queryByRole('button', { name: /undo/i })).not.toBeInTheDocument();
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'commits the queued measured removal once after an ordinary line is added',
        async () => {
            const data = createSelectionCartFixture();
            const originalItems = data.basket.productItems ?? [];
            data.basket.productItems = originalItems.filter((item) => item.itemId === 'line-apples');
            const view = renderCart(data);
            const remove = await screen.findByRole('button', { name: /^remove$/i });
            vi.useFakeTimers();
            fireEvent.click(remove);
            expect(screen.getByRole('button', { name: /undo/i })).toHaveFocus();
            data.basket = { ...data.basket, productItems: [originalItems[1], originalItems[2]] };
            await act(async () => {
                await view.router.revalidate();
            });
            expect(screen.getByRole('button', { name: /undo/i })).toBeInTheDocument();
            act(() => {
                vi.advanceTimersByTime(4000);
            });
            vi.useRealTimers();
            await waitFor(() => expect(view.action).toHaveBeenCalledTimes(1));
            await waitFor(() => expect(data.basket.productItems?.map((item) => item.itemId)).toEqual(['line-bread']));
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'restores a failed measured removal and checkout after a mixed transition',
        async () => {
            const data = createSelectionCartFixture();
            const originalItems = data.basket.productItems ?? [];
            data.basket.productItems = originalItems.filter((item) => item.itemId === 'line-apples');
            const view = renderCart(data, undefined, true);
            const remove = await screen.findByRole('button', { name: /^remove$/i });
            const row = remove.closest('article');
            if (!row) throw new Error('Measured row not found');
            vi.useFakeTimers();
            fireEvent.click(remove);
            expect(
                screen
                    .getAllByRole('button', { name: /continue to checkout/i })
                    .every((button) => button.hasAttribute('disabled'))
            ).toBe(true);
            data.basket = { ...data.basket, productItems: [originalItems[1], originalItems[2]] };
            await act(async () => {
                await view.router.revalidate();
            });
            act(() => {
                vi.advanceTimersByTime(4000);
            });
            vi.useRealTimers();
            await waitFor(() => expect(view.action).toHaveBeenCalledTimes(1));
            expect(await screen.findByRole('alert')).toHaveTextContent(/failed/i);
            await waitFor(() => {
                expect(within(row).getByRole('button', { name: /^remove$/i })).toBeEnabled();
                expect(within(row).getByRole('button', { name: /^remove$/i })).toHaveFocus();
            });
            expect(data.basket.productItems).toHaveLength(2);
            expect(await screen.findAllByRole('link', { name: /continue to checkout/i })).not.toHaveLength(0);
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'blocks mobile and desktop checkout when native basket prices are incomplete',
        async () => {
            const data = createSelectionCartFixture();
            data.basket.orderTotal = undefined;
            renderCart(data);
            await screen.findByText('Apples', { exact: true });
            const buttons = screen.getAllByRole('button', { name: /continue to checkout/i });
            expect(buttons).toHaveLength(2);
            buttons.forEach((button) => expect(button).toBeDisabled());
            expect(screen.queryByRole('link', { name: /continue to checkout/i })).not.toBeInTheDocument();
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'keeps a genuinely free native basket distinct from missing prices',
        async () => {
            const data = createSelectionCartFixture();
            data.basket.orderTotal = 0;
            data.basket.productTotal = 0;
            data.basket.productSubTotal = 0;
            data.basket.shippingTotal = 0;
            data.basket.productItems = (data.basket.productItems ?? []).map((line) => ({
                ...line,
                basePrice: 0,
                price: 0,
                priceAfterItemDiscount: 0,
                priceAfterOrderDiscount: 0,
            }));
            renderCart(data);
            await screen.findByText('Apples', { exact: true });
            expect(await screen.findAllByRole('link', { name: /continue to checkout/i })).toHaveLength(2);
            expect(screen.queryByRole('button', { name: /continue to checkout/i })).not.toBeInTheDocument();
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery').each([
        ['backorder within ATS', { id: 'fixture-inventory', ats: 1, orderable: true, backorderable: true }, true],
        ['backorder exceeds ATS', { id: 'fixture-inventory', ats: 0.1, orderable: true, backorderable: true }, true],
        ['preorder within ATS', { id: 'fixture-inventory', ats: 1, orderable: true, preorderable: true }, true],
        ['preorder exceeds ATS', { id: 'fixture-inventory', ats: 0.1, orderable: true, preorderable: true }, true],
        ['orderable with missing ATS', { id: 'fixture-inventory', orderable: true }, true],
        ['orderable with zero ATS', { id: 'fixture-inventory', ats: 0, orderable: true }, true],
        ['not orderable despite ATS', { id: 'fixture-inventory', ats: 1, orderable: false }, false],
        ['missing orderable with zero ATS', { id: 'fixture-inventory', ats: 0 }, false],
        ['explicitly unorderable with zero ATS', { id: 'fixture-inventory', ats: 0, orderable: false }, false],
    ])('validates measured checkout with %s', async (_description, inventory, allowed) => {
        const data = createSelectionCartFixture();
        data.basket.productItems = data.basket.productItems?.filter((item) => item.itemId === 'line-apples');
        const measuredLine = data.basket.productItems?.[0];
        if (!measuredLine) throw new Error('Expected a measured line');
        measuredLine.quantity = 0.5;
        data.productsByItemId['line-apples'].inventory = inventory;
        renderCart(data);
        await screen.findByText('Apples', { exact: true });
        if (allowed) {
            expect(screen.getAllByRole('link', { name: /continue to checkout/i })).toHaveLength(2);
        } else {
            const buttons = screen.getAllByRole('button', { name: /continue to checkout/i });
            expect(buttons).toHaveLength(2);
            buttons.forEach((button) => expect(button).toBeDisabled());
        }
    });

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'keeps ordinary delivery items subject to standard inventory validation',
        async () => {
            const data = createSelectionCartFixture();
            data.basket.productItems = data.basket.productItems?.filter((item) => item.itemId === 'line-apples');
            const item = data.basket.productItems?.[0];
            if (!item) throw new Error('Expected a line');
            item.quantity = 1;
            data.productsByItemId['line-apples'].unit = 'ea';
            data.productsByItemId['line-apples'].inventory = {
                id: 'fixture-inventory',
                ats: 0.1,
                orderable: true,
                backorderable: true,
            };
            renderCart(data);
            await screen.findByText('Apples', { exact: true });
            expect(screen.getAllByRole('button', { name: /continue to checkout/i })).toHaveLength(2);
            expect(screen.queryByRole('link', { name: /continue to checkout/i })).not.toBeInTheDocument();
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery').each([
        ['backorder', { id: 'fixture-inventory', ats: 0.1, orderable: true, backorderable: true }],
        ['preorder', { id: 'fixture-inventory', ats: 0.1, orderable: true, preorderable: true }],
        ['zero ATS', { id: 'fixture-inventory', ats: 0, orderable: true }],
    ])('keeps measured %s selectable with substitutions enabled', async (_description, inventory) => {
        settings.enableSubstitutions = true;
        const data = createSelectionCartFixture();
        data.basket.productItems = data.basket.productItems?.filter((item) => item.itemId === 'line-apples');
        if (!data.basket.productItems?.[0]) throw new Error('Expected a measured line');
        data.basket.productItems[0].quantity = 0.5;
        data.productsByItemId['line-apples'].inventory = inventory;
        const view = renderCart(data);
        await screen.findByText('Apples', { exact: true });
        expect(view.container.querySelector('[data-slot=cart-unavailable-group]')).toBeNull();
        expect(screen.getAllByRole('link', { name: /continue to checkout/i })).toHaveLength(2);
        await enterSelection();
        expect(screen.getByRole('checkbox', { name: label('Apples') })).toBeEnabled();
    });

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'keeps selected-store physical shortages blocked for measured backorders',
        async () => {
            settings.enableSubstitutions = true;
            const data = createSelectionCartFixture();
            data.basket.productItems = data.basket.productItems?.filter((item) => item.itemId === 'line-apples');
            const item = data.basket.productItems?.[0];
            if (!item) throw new Error('Expected a measured line');
            item.quantity = 0.5;
            item.inventoryId = 'selected-store';
            data.productsByItemId['line-apples'].c_localInventoryId = 'selected-store';
            data.productsByItemId['line-apples'].inventory = {
                id: 'selected-store',
                ats: 0.1,
                stockLevel: 0.1,
                orderable: true,
                backorderable: true,
            };
            const view = renderCart(data);
            await waitFor(() =>
                expect(view.container.querySelector('[data-slot=cart-unavailable-group]')).not.toBeNull()
            );
            expect(screen.queryByRole('link', { name: /continue to checkout/i })).not.toBeInTheDocument();
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'blocks checkout when a basket product cannot be loaded',
        async () => {
            const data = createSelectionCartFixture();
            delete data.productsByItemId['line-apples'];
            renderCart(data);
            await screen.findByText('Milk', { exact: true });
            const buttons = screen.getAllByRole('button', { name: /continue to checkout/i });
            expect(buttons).toHaveLength(2);
            buttons.forEach((button) => expect(button).toBeDisabled());
            expect(screen.queryByRole('link', { name: /continue to checkout/i })).not.toBeInTheDocument();
        }
    );

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'preserves measured Undo while another line becomes unavailable',
        async () => {
            settings.enableSubstitutions = true;
            const data = createSelectionCartFixture();
            const view = renderCart(data);
            await screen.findByText('Apples', { exact: true });
            const apple = screen.getByRole('heading', { name: 'Apples' }).closest('li');
            expect(apple).not.toBeNull();
            fireEvent.click(within(apple as HTMLElement).getByRole('button', { name: /^remove$/i }));
            const undo = await within(apple as HTMLElement).findByRole('button', { name: /undo/i });
            data.productsByItemId['line-bread'].inventory = { id: 'fixture-inventory', orderable: false, ats: 0 };
            const bread = data.basket.productItems?.find((item) => item.itemId === 'line-bread');
            expect(hasCartStockShortage(data.basket, bread, data.productsByItemId['line-bread'])).toBe(true);
            await act(async () => {
                await view.router.revalidate();
            });
            const shortageGroup = await waitFor(() => {
                const group = view.container.querySelector('[data-slot=cart-unavailable-group]');
                expect(group).not.toBeNull();
                return group as HTMLElement;
            });
            expect(within(shortageGroup).getByText('Bread', { exact: true })).toBeVisible();
            expect(screen.getByRole('button', { name: /undo/i })).toBe(undo);
            expect(undo).toHaveFocus();
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'select all removes visible lines but retains an unavailable line',
        async () => {
            settings.enableSubstitutions = true;
            const data = createSelectionCartFixture();
            data.productsByItemId['line-bread'].inventory = { id: 'fixture-inventory', orderable: false, ats: 0 };
            const view = renderCart(data);
            await waitFor(() =>
                expect(view.container.querySelector('[data-slot=cart-unavailable-group]')).not.toBeNull()
            );
            await enterSelection();
            expect(screen.queryByRole('checkbox', { name: label('Bread') })).not.toBeInTheDocument();
            await userEvent.click(screen.getByRole('checkbox', { name: cartFulfillmentEnUS.selection.all }));
            await userEvent.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.remove }));
            await userEvent.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.confirmAction }));
            await waitFor(() => expect(view.action).toHaveBeenCalledOnce());
            expect(data.basket.productItems?.map((item) => item.itemId)).toEqual(['line-bread']);
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'retains unassigned items when a pickup store is resolved',
        async () => {
            settings.pickupStores = new Map([['fixture-store', { id: 'fixture-store', name: 'Fixture store' }]]);
            const data = createSelectionCartFixture();
            data.basket.shipments = [
                ...(data.basket.shipments ?? []),
                { shipmentId: 'pickup', c_fromStoreId: 'fixture-store' },
            ];
            data.basket.productItems = (data.basket.productItems ?? []).map((item) =>
                item.itemId === 'line-apples'
                    ? { ...item, shipmentId: undefined }
                    : item.itemId === 'line-milk'
                      ? { ...item, shipmentId: 'pickup' }
                      : item
            );
            renderCart(data);
            expect(await screen.findByRole('heading', { name: 'Apples' })).toBeVisible();
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')('renders an unresolved pickup store line only once', async () => {
        const data = createSelectionCartFixture();
        data.basket.shipments = [
            ...(data.basket.shipments ?? []),
            { shipmentId: 'pickup', c_fromStoreId: 'missing-store' },
        ];
        data.basket.productItems = (data.basket.productItems ?? [])
            .filter((item) => item.itemId === 'line-apples')
            .map((item) => ({ ...item, shipmentId: 'pickup' }));
        renderCart(data);
        await screen.findByRole('heading', { name: 'Apples' });
        expect(screen.getAllByRole('heading', { name: 'Apples' })).toHaveLength(1);
    });

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'preserves measured Undo when its shipment changes to pickup',
        async () => {
            settings.pickupStores = new Map([['fixture-store', { id: 'fixture-store', name: 'Fixture store' }]]);
            const data = createSelectionCartFixture();
            data.basket.productItems = (data.basket.productItems ?? []).filter((item) => item.itemId === 'line-apples');
            const view = renderCart(data);
            const remove = await screen.findByRole('button', { name: /^remove$/i });
            fireEvent.click(remove);
            const undo = screen.getByRole('button', { name: /undo/i });
            data.basket = {
                ...data.basket,
                shipments: [...(data.basket.shipments ?? []), { shipmentId: 'pickup', c_fromStoreId: 'fixture-store' }],
                productItems: data.basket.productItems?.map((item) => ({
                    ...item,
                    shipmentId: 'pickup',
                    inventoryId: 'fixture-inventory',
                })),
            };
            await act(async () => {
                await view.router.revalidate();
            });
            expect(screen.getByRole('button', { name: /undo/i })).toBe(undo);
            expect(undo).toHaveFocus();
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'preserves measured Undo when its shipment changes from pickup to delivery',
        async () => {
            settings.pickupStores = new Map([['fixture-store', { id: 'fixture-store', name: 'Fixture store' }]]);
            const data = createSelectionCartFixture();
            data.basket.shipments = [
                ...(data.basket.shipments ?? []),
                { shipmentId: 'pickup', c_fromStoreId: 'fixture-store' },
            ];
            data.basket.productItems = (data.basket.productItems ?? [])
                .filter((item) => item.itemId === 'line-apples')
                .map((item) => ({ ...item, shipmentId: 'pickup', inventoryId: 'fixture-inventory' }));
            const view = renderCart(data);
            const remove = await screen.findByRole('button', { name: /^remove$/i });
            fireEvent.click(remove);
            const undo = screen.getByRole('button', { name: /undo/i });
            data.basket = {
                ...data.basket,
                productItems: data.basket.productItems?.map((item) => ({ ...item, shipmentId: 'delivery' })),
            };
            await act(async () => {
                await view.router.revalidate();
            });
            expect(screen.getByRole('button', { name: /undo/i })).toBe(undo);
            expect(undo).toHaveFocus();
        }
    );

    // @sfdc-extension-block-end SFDC_EXT_BOPIS

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'focuses the empty heading after the last measured removal commits',
        async () => {
            const data = createSelectionCartFixture();
            data.basket.productItems = data.basket.productItems?.filter((item) => item.itemId === 'line-apples');
            renderCart(data);
            const remove = await screen.findByRole('button', { name: /^remove$/i });
            vi.useFakeTimers();
            fireEvent.click(remove);
            act(() => {
                vi.advanceTimersByTime(4000);
            });
            vi.useRealTimers();
            const heading = await screen.findByRole('heading', { name: 'Your basket is empty' });
            await waitFor(() => expect(heading).toHaveFocus());
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'does not steal focus after the shopper leaves a committing measured row',
        async () => {
            let release = () => {};
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            const data = createSelectionCartFixture();
            data.basket.productItems = data.basket.productItems?.filter((item) => item.itemId === 'line-apples');
            renderCart(data, undefined, false, gate);
            const outside = document.createElement('button');
            outside.textContent = 'Outside cart';
            document.body.append(outside);
            try {
                const remove = await screen.findByRole('button', { name: /^remove$/i });
                vi.useFakeTimers();
                fireEvent.click(remove);
                act(() => {
                    vi.advanceTimersByTime(4000);
                });
                outside.focus();
                await act(async () => {
                    release();
                    await gate;
                });
                vi.useRealTimers();
                await screen.findByRole('heading', { name: 'Your basket is empty' });
                expect(outside).toHaveFocus();
            } finally {
                outside.remove();
                vi.useRealTimers();
            }
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'does not steal focus when the shopper leaves Undo before the timer expires',
        async () => {
            const data = createSelectionCartFixture();
            data.basket.productItems = data.basket.productItems?.filter((item) => item.itemId === 'line-apples');
            renderCart(data);
            const outside = document.createElement('button');
            outside.textContent = 'Skip to main content';
            document.body.append(outside);
            try {
                const remove = await screen.findByRole('button', { name: /^remove$/i });
                vi.useFakeTimers();
                fireEvent.click(remove);
                expect(screen.getByRole('button', { name: /undo/i })).toHaveFocus();
                outside.focus();
                act(() => {
                    vi.advanceTimersByTime(4000);
                });
                vi.useRealTimers();
                await screen.findByRole('heading', { name: 'Your basket is empty' });
                expect(outside).toHaveFocus();
            } finally {
                outside.remove();
                vi.useRealTimers();
            }
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'does not steal focus when a delayed measured removal fails after the shopper leaves',
        async () => {
            let release = () => {};
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            const data = createSelectionCartFixture();
            data.basket.productItems = data.basket.productItems?.filter((item) => item.itemId === 'line-apples');
            renderCart(data, undefined, true, gate);
            const outside = document.createElement('button');
            outside.textContent = 'Skip to main content';
            document.body.append(outside);
            try {
                const remove = await screen.findByRole('button', { name: /^remove$/i });
                vi.useFakeTimers();
                fireEvent.click(remove);
                act(() => {
                    vi.advanceTimersByTime(4000);
                });
                outside.focus();
                await act(async () => {
                    release();
                    await gate;
                });
                vi.useRealTimers();
                expect(await screen.findByRole('alert')).toHaveTextContent(/failed/i);
                expect(outside).toHaveFocus();
                expect(screen.getByRole('button', { name: /^remove$/i })).toBeEnabled();
            } finally {
                outside.remove();
                vi.useRealTimers();
            }
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'restores Remove focus after failed removal and delayed revalidation',
        async () => {
            let release = () => {};
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            const data = createSelectionCartFixture();
            data.basket.productItems = data.basket.productItems?.filter((item) => item.itemId === 'line-apples');
            renderCart(data, gate, true);
            const remove = await screen.findByRole('button', { name: /^remove$/i });
            const row = remove.closest('article');
            if (!row) throw new Error('Measured row not found');
            vi.useFakeTimers();
            fireEvent.click(remove);
            act(() => {
                vi.advanceTimersByTime(4000);
            });
            vi.useRealTimers();
            expect(await screen.findByRole('alert')).toHaveTextContent(/failed/i);
            await waitFor(() => expect(row).toHaveFocus());
            await act(async () => {
                release();
                await gate;
            });
            await waitFor(() => expect(within(row).getByRole('button', { name: /^remove$/i })).toHaveFocus());
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'does not steal focus moved within the row during failed revalidation',
        async () => {
            let release = () => {};
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            const data = createSelectionCartFixture();
            data.basket.productItems = data.basket.productItems?.filter((item) => item.itemId === 'line-apples');
            renderCart(data, gate, true);
            const remove = await screen.findByRole('button', { name: /^remove$/i });
            const row = remove.closest('article');
            if (!row) throw new Error('Measured row not found');
            vi.useFakeTimers();
            fireEvent.click(remove);
            act(() => {
                vi.advanceTimersByTime(4000);
            });
            vi.useRealTimers();
            expect(await screen.findByRole('alert')).toHaveTextContent(/failed/i);
            const productLink = within(row).getAllByRole('link', { name: 'Apples' })[0];
            productLink.focus();
            await act(async () => {
                release();
                await gate;
            });
            await waitFor(() => expect(within(row).getByRole('button', { name: /^remove$/i })).toBeEnabled());
            expect(productLink).toHaveFocus();
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'blocks Grocery checkout without mislabeling a line whose product enrichment is missing',
        async () => {
            settings.availabilityEnabled = true;
            const data = createSelectionCartFixture();
            delete data.productsByItemId['line-apples'];
            renderCart(data);
            await screen.findByRole('heading', { name: 'Apples' });
            expect(
                screen.queryByRole('heading', { name: cartFulfillmentEnUS.unavailable.heading })
            ).not.toBeInTheDocument();
            const checkout = screen.getAllByRole('button', { name: t('cart:checkout.continueToCheckout') });
            expect(checkout.length).toBeGreaterThan(0);
            checkout.forEach((button) => expect(button).toBeDisabled());
            expect(screen.queryByRole('link', { name: t('cart:checkout.continueToCheckout') })).not.toBeInTheDocument();
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'allows an explicitly orderable measured line with zero ATS without a false unavailable warning',
        async () => {
            settings.availabilityEnabled = true;
            const data = createSelectionCartFixture();
            data.basket.productItems = data.basket.productItems?.filter((item) => item.itemId === 'line-apples');
            const item = data.basket.productItems?.[0];
            if (!item) throw new Error('Expected a measured line');
            item.quantity = 0.5;
            data.productsByItemId['line-apples'].unit = 'kg';
            data.productsByItemId['line-apples'].inventory = { id: 'fixture-inventory', orderable: true, ats: 0 };
            const { container } = renderCart(data);
            await screen.findByRole('heading', { name: 'Apples' });
            const mobile = container.querySelector<HTMLElement>('[data-testid="sf-cart-mobile-summary-panel"]');
            if (!mobile) throw new Error('Expected mobile checkout summary');
            expect(screen.queryByText(cartFulfillmentEnUS.unavailable.availabilityUnknown)).not.toBeInTheDocument();
            expect(screen.queryByText(cartFulfillmentEnUS.unavailable.checkoutBlockedRemove)).not.toBeInTheDocument();
            expect(
                screen.queryByRole('heading', { name: cartFulfillmentEnUS.unavailable.heading })
            ).not.toBeInTheDocument();
            expect(within(mobile).getByRole('link', { name: t('cart:checkout.continueToCheckout') })).toBeEnabled();
            await waitFor(() => expect(screen.getAllByRole('link', { name: /continue to checkout/i })).toHaveLength(2));
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'shows neutral availability copy for a measured item with missing orderable and ATS',
        async () => {
            const data = createSelectionCartFixture();
            data.productsByItemId['line-apples'] = {
                ...data.productsByItemId['line-apples'],
                inventory: { id: 'fixture-inventory' },
            };
            renderCart(data);
            expect(await screen.findByRole('heading', { name: 'Apples' })).toBeVisible();
            expect(screen.getAllByText(cartFulfillmentEnUS.unavailable.availabilityUnknown)).toHaveLength(2);
            expect(
                screen.queryByRole('heading', { name: cartFulfillmentEnUS.unavailable.heading })
            ).not.toBeInTheDocument();
            expect(
                screen
                    .getAllByRole('button', { name: t('cart:checkout.continueToCheckout') })
                    .every((button) => button.hasAttribute('disabled'))
            ).toBe(true);
        }
    );

    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    test('retains selection while the booked slot opens the fulfillment editor', async () => {
        settings.withBooking = true;
        renderCart();
        expect(await screen.findByRole('heading', { name: /delivery/i })).toBeVisible();
        await enterSelection();
        const checkbox = screen.getByRole('checkbox', { name: label('Apples') });
        await userEvent.click(checkbox);
        await waitFor(() => expect(document.querySelector('[data-slot="cart-slot-card"]')).toBeInTheDocument());
        const cards = document.querySelectorAll<HTMLButtonElement>('[data-slot="cart-slot-card"]');
        const card = cards[0];
        if (!card) throw new Error('Booked slot card was not rendered');
        await userEvent.click(card);
        expect(settings.openContext).toHaveBeenCalledOnce();
        expect(checkbox).toBeChecked();
    });
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

    test('keeps a shared bonus allowance across separately rendered departments', async () => {
        const data = createSelectionCartFixture();
        data.basket.productItems = data.basket.productItems
            ?.filter((item) => item.itemId !== 'line-bread')
            .map((item) => ({
                ...item,
                quantity: 1,
                bonusProductLineItem: true,
                bonusDiscountLineItemId: 'shared-choice',
            }));
        data.basket.bonusDiscountLineItems = [
            {
                id: 'shared-choice',
                promotionId: 'shared-promotion',
                maxBonusItems: 2,
                bonusProducts: [{ productId: 'fixture-milk' }, { productId: 'fixture-apples' }],
            },
        ];
        renderCart(data);
        await screen.findByRole('heading', { name: 'Produce', level: 3 });
        expect(screen.getByRole('heading', { name: 'Dairy and eggs', level: 3 })).toBeVisible();
        const quantities = screen.getAllByRole('spinbutton');
        expect(quantities).toHaveLength(2);
        quantities.forEach((quantity) => expect(quantity).toHaveAttribute('max', '1'));
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test('groups native leaf ancestry in department order and counts lines rather than measured amounts', async () => {
        const { data, initialBasket, initialProducts, loader } = renderCart();
        expect(await screen.findByRole('heading', { level: 1 })).toHaveAccessibleName(
            t('cart:itemCount', { count: 3 })
        );
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
            process.env.VERTICAL === 'grocery'
                ? t('cart:headingCount', { count: 3 })
                : t('cart:itemCount', { count: 3 })
        );
        expect(screen.getByRole('heading', { level: 1 })).not.toHaveTextContent('3.75');
        // Grocery's native summary overlay owns its wording; both summaries must still count lines.
        const mobileHeading = (count: number) =>
            process.env.VERTICAL === 'grocery'
                ? `Estimated total · ${count} product lines`
                : t('cart:summary.mobileHeading', { count });
        expect(screen.getByRole('button', { name: mobileHeading(3) })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: mobileHeading(3.75) })).not.toBeInTheDocument();
        const departments = screen
            .getAllByRole('heading', { level: 3 })
            .map((heading) => heading.textContent)
            .filter((text) => ['Produce', 'Dairy and eggs', 'Bakery'].includes(text ?? ''));
        expect(departments).toEqual(['Produce', 'Dairy and eggs', 'Bakery']);
        expect(screen.getAllByRole('heading', { level: 4 }).map((heading) => heading.textContent)).toEqual([
            'Apples',
            'Milk',
            'Bread',
        ]);
        expect(screen.getByRole('heading', { level: 2, name: /Delivery/ })).toBeInTheDocument();
        expect(data.basket).toBe(initialBasket);
        expect(data.productsByItemId).toBe(initialProducts);
        expect(data.basket.productItems?.[1].quantity).toBe(0.75);
        expect(loader).toHaveBeenCalledTimes(1);
    });

    test('selects actual grouped rows through collapse and Cancel without loader or product-reference churn', async () => {
        const user = userEvent.setup();
        const { data, initialBasket, initialProducts, loader, action } = renderCart();
        await enterSelection();
        await user.click(screen.getByRole('checkbox', { name: label('Apples') }));
        expect(screen.getByRole('checkbox', { name: label('Apples') })).toBeChecked();
        const summary = screen.getByRole('button', { name: 'Produce' });
        await user.click(summary);
        await user.click(screen.getByRole('checkbox', { name: cartFulfillmentEnUS.selection.all }));
        expect(screen.getByText(t('cart:selection.count', { count: 3 }))).toHaveAttribute('role', 'status');
        await user.click(summary);
        expect(screen.getByRole('checkbox', { name: label('Apples') })).toBeChecked();
        expect(screen.getByRole('checkbox', { name: label('Milk') })).toBeChecked();
        await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.cancel }));
        expect(screen.queryByRole('checkbox', { name: label('Apples') })).not.toBeInTheDocument();
        await enterSelection();
        expect(screen.getByRole('checkbox', { name: label('Apples') })).not.toBeChecked();
        expect(data.basket).toBe(initialBasket);
        expect(data.productsByItemId).toBe(initialProducts);
        expect(loader).toHaveBeenCalledTimes(1);
        expect(action).not.toHaveBeenCalled();
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test('updates actual flat rows when every basket/product/list reference stays unchanged', async () => {
        settings.departmentOrder = [];
        const user = userEvent.setup();
        const { data, initialBasket, initialProducts } = renderCart();
        await enterSelection();
        expect(screen.getByRole('heading', { level: 2, name: /delivery/i })).toBeVisible();
        expect(
            await screen.findByRole('heading', { level: process.env.VERTICAL === 'grocery' ? 3 : 2, name: 'Apples' })
        ).toBeInTheDocument();
        expect(screen.queryByRole('heading', { level: 4, name: 'Apples' })).not.toBeInTheDocument();
        const apples = screen.getByRole('checkbox', { name: label('Apples') });
        await user.click(apples);
        expect(apples).toBeChecked();
        expect(data.basket).toBe(initialBasket);
        expect(data.basket.productItems).toBe(initialBasket.productItems);
        expect(data.productsByItemId).toBe(initialProducts);
        expect(screen.getByText(t('cart:selection.count', { count: 1 }))).toHaveAttribute('role', 'status');
    });

    test('waits for the wishlist seed before enabling wishlist actions without remounting selected rows', async () => {
        let finish!: (ids: string[]) => void;
        settings.wishlistPromise = new Promise((resolve) => {
            finish = resolve;
        });
        renderCart();
        await enterSelection();
        const checkbox = screen.getByRole('checkbox', { name: label('Apples') });
        await userEvent.click(checkbox);
        expect(screen.queryByRole('button', { name: /fixture-apples (saved|unsaved)/ })).not.toBeInTheDocument();
        await act(async () => {
            finish(['fixture-apples']);
            await settings.wishlistPromise;
        });
        const wishlist = await screen.findByRole('button', { name: 'fixture-apples saved' });
        expect(screen.getByRole('checkbox', { name: label('Apples') })).toBe(checkbox);
        expect(checkbox).toBeChecked();
        await userEvent.click(wishlist);
        expect(screen.getByRole('button', { name: 'fixture-apples unsaved' })).toBeInTheDocument();
    });

    test('keeps the cart usable and exposes the fallback wishlist action if the seed fails', async () => {
        let fail!: (error: Error) => void;
        settings.wishlistPromise = new Promise((_resolve, reject) => {
            fail = reject;
        });
        renderCart();
        await enterSelection();
        const checkbox = screen.getByRole('checkbox', { name: label('Apples') });
        await userEvent.click(checkbox);
        await act(async () => {
            fail(new Error('wishlist unavailable'));
            await settings.wishlistPromise?.catch(() => undefined);
        });
        expect(await screen.findByRole('button', { name: 'fixture-apples unsaved' })).toBeVisible();
        expect(screen.getByRole('checkbox', { name: label('Apples') })).toBe(checkbox);
        expect(checkbox).toBeChecked();
    });

    test('preserves focus moved to a surviving item while a partial removal is pending', async () => {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const user = userEvent.setup();
        const { action } = renderCart(undefined, undefined, false, gate);
        await enterSelection();
        await user.click(screen.getByRole('checkbox', { name: label('Bread') }));
        await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.remove }));
        await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.confirmAction }));
        await waitFor(() => expect(action).toHaveBeenCalledOnce());
        const survivor = screen.getAllByRole('link', { name: 'Milk' })[0];
        survivor.focus();
        expect(survivor).toHaveFocus();
        await act(async () => {
            release();
            await gate;
        });
        await waitFor(() => expect(screen.queryByText('Bread', { exact: true })).not.toBeInTheDocument());
        expect(survivor).toHaveFocus();
    });

    test('publishes a native-shaped local result and removes selected rows through real loader revalidation', async () => {
        const user = userEvent.setup();
        const { data, initialBasket, initialProducts, loader, action, router } = renderCart();
        await enterSelection();
        await user.click(screen.getByRole('checkbox', { name: label('Apples') }));
        await user.click(screen.getByRole('checkbox', { name: label('Bread') }));
        await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.remove }));
        await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.confirmAction }));
        await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(router.state.navigation.state).toBe('idle'));
        await waitFor(() => expect(screen.queryByText('Apples', { exact: true })).not.toBeInTheDocument());
        expect(screen.queryByText('Bread', { exact: true })).not.toBeInTheDocument();
        expect(screen.getByText('Milk', { exact: true })).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName(t('cart:itemCount', { count: 1 }));
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
            process.env.VERTICAL === 'grocery'
                ? t('cart:headingCount', { count: 1 })
                : t('cart:itemCount', { count: 1 })
        );
        await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
        expect(await screen.findByRole('button', { name: cartFulfillmentEnUS.selection.select })).toBeEnabled();
        expect(router.state.loaderData.cart.basket).toBe(data.basket);
        expect(data.basket).not.toBe(initialBasket);
        expect(data.productsByItemId).toBe(initialProducts);
        expect(data.basket.productItems).toEqual([initialBasket.productItems?.[0]]);
        expect(data.basket.productItems?.[0]).toMatchObject({
            quantity: 2,
            gift: true,
        });
        expect(loader).toHaveBeenCalledTimes(2);
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'keeps an active selection stable if navigation finishes late',
        async () => {
            let finish!: (root: unknown) => void;
            settings.catalogGrouping = true;
            settings.navigationRoot = new Promise((resolve) => {
                finish = resolve;
            });
            const user = userEvent.setup();
            renderCart();
            await enterSelection();
            const checkbox = screen.getByRole('checkbox', { name: label('Apples') });
            await user.click(checkbox);
            expect(checkbox).toBeChecked();
            await act(async () => {
                finish({ id: 'root', categories: [{ id: 'produce', c_showInMenu: true }] });
                await settings.navigationRoot;
            });
            expect(screen.getByRole('checkbox', { name: label('Apples') })).toBe(checkbox);
            expect(checkbox).toBeChecked();
            expect(checkbox).toHaveFocus();
            expect(await screen.findByRole('heading', { name: 'Produce' })).toBeInTheDocument();
        }
    );

    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'preserves header focus when a delayed remove all completes',
        async () => {
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            const headerButton = document.createElement('button');
            headerButton.textContent = 'Header control';
            document.body.append(headerButton);
            try {
                const user = userEvent.setup();
                const { action } = renderCart(undefined, undefined, false, gate);
                await enterSelection();
                await user.click(screen.getByRole('checkbox', { name: cartFulfillmentEnUS.selection.all }));
                await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.remove }));
                await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.confirmAction }));
                await waitFor(() => expect(action).toHaveBeenCalledOnce());
                headerButton.focus();
                expect(headerButton).toHaveFocus();
                await act(async () => {
                    release();
                    await gate;
                });
                await screen.findByRole('heading', { name: 'Your basket is empty' });
                expect(headerButton).toHaveFocus();
            } finally {
                headerButton.remove();
            }
        }
    );

    test('focuses the empty cart message after removing every selected line', async () => {
        const user = userEvent.setup();
        renderCart();
        await enterSelection();
        await user.click(screen.getByRole('checkbox', { name: cartFulfillmentEnUS.selection.all }));
        await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.remove }));
        await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.confirmAction }));
        const emptyMessage = process.env.VERTICAL === 'grocery' ? 'Your basket is empty' : t('cart:empty.title');
        const heading = await screen.findByRole('heading', { name: emptyMessage });
        await waitFor(() => expect(heading).toHaveFocus());
    });

    test.each([
        'mixed',
        'measured',
    ])('preserves empty-cart focus in %s carts when the response arrives before revalidation', async (kind) => {
        const user = userEvent.setup();
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const fixture = createSelectionCartFixture();
        if (kind === 'measured') {
            Object.values(fixture.productsByItemId).forEach((product) => {
                product.unit = 'kg';
            });
        }
        const { action, data } = renderCart(fixture, gate);
        await enterSelection();
        await user.click(screen.getByRole('checkbox', { name: cartFulfillmentEnUS.selection.all }));
        await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.remove }));
        await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.confirmAction }));
        await waitFor(() => expect(action).toHaveBeenCalledOnce());
        const emptyMessage = process.env.VERTICAL === 'grocery' ? 'Your basket is empty' : t('cart:empty.title');
        if (process.env.VERTICAL === 'grocery') {
            const heading = await screen.findByRole('heading', { name: emptyMessage });
            await waitFor(() => expect(heading).toHaveFocus());
        } else {
            await waitFor(() =>
                expect(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.select })).toBeDisabled()
            );
            expect(screen.queryByRole('heading', { name: emptyMessage })).not.toBeInTheDocument();
        }
        if (kind === 'measured' && process.env.VERTICAL === 'grocery') {
            // The real cart loader returns an empty product map after the final line is removed.
            data.productsByItemId = {};
        }
        await act(async () => {
            release();
            await gate;
        });
        const finalEmptyMessage =
            kind === 'measured' && process.env.VERTICAL === 'grocery' ? t('cart:empty.title') : emptyMessage;
        const heading = await screen.findByRole('heading', { name: finalEmptyMessage });
        await waitFor(() => expect(heading).toHaveFocus());
    });
    test.skipIf(process.env.VERTICAL !== 'grocery')(
        'does not pull focus back after the shopper moves it while revalidation is delayed',
        async () => {
            const user = userEvent.setup();
            let release = () => {};
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            const fixture = createSelectionCartFixture();
            Object.values(fixture.productsByItemId).forEach((product) => {
                product.unit = 'kg';
            });
            const { data } = renderCart(fixture, gate);
            await enterSelection();
            await user.click(screen.getByRole('checkbox', { name: cartFulfillmentEnUS.selection.all }));
            await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.remove }));
            await user.click(screen.getByRole('button', { name: cartFulfillmentEnUS.selection.confirmAction }));
            const heading = await screen.findByRole('heading', { name: 'Your basket is empty' });
            await waitFor(() => expect(heading).toHaveFocus());
            const continueLink = screen.getByRole('link', { name: /keep shopping/i });
            continueLink.focus();
            expect(continueLink).toHaveFocus();
            data.productsByItemId = {};
            await act(async () => {
                release();
                await gate;
            });
            const finalHeading = await screen.findByRole('heading', { name: t('cart:empty.title') });
            expect(finalHeading).not.toHaveFocus();
            expect(screen.getByRole('link', { name: t('cart:empty.continueShopping') })).toHaveFocus();
        }
    );
});
