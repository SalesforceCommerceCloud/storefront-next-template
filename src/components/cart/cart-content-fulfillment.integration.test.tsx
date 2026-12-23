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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, useLoaderData } from 'react-router';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import type { ShopperBasketsV2, ShopperProducts } from '@/scapi';
import type { AppConfig } from '@/types/config';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { mockConfig } from '@/test-utils/config';
import BasketProvider from '@/providers/basket';
import { uiConfig } from '@/lib/config.ui';
import {
    getCartLayout,
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    type CartLayoutConfig,
} from '@/lib/cart/cart-layout';
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
import { shouldRevalidate as shouldRevalidateCart } from '@/lib/revalidation/routes/cart';
import cartFulfillmentENGB from '@/lib/cart/locales/en-GB.json';
import enGB from '@/locales/en-GB/translations.json';
import type { CartFulfillmentContext } from './cart-fulfillment-summary';
import CartContent from './cart-content';
import { createSelectionCartFixture } from '@/components/cart/__mocks__/selection-cart';
import SharedCartContent from './base-cart-content';
// @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { useLayoutEffect } from 'react';
import CartSlotBridge from '@/components/cart/cart-slot-bridge';
import { CartSlotOwner } from '@/extensions/delivery-slots/components/cart-slot-owner';
import { projectCartSlot } from '@/lib/cart/cart-slot-context';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { useStoreLocatorApi } from '@/extensions/store-locator/providers/store-locator';
const slotOwner = vi.hoisted(() => ({ read: vi.fn(), panel: vi.fn() }));
vi.mock('@/extensions/delivery-slots/lib/pre-selected-slot-cookie', async (original) => ({
    ...(await original<typeof import('@/extensions/delivery-slots/lib/pre-selected-slot-cookie')>()),
    readPreSelectedSlot: slotOwner.read,
}));
vi.mock('@/extensions/delivery-slots/components/StoreSlotPanel', () => ({
    default: (props: { open: boolean; onClose: () => void; basketId?: string }) => {
        slotOwner.panel(props);
        if (!props.open) return null;
        return (
            <div role="dialog" aria-label="Store slot editor">
                <button onClick={props.onClose}>Cancel slot change</button>
            </div>
        );
    },
}));
const heldOwnerSlot = {
    slotId: 'owner-held-slot',
    storeId: 'fixture-store-A',
    window: '2030-06-05T10:00:00Z--2030-06-05T12:00:00Z',
    methodId: 'store-slots-standard',
    mode: 'deliver',
    timezone: 'Europe/London',
};
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
function SeedBookedStore() {
    const api = useStoreLocatorApi();
    useLayoutEffect(() => {
        api.getState().setSelectedStoreInfo({
            id: heldOwnerSlot.storeId,
            name: 'Fixture Market A',
            inventoryId: 'fixture-inventory-A',
        });
    }, [api]);
    return null;
}
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
// @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

// @sfdc-extension-block-start SFDC_EXT_BOPIS
const pickupFixture = vi.hoisted(() => ({
    stores: undefined as Map<string, { id: string; name: string }> | undefined,
}));
vi.mock('@/extensions/bopis/context/pickup-context', async (original) => {
    const actual = await original<typeof import('@/extensions/bopis/context/pickup-context')>();
    return {
        ...actual,
        usePickup: () => {
            const context = actual.usePickup();
            return pickupFixture.stores ? { ...context, pickupStores: pickupFixture.stores } : context;
        },
    };
});
// @sfdc-extension-block-end SFDC_EXT_BOPIS

// Exercise the real cart, native inventory validator, rows, remove confirmation,
// auth fetcher and checkout summaries. Only unrelated resources
// and toast presentation are excluded from this fulfillment integration boundary.
vi.mock('@/providers/auth', async (original) => ({
    ...(await original<typeof import('@/providers/auth')>()),
    useAuth: () => ({ userType: 'registered', authContextVersion: 'test' }),
}));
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
vi.mock('@/hooks/use-deferred-render', () => ({ useDeferredRenderSequence: () => 0 }));
vi.mock('@/components/toast', () => ({ useToast: () => ({ addToast: vi.fn() }) }));
// @sfdc-extension-block-start SFDC_EXT_RATINGS_REVIEWS
vi.mock('@/extensions/ratings-reviews/providers/product-reviews-context', () => ({
    ProductReviewsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useProductReviews: () => ({
        reviewsSummary: null,
        reviewsSummaryLoading: false,
        reviews: [],
        reviewsLoading: false,
        loadReviewsIfNeeded: () => undefined,
        aiSummary: '',
        addReviewOptimistic: () => undefined,
        removeReviewOptimistic: () => undefined,
        expandReviews: () => undefined,
        registerExpand: () => undefined,
        registerOnExpanded: () => undefined,
        triggerOnExpanded: () => undefined,
    }),
}));
// @sfdc-extension-block-end SFDC_EXT_RATINGS_REVIEWS

type Basket = ShopperBasketsV2.schemas['Basket'];
type Product = ShopperProducts.schemas['Product'];
const noBonus = Promise.resolve({});
const product = (id: string, name: string, ats = 20): Product => ({
    id,
    name,
    type: { item: true },
    currency: 'GBP',
    price: 3,
    unit: 'ea',
    minOrderQuantity: 1,
    stepQuantity: 1,
    inventory: { id: 'site-inventory', ats, stockLevel: ats, orderable: ats > 0 },
});
const milk = product('milk', 'Meadow milk');
const bread = product('bread', 'Orchard bread');
const initialBasket: Basket = {
    basketId: 'fulfillment-integration',
    currency: 'GBP',
    productTotal: 40,
    productSubTotal: 99,
    orderTotal: 999,
    lastModified: '2026-12-02T19:00:00Z',
    shipments: [{ shipmentId: 'delivery' }],
    productItems: [
        {
            itemId: 'milk-line',
            productId: milk.id,
            productName: milk.name,
            quantity: 1,
            price: 3,
            basePrice: 3,
            shipmentId: 'delivery',
        },
        {
            itemId: 'bread-line',
            productId: bread.id,
            productName: bread.name,
            quantity: 1,
            price: 3,
            basePrice: 3,
            shipmentId: 'delivery',
        },
    ],
};
function renderCart({
    value = initialBasket,
    products = { 'milk-line': milk, 'bread-line': bread } as Record<string, Product>,
    availability = true,
    fulfillmentContext,
    sharedCart = false,
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    slotBridge,
}: {
    value?: Basket;
    products?: Record<string, Product>;
    availability?: boolean;
    fulfillmentContext?: CartFulfillmentContext;
    sharedCart?: boolean;
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    slotBridge?: { enabled: boolean };
} = {}) {
    let basket = structuredClone(value);
    let currentProducts = products;
    const removeCalls: Array<{ method: string; input: Record<string, FormDataEntryValue> }> = [];
    const config: AppConfig = {
        ...mockConfig,
        // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
        ...(slotBridge
            ? {
                  deliverySlots: {
                      enabled: slotBridge.enabled,
                      mode: 'store' as const,
                      provider: 'bff' as const,
                      horizonDays: 14,
                      holdDurationMinutes: 30,
                      countdownThresholdMinutes: 5,
                      maxBookingsPerCustomer: 2,
                  },
              }
            : {}),
        // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
        pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, removeAction: '/fulfillment/remove' } },
        features: {
            ...mockConfig.features,
            deliveryProgress: { enabled: true },
            storeAvailability: {
                enabled: availability,
            },
        },
    };
    function Page() {
        const data = useLoaderData<{ basket: Basket }>();
        const ActiveCart = sharedCart ? SharedCartContent : CartContent;
        const content = (context = fulfillmentContext) => (
            <ActiveCart
                basket={data.basket}
                productsByItemId={currentProducts}
                bonusProductsById={{}}
                fulfillmentContext={context}
                ruleBasedBonusProductsPromise={noBonus}
            />
        );
        const children = (() => {
            // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
            if (slotBridge) {
                return (
                    <>
                        {/* @sfdc-extension-line SFDC_EXT_STORE_LOCATOR */}
                        <SeedBookedStore />
                        <CartSlotOwner>
                            <CartSlotBridge
                                initialSlot={projectCartSlot(heldOwnerSlot)}
                                basketId={data.basket.basketId}>
                                {content}
                            </CartSlotBridge>
                        </CartSlotOwner>
                    </>
                );
            }
            // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
            return content();
        })();
        return (
            <AllProvidersWrapper config={config} currency="GBP">
                <BasketProvider basket={data.basket} snapshot={null}>
                    {children}
                </BasketProvider>
            </AllProvidersWrapper>
        );
    }
    const router = createMemoryRouter(
        [
            {
                path: '/cart',
                loader: () => ({ basket }),
                Component: Page,
                HydrateFallback: () => <p>Loading cart</p>,
                // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
                ...(slotBridge ? { shouldRevalidate: shouldRevalidateCart } : {}),
            },
            {
                path: '/fulfillment/remove',
                action: async ({ request }) => {
                    const input = Object.fromEntries(await request.formData());
                    removeCalls.push({ method: request.method, input });
                    basket = {
                        ...basket,
                        productItems: basket.productItems?.filter((item) => item.itemId !== input.itemId),
                        lastModified: '2026-12-02T19:00:01Z',
                    };
                    return { success: true, basket };
                },
            },
        ],
        { initialEntries: ['/cart'] }
    );
    const view = render(<RouterProvider router={router} />);
    return {
        ...view,
        router,
        removeCalls,
        setProducts: (next: Record<string, Product>) => {
            currentProducts = next;
        },
    };
}
const unavailable = () => screen.queryByRole('heading', { name: cartFulfillmentENGB.unavailable.heading });
const mobileSummaryHeading = (count: number) =>
    process.env.VERTICAL === 'grocery'
        ? `Estimated total · ${count} product ${count === 1 ? 'line' : 'lines'}`
        : getTranslation().t('cart:summary.mobileHeading', { count });
async function ready() {
    await screen.findByTestId('sf-cart-container');
}
function element(container: HTMLElement, selector: string) {
    const match = container.querySelector<HTMLElement>(selector);
    if (!match) throw new Error(`Expected rendered cart region: ${selector}`);
    return match;
}
function collapsedMobileSummary(container: HTMLElement) {
    const panel = element(container, '[data-testid="sf-cart-mobile-summary-panel"]');
    expect(within(panel).getByRole('button', { name: mobileSummaryHeading(2) })).toHaveAttribute(
        'aria-expanded',
        'false'
    );
    const desktop = element(container, '[data-slot="order-summary"]');
    const mobile = Array.from(container.querySelectorAll<HTMLElement>('[data-slot="cart-fulfillment-summary"]')).find(
        (summary) => !desktop.contains(summary)
    );
    if (!mobile) throw new Error('Expected mobile cart fulfillment summary');
    expect(panel).not.toContainElement(mobile);
    expect(mobile).toHaveClass('md:hidden');
    expect(
        mobile.compareDocumentPosition(screen.getByTestId('sf-product-item-milk')) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    return mobile;
}
const cartPresentationConfig = uiConfig.pages.cart as typeof uiConfig.pages.cart & {
    fulfillmentPresentation?: 'standard' | 'compact';
};
const initialFulfillmentPresentation = cartPresentationConfig.fulfillmentPresentation;
beforeEach(() => {
    cartPresentationConfig.fulfillmentPresentation = 'compact';
    document.documentElement.style.removeProperty('scroll-padding-bottom');
    document.documentElement.style.removeProperty('--cart-mobile-summary-spacer');
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    slotOwner.read.mockReturnValue(heldOwnerSlot);
    slotOwner.panel.mockClear();
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
});
afterEach(() => {
    cleanup();
    cartPresentationConfig.fulfillmentPresentation = initialFulfillmentPresentation;
    vi.restoreAllMocks();
});

describe('full CartContent fulfillment integration', () => {
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    it('opens the existing slot editor from the unbooked cart prompt', async () => {
        slotOwner.read.mockReturnValue(null);
        const user = userEvent.setup();
        const app = renderCart({ slotBridge: { enabled: true } });
        await ready();
        const summary = within(element(app.container, '[data-slot="order-summary"]'));
        const prompt = await summary.findByRole('button', { name: /choose a delivery or collection slot/i });
        expect(prompt).toHaveAttribute('data-state', 'unbooked');
        await user.click(prompt);
        expect(await screen.findByRole('dialog', { name: 'Store slot editor' })).toBeVisible();
        await user.click(screen.getByRole('button', { name: 'Cancel slot change' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(prompt).toHaveFocus();
    });

    it('connects both cart summaries to one owner picker and preserves the held slot on cancel without booking writes', async () => {
        const user = userEvent.setup();
        const fetch = vi.spyOn(globalThis, 'fetch');
        const app = renderCart({ slotBridge: { enabled: true } });
        await ready();
        await waitFor(() =>
            expect(screen.getAllByRole('button', { name: /Delivery.*Wednesday.*Change/ })).toHaveLength(2)
        );
        const cards = app.container.querySelectorAll('[data-slot="cart-slot-card"]');
        expect(cards).toHaveLength(2);
        expect(cards[0]).toHaveTextContent('Wed');
        expect(slotOwner.panel).not.toHaveBeenCalled();
        await user.click(
            within(element(app.container, '[data-slot="order-summary"]')).getByRole('button', {
                name: /Delivery.*Change/,
            })
        );
        expect(await screen.findAllByRole('dialog', { name: 'Store slot editor' })).toHaveLength(1);
        expect(slotOwner.panel).toHaveBeenLastCalledWith(expect.objectContaining({ basketId: initialBasket.basketId }));
        await user.click(screen.getByRole('button', { name: 'Cancel slot change' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(app.container.querySelectorAll('[data-slot="cart-slot-card"]')).toHaveLength(2);
        expect(cards[0]).toHaveTextContent('Wed');
        expect(app.removeCalls).toHaveLength(0);
        expect(fetch).not.toHaveBeenCalled();
    });

    it.skipIf(process.env.VERTICAL !== 'grocery')(
        'shows native measured pricing with a booked slot without booking writes',
        async () => {
            const data = createSelectionCartFixture();
            const fetch = vi.spyOn(globalThis, 'fetch');
            const app = renderCart({
                value: data.basket,
                products: data.productsByItemId,
                slotBridge: { enabled: true },
            });
            await screen.findByText('Apples', { exact: true });
            expect(await screen.findAllByRole('button', { name: /Delivery.*Wednesday.*Change/ })).toHaveLength(2);
            expect(screen.getByText('£1.50')).toBeVisible();
            expect(app.removeCalls).toHaveLength(0);
            expect(fetch).not.toHaveBeenCalled();
        }
    );

    it('preserves selected cart rows through booked and cleared slot events', async () => {
        const cartLayout: CartLayoutConfig = uiConfig.pages.cart;
        const previous = cartLayout.bulkSelection;
        cartLayout.bulkSelection = true;
        try {
            const user = userEvent.setup();
            const app = renderCart({ slotBridge: { enabled: true } });
            await ready();
            await user.click(await screen.findByRole('button', { name: cartFulfillmentENGB.selection.select }));
            const checkbox = screen.getByRole('checkbox', {
                name: enGB.cart.selection.item.replace('{{name}}', milk.name ?? ''),
            });
            await user.click(checkbox);
            expect(checkbox).toBeChecked();
            expect(checkbox).toHaveFocus();
            act(() => {
                slotOwner.read.mockReturnValue({ ...heldOwnerSlot, mode: 'collect', timezone: 'Europe/Paris' });
                window.dispatchEvent(new Event('sfcc:delivery-slot-booked'));
            });
            expect(app.container.querySelectorAll('[data-slot="cart-slot-card"]')).toHaveLength(2);
            expect(
                screen.getByRole('checkbox', { name: enGB.cart.selection.item.replace('{{name}}', milk.name ?? '') })
            ).toBe(checkbox);
            expect(checkbox).toBeChecked();
            expect(checkbox).toHaveFocus();
            act(() => {
                slotOwner.read.mockReturnValue(null);
                window.dispatchEvent(new Event('sfcc:delivery-slot-cleared'));
            });
            expect(
                app.container.querySelector('[data-slot="cart-slot-card"][data-state="booked"]')
            ).not.toBeInTheDocument();
            expect(
                app.container.querySelector('[data-slot="cart-slot-card"][data-state="unbooked"]')
            ).toBeInTheDocument();
            expect(
                screen.getByRole('checkbox', { name: enGB.cart.selection.item.replace('{{name}}', milk.name ?? '') })
            ).toBe(checkbox);
            expect(checkbox).toBeChecked();
            expect(checkbox).toHaveFocus();
        } finally {
            cartLayout.bulkSelection = previous;
        }
    });

    it('preserves the selected row when the real slot editor opens, closes, and browser navigation changes it', async () => {
        const cartLayout: CartLayoutConfig = uiConfig.pages.cart;
        const previous = cartLayout.bulkSelection;
        cartLayout.bulkSelection = true;
        try {
            const user = userEvent.setup();
            const app = renderCart({ slotBridge: { enabled: true } });
            await ready();
            await user.click(await screen.findByRole('button', { name: cartFulfillmentENGB.selection.select }));
            const checkbox = screen.getByRole('checkbox', {
                name: enGB.cart.selection.item.replace('{{name}}', milk.name ?? ''),
            });
            await user.click(checkbox);
            expect(checkbox).toBeChecked();
            const changeButtons = await screen.findAllByRole('button', { name: /Delivery.*Wednesday.*Change/ });
            await user.click(changeButtons[0]);
            expect(await screen.findByRole('dialog', { name: 'Store slot editor' })).toBeVisible();
            expect(
                screen.getByRole('checkbox', { name: enGB.cart.selection.item.replace('{{name}}', milk.name ?? '') })
            ).toBe(checkbox);
            expect(checkbox).toBeChecked();
            await act(async () => {
                await app.router.navigate(-1);
            });
            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
            expect(checkbox).toBeChecked();
            expect(
                screen.getByRole('checkbox', { name: enGB.cart.selection.item.replace('{{name}}', milk.name ?? '') })
            ).toBe(checkbox);
            await act(async () => {
                await app.router.navigate(1);
            });
            expect(await screen.findByRole('dialog', { name: 'Store slot editor' })).toBeVisible();
            expect(checkbox).toBeChecked();
            await user.click(screen.getByRole('button', { name: 'Cancel slot change' }));
            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
            expect(checkbox).toBeChecked();
        } finally {
            cartLayout.bulkSelection = previous;
        }
    });

    it('remaps the owner booking and clears both real cart summaries from the same event source', async () => {
        const app = renderCart({ slotBridge: { enabled: true } });
        await ready();
        act(() => {
            slotOwner.read.mockReturnValue({ ...heldOwnerSlot, mode: 'collect', timezone: 'Europe/Paris' });
            window.dispatchEvent(new Event('sfcc:delivery-slot-booked'));
        });
        const cards = app.container.querySelectorAll('[data-slot="cart-slot-card"]');
        expect(cards).toHaveLength(2);
        cards.forEach((card) => expect(card).toHaveTextContent('Collection'));
        act(() => {
            slotOwner.read.mockReturnValue(null);
            window.dispatchEvent(new Event('sfcc:delivery-slot-cleared'));
        });
        expect(
            app.container.querySelector('[data-slot="cart-slot-card"][data-state="booked"]')
        ).not.toBeInTheDocument();
        expect(app.container.querySelector('[data-slot="cart-slot-card"][data-state="unbooked"]')).toBeInTheDocument();
        expect(app.removeCalls).toHaveLength(0);
    });

    it('keeps the slot owner dormant when disabled while the real cart stays usable', async () => {
        slotOwner.read.mockClear();
        const app = renderCart({ slotBridge: { enabled: false } });
        await ready();
        expect(screen.getByTestId('sf-product-item-milk')).toBeInTheDocument();
        expect(app.container.querySelector('[data-slot="cart-slot-card"]')).not.toBeInTheDocument();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(slotOwner.read).not.toHaveBeenCalled();
        expect(slotOwner.panel).not.toHaveBeenCalled();
    });
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    it('keeps opt-out presentation and the existing native inventory checkout guard', async () => {
        renderCart({
            availability: false,
            products: { 'milk-line': product('milk', milk.name ?? '', 0), 'bread-line': bread },
        });
        await ready();
        expect(unavailable()).not.toBeInTheDocument();
        expect(await screen.findAllByTestId('sf-product-item-milk')).toHaveLength(1);
        expect(screen.getAllByTestId('sf-product-item-bread')).toHaveLength(1);
        expect(screen.queryByRole('button', { name: /Find a swap/ })).not.toBeInTheDocument();
        const checkout = screen.getAllByRole('button', { name: enGB.cart.checkout.continueToCheckout });
        expect(checkout).toHaveLength(2);
        checkout.forEach((button) => expect(button).toBeDisabled());
        expect(screen.getAllByText(enGB.cart.inventory.blockMessage)).toHaveLength(2);
    });
    it('does not invent unavailable issues for in-stock or partially enriched native lines', async () => {
        const partial = {
            ...initialBasket,
            productItems: [
                ...(initialBasket.productItems ?? []),
                {
                    itemId: 'partial-line',
                    productId: 'partial',
                    productName: 'Native line without details',
                    quantity: 1,
                    price: 3,
                    basePrice: 3,
                    shipmentId: 'delivery',
                },
            ],
        };
        renderCart({ value: partial, sharedCart: true });
        await ready();
        expect(unavailable()).not.toBeInTheDocument();
        expect(screen.getByTestId('sf-product-item-partial')).toBeInTheDocument();
        expect(screen.getAllByRole('link', { name: enGB.cart.checkout.continueToCheckout })).toHaveLength(2);
    });
    it('describes missing ATS neutrally, preserves the checkout gate, and recovers on fresh stock', async () => {
        const app = renderCart({
            products: {
                'milk-line': { ...milk, inventory: { id: 'site-inventory', orderable: true } },
                'bread-line': bread,
            },
        });
        await ready();
        expect(
            screen.queryByRole('heading', { name: cartFulfillmentENGB.unavailable.heading })
        ).not.toBeInTheDocument();
        expect(screen.getByTestId('sf-product-item-milk')).toBeVisible();
        expect(screen.getAllByText(cartFulfillmentENGB.unavailable.availabilityUnknown)).toHaveLength(2);
        expect(
            screen
                .getAllByRole('button', { name: enGB.cart.checkout.continueToCheckout })
                .every((button) => button.hasAttribute('disabled'))
        ).toBe(true);
        app.setProducts({ 'milk-line': milk, 'bread-line': bread });
        await act(async () => {
            await app.router.revalidate();
        });
        await waitFor(() =>
            expect(screen.queryByText(cartFulfillmentENGB.unavailable.availabilityUnknown)).not.toBeInTheDocument()
        );
        expect(screen.getAllByRole('link', { name: enGB.cart.checkout.continueToCheckout })).toHaveLength(2);
    });
    it('groups native inventory issues and removes the unavailable item', async () => {
        const user = userEvent.setup();
        const app = renderCart({
            products: { 'milk-line': product('milk', milk.name ?? '', 0), 'bread-line': bread },
        });
        await ready();
        expect(screen.getByRole('heading', { name: cartFulfillmentENGB.unavailable.heading })).toBeVisible();
        const row = screen.getByTestId('sf-product-item-milk').closest('li');
        if (!row) throw new Error('Expected a cart row');
        expect(row).toHaveAccessibleDescription(cartFulfillmentENGB.unavailable.heading);
        expect(screen.getByTestId('sf-product-item-bread').closest('li')).not.toHaveAccessibleDescription(
            cartFulfillmentENGB.unavailable.heading
        );
        expect(
            within(row).getByRole('heading', {
                name: milk.name,
                level: getCartLayout(uiConfig.pages.cart).departmentOrder.length ? 4 : 3,
            })
        ).toBeInTheDocument();
        expect(screen.getByText(cartFulfillmentENGB.unavailable.descriptionRemove)).toBeVisible();
        expect(within(row).getAllByTestId('sf-product-item-milk')).toHaveLength(1);
        expect(within(row).getByText(cartFulfillmentENGB.unavailable.itemUnavailable)).toBeVisible();
        expect(within(row).queryByRole('spinbutton')).not.toBeInTheDocument();
        expect(within(row).queryByText(enGB.cart.lineItem.giftLabel)).not.toBeInTheDocument();
        expect(within(row).queryByText(/wishlist/i)).not.toBeInTheDocument();
        expect(within(row).queryByTestId('sf-product-item-bread')).not.toBeInTheDocument();

        await user.click(within(row).getByTestId('remove-item-milk-line'));
        const confirmation = await screen.findByRole('alertdialog', { name: enGB.removeItem.confirmTitle });
        await user.click(within(confirmation).getByRole('button', { name: enGB.removeItem.confirmAction }));
        await waitFor(() => expect(app.removeCalls).toHaveLength(1));
        expect(app.removeCalls[0].method).toBe('POST');
        expect(app.removeCalls[0].input.itemId).toBe('milk-line');
        await waitFor(() => expect(unavailable()).not.toBeInTheDocument());
        expect(screen.getByTestId('sf-product-item-bread')).toBeInTheDocument();
        expect(screen.getAllByRole('link', { name: enGB.cart.checkout.continueToCheckout })).toHaveLength(2);
    });
    it('keeps the same focused row when inventory moves it into and out of unavailable items', async () => {
        const products = { 'milk-line': milk, 'bread-line': bread };
        const app = renderCart({ products });
        await ready();
        const row = screen.getByTestId('sf-product-item-milk').closest('li');
        if (!row) throw new Error('Expected a cart row');
        const control = within(row).getByTestId('remove-item-milk-line');
        control.focus();
        app.setProducts({ ...products, 'milk-line': product('milk', milk.name ?? '', 0) });
        await act(async () => {
            await app.router.revalidate();
        });
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: cartFulfillmentENGB.unavailable.heading })).toBeVisible()
        );
        expect(screen.getByTestId('sf-product-item-milk').closest('li')).toBe(row);
        expect(row).toHaveAccessibleDescription(cartFulfillmentENGB.unavailable.heading);
        expect(control).toHaveFocus();
        app.setProducts(products);
        await act(async () => {
            await app.router.revalidate();
        });
        await waitFor(() => expect(unavailable()).not.toBeInTheDocument());
        expect(screen.getByTestId('sf-product-item-milk').closest('li')).toBe(row);
        expect(control).toHaveFocus();
    });
    it('hides quantity controls for unavailable items in standard presentation', async () => {
        cartPresentationConfig.fulfillmentPresentation = 'standard';
        renderCart({ products: { 'milk-line': product('milk', milk.name ?? '', 0), 'bread-line': bread } });
        await ready();
        const row = screen.getByTestId('sf-product-item-milk');
        expect(within(row).getByText(cartFulfillmentENGB.unavailable.itemUnavailable)).toBeVisible();
        expect(within(row).queryByRole('spinbutton')).not.toBeInTheDocument();
        expect(within(row).getByTestId('remove-item-milk-line')).toBeEnabled();
    });
    it('keeps unavailable removal usable when swaps are disabled', async () => {
        renderCart({ products: { 'milk-line': product('milk', milk.name ?? '', 0), 'bread-line': bread } });
        await ready();
        expect(screen.getByRole('heading', { name: cartFulfillmentENGB.unavailable.heading })).toBeVisible();
        const row = screen.getByTestId('sf-product-item-milk').closest('li');
        if (!row) throw new Error('Expected a cart row');
        expect(row).toHaveAccessibleDescription(cartFulfillmentENGB.unavailable.heading);
        expect(within(row).getByTestId('remove-item-milk-line')).toBeEnabled();
        expect(within(row).queryByRole('button', { name: /Find a swap/ })).not.toBeInTheDocument();
        expect(screen.getByText(cartFulfillmentENGB.unavailable.descriptionRemove)).toBeVisible();
    });
    it('blocks both native checkout controls with distinct translated accessible reasons', async () => {
        renderCart({ products: { 'milk-line': product('milk', milk.name ?? '', 0), 'bread-line': bread } });
        await ready();
        const checkout = screen.getAllByRole('button', { name: enGB.cart.checkout.continueToCheckout });
        expect(checkout).toHaveLength(2);
        const reasons = checkout.map((button) => {
            expect(button).toBeDisabled();
            expect(button).toHaveAttribute('aria-disabled', 'true');
            const id = button.getAttribute('aria-describedby');
            expect(id).toBeTruthy();
            expect(document.getElementById(id ?? '')).toHaveTextContent(
                cartFulfillmentENGB.unavailable.checkoutBlockedRemove
            );
            return id;
        });
        expect(new Set(reasons).size).toBe(2);
        expect(screen.queryByRole('link', { name: enGB.cart.checkout.continueToCheckout })).not.toBeInTheDocument();
    });
    it.each([0, 40])('uses native qualifying merchandise %s in desktop and mobile progress', async (amount) => {
        const app = renderCart({
            value: {
                ...initialBasket,
                productTotal: 999,
                shipments: [{ shipmentId: 'delivery', shippingMethod: { id: 'standard' } }],
                approachingDiscounts: [
                    {
                        type: 'shipping',
                        shipmentId: 'delivery',
                        shippingMethods: [{ id: 'standard' }],
                        discount: { type: 'free' },
                        promotionLink: { promotionId: 'offer' },
                        conditionThreshold: 100,
                        merchandiseTotal: amount,
                    },
                ],
            },
        });
        await ready();
        const desktop = element(app.container, '[data-slot="order-summary"]');
        expect(await within(desktop).findByRole('progressbar')).toHaveAttribute('value', String(amount));
        const summary = within(desktop).getByTestId('sf-order-summary');
        const progress = within(summary).getByRole('progressbar');
        const total = within(summary).getByText(enGB.cart.summary.estimatedTotal);
        const checkout = within(summary).getByRole('link', { name: enGB.cart.checkout.continueToCheckout });
        expect(total.compareDocumentPosition(progress) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(progress.compareDocumentPosition(checkout) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        const mobile = await waitFor(() => collapsedMobileSummary(app.container));
        expect(await within(mobile).findByRole('progressbar')).toHaveAttribute('value', String(amount));
        const remaining = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(100 - amount);
        const expectedProgress = cartFulfillmentENGB.deliveryProgress.compactRemaining.replace('{{amount}}', remaining);
        expect(within(mobile).getByRole('progressbar')).toHaveAttribute('aria-valuetext', expectedProgress);
        expect(within(desktop).getByRole('progressbar')).toHaveAttribute('aria-valuetext', expectedProgress);
    });
    it.each([
        {
            name: 'multiple native delivery shipments',
            shipments: [{ shipmentId: 'delivery' }, { shipmentId: 'other-delivery' }],
            secondShipmentId: 'other-delivery',
        },
        { name: 'an unknown native shipment', shipments: [{ shipmentId: 'delivery' }], secondShipmentId: 'unknown' },
        {
            name: 'missing native shipment ownership',
            shipments: [{ shipmentId: 'delivery' }],
            secondShipmentId: undefined,
        },
    ])('suppresses progress for $name instead of inferring eligible shipment money', async ({
        shipments,
        secondShipmentId,
    }) => {
        renderCart({
            value: {
                ...initialBasket,
                productTotal: 110,
                shipments,
                productItems: initialBasket.productItems?.map((item, index) =>
                    index === 1 ? { ...item, shipmentId: secondShipmentId } : item
                ),
            },
        });
        await ready();
        expect(screen.getByTestId('sf-product-item-milk')).toBeInTheDocument();
        expect(screen.getByTestId('sf-product-item-bread')).toBeInTheDocument();
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
        expect(screen.queryByText(cartFulfillmentENGB.deliveryProgress.success)).not.toBeInTheDocument();
    });
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    it('retains unassigned lines alongside pickup and delivery with a resolved store', async () => {
        pickupFixture.stores = new Map([['store-1', { id: 'store-1', name: 'Neighbourhood store' }]]);
        try {
            const unassigned = {
                ...(initialBasket.productItems?.[0] ?? {}),
                itemId: 'unassigned-line',
                productId: 'unassigned',
                productName: 'Unassigned',
                shipmentId: undefined,
            };
            const value: Basket = {
                ...initialBasket,
                shipments: [{ shipmentId: 'delivery' }, { shipmentId: 'pickup', c_fromStoreId: 'store-1' }],
                productItems: [
                    initialBasket.productItems?.[0] ?? {},
                    {
                        ...(initialBasket.productItems?.[1] ?? {}),
                        shipmentId: 'pickup',
                        inventoryId: 'pickup-inventory',
                    },
                    unassigned,
                ],
            };
            renderCart({
                value,
                products: {
                    'milk-line': milk,
                    'bread-line': {
                        ...bread,
                        inventories: [{ id: 'pickup-inventory', ats: 20, stockLevel: 20, orderable: true }],
                    },
                    'unassigned-line': product('unassigned', 'Unassigned'),
                },
            });
            await ready();
            expect(screen.getAllByTestId('sf-product-item-milk')).toHaveLength(1);
            expect(screen.getAllByTestId('sf-product-item-bread')).toHaveLength(1);
            expect(screen.getAllByTestId('sf-product-item-unassigned')).toHaveLength(1);
            expect(screen.getByText('Neighbourhood store')).toBeVisible();
        } finally {
            pickupFixture.stores = undefined;
        }
    });
    it('retains pickup row focus when its store inventory becomes unavailable', async () => {
        pickupFixture.stores = new Map([['store-1', { id: 'store-1', name: 'Neighbourhood store' }]]);
        try {
            const pickupLine = {
                ...(initialBasket.productItems?.[1] ?? {}),
                shipmentId: 'pickup',
                inventoryId: 'pickup-inventory',
            };
            const value: Basket = {
                ...initialBasket,
                shipments: [{ shipmentId: 'delivery' }, { shipmentId: 'pickup', c_fromStoreId: 'store-1' }],
                productItems: [initialBasket.productItems?.[0] ?? {}, pickupLine],
            };
            const stocked = {
                ...bread,
                inventories: [{ id: 'pickup-inventory', ats: 20, stockLevel: 20, orderable: true }],
            };
            const app = renderCart({ value, products: { 'milk-line': milk, 'bread-line': stocked } });
            await ready();
            expect(screen.getByText('Neighbourhood store')).toBeVisible();
            const row = screen.getByTestId('sf-product-item-bread').closest('li');
            if (!row) throw new Error('Expected a cart row');
            const control = within(row).getByTestId('remove-item-bread-line');
            control.focus();
            app.setProducts({
                'milk-line': milk,
                'bread-line': {
                    ...stocked,
                    inventories: [{ id: 'pickup-inventory', ats: 0, stockLevel: 0, orderable: false }],
                },
            });
            await act(async () => {
                await app.router.revalidate();
            });
            await waitFor(() =>
                expect(screen.getByRole('heading', { name: cartFulfillmentENGB.unavailable.heading })).toBeVisible()
            );
            expect(screen.getByTestId('sf-product-item-bread').closest('li')).toBe(row);
            expect(row).toHaveAccessibleDescription(cartFulfillmentENGB.unavailable.heading);
            expect(control).toHaveFocus();
        } finally {
            pickupFixture.stores = undefined;
        }
    });
    it('renders every mixed shipment item once when pickup store details are unavailable', async () => {
        const value: Basket = {
            ...initialBasket,
            shipments: [{ shipmentId: 'delivery' }, { shipmentId: 'pickup', c_fromStoreId: 'unresolved-store' }],
            productItems: initialBasket.productItems?.map((line, index) => ({
                ...line,
                shipmentId: index ? 'pickup' : 'delivery',
                ...(index ? { inventoryId: 'pickup-inventory' } : {}),
            })),
        };
        renderCart({
            value,
            products: {
                'milk-line': milk,
                'bread-line': {
                    ...bread,
                    inventories: [{ id: 'pickup-inventory', ats: 20, stockLevel: 20, orderable: true }],
                },
            },
        });
        await ready();
        expect(screen.getAllByTestId('sf-product-item-milk')).toHaveLength(1);
        expect(screen.getAllByTestId('sf-product-item-bread')).toHaveLength(1);
        expect(screen.getByTestId('sf-product-item-milk').closest('ul')).toBe(
            screen.getByTestId('sf-product-item-bread').closest('ul')
        );
    });
    it('does not unlock free delivery from a £40 delivery shipment and £70 pickup shipment', async () => {
        renderCart({
            value: {
                ...initialBasket,
                productTotal: 110,
                shipments: [{ shipmentId: 'delivery' }, { shipmentId: 'pickup', c_fromStoreId: 'unresolved-store' }],
                productItems: initialBasket.productItems?.map((item, index) => ({
                    ...item,
                    price: index === 0 ? 40 : 70,
                    shipmentId: index === 0 ? 'delivery' : 'pickup',
                    ...(index === 1 ? { inventoryId: 'pickup-inventory' } : {}),
                })),
            },
            products: {
                'milk-line': milk,
                'bread-line': {
                    ...bread,
                    inventories: [{ id: 'pickup-inventory', ats: 20, stockLevel: 20, orderable: true }],
                },
            },
        });
        await ready();
        expect(screen.getByTestId('sf-product-item-milk')).toBeInTheDocument();
        expect(screen.getByTestId('sf-product-item-bread')).toBeInTheDocument();
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
        expect(screen.queryByText(cartFulfillmentENGB.deliveryProgress.success)).not.toBeInTheDocument();
    });
    it('suppresses delivery progress for native pickup-only lines even when their store enrichment is missing', async () => {
        const pickup: Basket = {
            ...initialBasket,
            shipments: [{ shipmentId: 'pickup', c_fromStoreId: 'unresolved-store' }],
            productItems: [
                { ...(initialBasket.productItems?.[0] ?? {}), shipmentId: 'pickup', inventoryId: 'pickup-inventory' },
            ],
        };
        const app = renderCart({
            value: pickup,
            products: {
                'milk-line': {
                    ...milk,
                    inventories: [{ id: 'pickup-inventory', ats: 20, stockLevel: 20, orderable: true }],
                },
            },
        });
        await ready();
        expect(screen.getByTestId('sf-product-item-milk')).toBeInTheDocument();
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
        const panel = element(app.container, '[data-testid="sf-cart-mobile-summary-panel"]');
        expect(within(panel).getByRole('button', { name: mobileSummaryHeading(1) })).toHaveAttribute(
            'aria-expanded',
            'false'
        );
        expect(within(panel).queryByRole('progressbar')).not.toBeInTheDocument();
    });
    it('preserves native pickup inventory on unavailable rows while site stock is available', async () => {
        const pickup: Basket = {
            ...initialBasket,
            shipments: [{ shipmentId: 'pickup', c_fromStoreId: 'unresolved-store' }],
            productItems: [
                {
                    ...(initialBasket.productItems?.[0] ?? {}),
                    quantity: 2,
                    shipmentId: 'pickup',
                    inventoryId: 'pickup-inventory',
                },
            ],
        };
        renderCart({
            value: pickup,
            products: {
                'milk-line': {
                    ...milk,
                    inventories: [{ id: 'pickup-inventory', ats: 1, stockLevel: 1, orderable: true }],
                },
            },
        });
        await ready();
        expect(screen.getByRole('heading', { name: cartFulfillmentENGB.unavailable.heading })).toBeVisible();
        const row = screen.getByTestId('sf-product-item-milk');
        expect(row.closest('li')).toHaveAccessibleDescription(cartFulfillmentENGB.unavailable.heading);
        expect(within(row).queryByRole('button', { name: /Increment/ })).not.toBeInTheDocument();
    });
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    it('opens trusted slot context on desktop and above the cart while the mobile footer stays collapsed', async () => {
        const user = userEvent.setup();
        const openContext = vi.fn();
        const app = renderCart({
            fulfillmentContext: {
                bookedSlot: {
                    id: 'trusted-slot',
                    mode: 'delivery',
                    startTime: '2030-06-05T10:00:00Z',
                    endTime: '2030-06-05T12:00:00Z',
                    timeZone: 'UTC',
                },
                openContext,
            },
        });
        await ready();
        const desktop = element(app.container, '[data-slot="order-summary"]');
        const slotButton = await within(desktop).findByRole('button', { name: /Delivery.*Wednesday.*Change/ });
        expect(within(desktop).getByTestId('sf-order-summary')).toContainElement(slotButton);
        await user.click(slotButton);
        const mobile = await waitFor(() => collapsedMobileSummary(app.container));
        await user.click(await within(mobile).findByRole('button', { name: /Delivery.*Wednesday.*Change/ }));
        expect(openContext).toHaveBeenCalledTimes(2);
    });
    it('does not infer a booked slot from unprojected shipment labels', async () => {
        const app = renderCart({
            value: {
                ...initialBasket,
                shipments: [{ shipmentId: 'delivery', c_deliverySlotId: 'raw-label', c_deliveryWindow: '10:00–12:00' }],
            },
        });
        await ready();
        expect(app.container.querySelector('[data-slot="cart-slot-card"]')).not.toBeInTheDocument();
    });
});
