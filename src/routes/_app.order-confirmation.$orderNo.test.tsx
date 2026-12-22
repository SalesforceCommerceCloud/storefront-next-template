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

import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, createRoutesStub, RouterProvider, useLoaderData } from 'react-router';
import {
    ApiError,
    type ShopperOrders,
    type ShopperProducts,
    // @sfdc-extension-line SFDC_EXT_BOPIS
    type ShopperStores,
} from '@/scapi';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import OrderConfirmationPage, { loader, ErrorBoundary } from './_app.order-confirmation.$orderNo';

const { t } = getTranslation();

// @sfdc-extension-line SFDC_EXT_BOPIS
type Store = ShopperStores.schemas['Store'];

// --- Server-side mocks (these cannot run in jsdom) ---

vi.mock('@/lib/api/order.server', () => ({
    fetchOrderWithProducts: vi.fn(),
}));

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => ({
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
    })),
}));

vi.mock('@/providers/basket', () => ({
    useBasketReset: () => vi.fn(),
}));

vi.mock('@/middlewares/basket.server', () => ({
    destroyBasket: vi.fn(),
}));

vi.mock('@/lib/api/customer.server', () => ({
    isRegisteredCustomer: vi.fn(() => false),
}));

vi.mock('@/lib/login-preferences.server', () => ({
    getLoginPreferences: vi.fn(() => Promise.resolve({ emailVerificationEnabled: false })),
}));

// @sfdc-extension-block-start SFDC_EXT_BOPIS
vi.mock('@/extensions/bopis/lib/api/stores.server', () => ({
    fetchStoresForOrder: vi.fn(),
}));
// @sfdc-extension-block-end SFDC_EXT_BOPIS

vi.mock('@/hooks/use-analytics', () => ({
    useAnalytics: () => ({
        trackOrderPlaced: vi.fn().mockResolvedValue(true),
    }),
}));

import { fetchOrderWithProducts } from '@/lib/api/order.server';
import { destroyBasket } from '@/middlewares/basket.server';
// @sfdc-extension-block-start SFDC_EXT_BOPIS
import { fetchStoresForOrder } from '@/extensions/bopis/lib/api/stores.server';
// @sfdc-extension-block-end SFDC_EXT_BOPIS

// --- Test data ---

const baseOrder: ShopperOrders.schemas['Order'] = {
    orderNo: 'TEST-ORDER-12345',
    status: 'new',
    orderTotal: 150.0,
    productTotal: 100.0,
    productSubTotal: 100.0,
    shippingTotal: 10.0,
    taxTotal: 8.5,
    currency: 'USD',
    customerInfo: {
        email: 'test@example.com',
        firstName: 'John',
    },
    billingAddress: {
        fullName: 'John Doe',
        firstName: 'John',
        address1: '123 Main St',
        city: 'San Francisco',
        stateCode: 'CA',
        postalCode: '94105',
        countryCode: 'US',
    },
    shipments: [
        {
            shipmentId: 'shipment-123',
            shippingAddress: {
                fullName: 'John Doe',
                address1: '123 Main St',
                city: 'San Francisco',
                stateCode: 'CA',
                postalCode: '94105',
                countryCode: 'US',
            },
            shippingMethod: { id: 'standard', name: 'Standard Shipping' },
        },
    ],
    paymentInstruments: [
        {
            paymentCard: { cardType: 'Visa', numberLastDigits: '1234' },
        },
    ],
    productItems: [
        {
            itemId: 'item1',
            productId: 'product1',
            productName: 'Checked Silk Tie',
            quantity: 1,
            basePrice: 50.0,
            price: 50.0,
            priceAfterItemDiscount: 50.0,
            priceAfterOrderDiscount: 50.0,
        },
    ],
};

// @sfdc-extension-block-start SFDC_EXT_BOPIS
const mockStore: Store = {
    id: 'store-123',
    name: 'Test Store',
    address1: '456 Store Ave',
    city: 'San Francisco',
    stateCode: 'CA',
    postalCode: '94105',
    phone: '555-1234',
    email: 'store@example.com',
};

const mockStoresByStoreId = new Map<string, Store>([['store-123', mockStore]]);
// @sfdc-extension-block-end SFDC_EXT_BOPIS

// --- Helpers ---

function renderRoute(
    order: ShopperOrders.schemas['Order'],
    productsById: Record<string, ShopperProducts.schemas['Product'] | undefined> = {}
) {
    const Stub = createRoutesStub([
        {
            path: '/order-confirmation/:orderNo',
            Component: OrderConfirmationPage,
            loader: () => ({
                orderData: Promise.resolve({
                    order,
                    productsById,
                    // @sfdc-extension-line SFDC_EXT_BOPIS
                    storesByStoreId: new Map(),
                }),
                showPostOrderRegistration: false,
            }),
        },
    ]);

    return render(
        <AllProvidersWrapper>
            <Stub initialEntries={[`/order-confirmation/${order.orderNo}`]} />
        </AllProvidersWrapper>
    );
}

function renderRouteWithDeferredError(orderNo: string, error: Error) {
    let rejectOrderData: (error: Error) => void;
    const orderData = new Promise<never>((_, reject) => {
        rejectOrderData = reject;
    });
    orderData.catch(() => undefined);
    const RouteComponent = () => <OrderConfirmationPage loaderData={useLoaderData() as any} />;
    const router = createMemoryRouter(
        [
            {
                path: '/order-confirmation/:orderNo',
                Component: RouteComponent,
                ErrorBoundary,
                HydrateFallback: () => null,
                loader: () => {
                    setTimeout(() => rejectOrderData(error), 0);
                    return {
                        orderData,
                        showPostOrderRegistration: false,
                    };
                },
            },
        ],
        { initialEntries: [`/order-confirmation/${orderNo}`] }
    );

    return render(
        <AllProvidersWrapper>
            <RouterProvider router={router} />
        </AllProvidersWrapper>
    );
}

// --- Tests ---

describe('Order Confirmation Route', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe('loader', () => {
        test('returns a promise for order data', async () => {
            const orderPromise = Promise.resolve(baseOrder);
            vi.mocked(fetchOrderWithProducts).mockReturnValue({
                orderDataPromise: orderPromise.then((order) => ({ order, productsById: {} })),
                orderPromise,
            });

            // @sfdc-extension-line SFDC_EXT_BOPIS
            vi.mocked(fetchStoresForOrder).mockResolvedValue(new Map());

            const mockContext = { get: vi.fn(() => undefined) };
            const result = await loader({ context: mockContext, params: { orderNo: 'TEST-ORDER-12345' } } as any);

            expect(result.orderData).toBeInstanceOf(Promise);

            const resolved = await result.orderData;
            expect(resolved).toHaveProperty('order');
            expect(resolved).toHaveProperty('productsById');
        });

        test('fetches confirmation data without OMS enrichment', async () => {
            const orderPromise = Promise.resolve(baseOrder);
            vi.mocked(fetchOrderWithProducts).mockReturnValue({
                orderDataPromise: orderPromise.then((order) => ({ order, productsById: {} })),
                orderPromise,
            });

            // @sfdc-extension-line SFDC_EXT_BOPIS
            vi.mocked(fetchStoresForOrder).mockResolvedValue(new Map());

            const mockContext = { get: vi.fn(() => undefined) };
            await loader({ context: mockContext, params: { orderNo: 'TEST-ORDER-12345' } } as any);

            expect(vi.mocked(fetchOrderWithProducts)).toHaveBeenCalledWith(mockContext, 'TEST-ORDER-12345', {
                includeOms: false,
            });
        });

        test('tears down basket once the order is confirmed (idempotent safety net)', async () => {
            const orderPromise = Promise.resolve(baseOrder);
            vi.mocked(fetchOrderWithProducts).mockReturnValue({
                orderDataPromise: orderPromise.then((order) => ({ order, productsById: {} })),
                orderPromise,
            });
            // @sfdc-extension-line SFDC_EXT_BOPIS
            vi.mocked(fetchStoresForOrder).mockResolvedValue(new Map());

            const mockContext = { get: vi.fn(() => undefined) };
            await loader({ context: mockContext, params: { orderNo: 'TEST-ORDER-12345' } } as any);

            await waitFor(() => {
                expect(vi.mocked(destroyBasket)).toHaveBeenCalledWith(mockContext);
            });
        });

        test('does not tear down basket when the order lookup fails', async () => {
            // Defer the rejection to a microtask so .catch handlers attach before it
            // surfaces - direct Promise.reject() would fire as unhandled between
            // construction and the next line.
            const orderPromise = new Promise<typeof baseOrder>((_, reject) => {
                queueMicrotask(() => reject(new Error('order not found')));
            });
            const orderDataPromise = orderPromise.then((order) => ({ order, productsById: {} }));
            orderPromise.catch(() => undefined);
            orderDataPromise.catch(() => undefined);
            vi.mocked(fetchOrderWithProducts).mockReturnValue({
                orderDataPromise,
                orderPromise,
            });
            // @sfdc-extension-line SFDC_EXT_BOPIS
            vi.mocked(fetchStoresForOrder).mockResolvedValue(new Map());

            const mockContext = { get: vi.fn(() => undefined) };
            const result = await loader({ context: mockContext, params: { orderNo: 'INVALID' } } as any);
            const resultOrderData = result.orderData.catch(() => undefined);
            // Loader's combinedPromise also rejects; in production <Await> handles it,
            // here we attach an explicit catch so the test runner doesn't see it as
            // unhandled.
            result.orderData.catch(() => undefined);

            // Drive the rejection through the loader's .catch so the assertion runs after
            // the loader has had its chance to react. Awaiting the promise itself is the
            // observable signal we want, not an opaque microtask count.
            await orderPromise.catch(() => undefined);
            await resultOrderData;

            expect(vi.mocked(destroyBasket)).not.toHaveBeenCalled();
        });

        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        test('fetches stores for BOPIS orders', async () => {
            const orderPromise = Promise.resolve(baseOrder);
            vi.mocked(fetchOrderWithProducts).mockReturnValue({
                orderDataPromise: orderPromise.then((order) => ({ order, productsById: {} })),
                orderPromise,
            });

            vi.mocked(fetchStoresForOrder).mockResolvedValue(mockStoresByStoreId);

            const mockContext = { get: vi.fn(() => undefined) };
            const result = await loader({ context: mockContext, params: { orderNo: 'TEST-ORDER-12345' } } as any);

            const resolved = await result.orderData;
            expect(resolved).toHaveProperty('storesByStoreId');
            expect(vi.mocked(fetchStoresForOrder)).toHaveBeenCalled();
        });
        // @sfdc-extension-block-end SFDC_EXT_BOPIS
    });

    describe('ErrorBoundary', () => {
        const createApiError = (status: number) =>
            new ApiError({
                status,
                statusText: 'Test',
                headers: new Headers(),
                body: { type: '', title: '', detail: '' },
                rawBody: '{}',
                url: 'https://api.example.com/orders/INVALID',
                method: 'GET',
            });

        test('renders order-not-found messaging when getOrder throws ApiError(404)', () => {
            const Stub = createRoutesStub([
                {
                    path: '/order-confirmation/:orderNo',
                    Component: () => {
                        throw createApiError(404);
                    },
                    ErrorBoundary,
                },
            ]);

            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/order-confirmation/INVALID']} />
                </AllProvidersWrapper>
            );

            expect(screen.getByText(t('checkout:confirmation.orderNotFound'))).toBeInTheDocument();
            expect(screen.getByText(t('checkout:confirmation.orderNotFoundDescription'))).toBeInTheDocument();
            expect(screen.getByText(t('checkout:confirmation.actions.continueShopping'))).toBeInTheDocument();
        });

        // The error state replaces the whole route, so its title is the page's primary
        // heading and must be a real heading rather than a bare <div>, otherwise this
        // render has no entry in the heading outline. Regression guard for W-23325709.
        test('exposes the error-state page title as a heading', () => {
            const Stub = createRoutesStub([
                {
                    path: '/order-confirmation/:orderNo',
                    Component: () => {
                        throw createApiError(404);
                    },
                    ErrorBoundary,
                },
            ]);

            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/order-confirmation/INVALID']} />
                </AllProvidersWrapper>
            );

            expect(screen.getByRole('heading', { name: t('checkout:confirmation.orderNotFound') })).toBeInTheDocument();
        });

        test('renders order-placed-but-details-unavailable messaging on 5xx, with the orderNo surfaced', () => {
            const Stub = createRoutesStub([
                {
                    path: '/order-confirmation/:orderNo',
                    Component: () => {
                        throw createApiError(500);
                    },
                    ErrorBoundary,
                },
            ]);

            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/order-confirmation/ORD-9001']} />
                </AllProvidersWrapper>
            );

            expect(screen.getByText(t('checkout:confirmation.orderPlacedDetailsUnavailable'))).toBeInTheDocument();
            expect(
                screen.getByText(t('checkout:confirmation.orderPlacedDetailsUnavailableDescription'))
            ).toBeInTheDocument();
            // Surface the orderNo so the shopper / support can reconcile.
            expect(screen.getByText(/ORD-9001/)).toBeInTheDocument();
        });

        test('renders order-placed-but-details-unavailable messaging on non-ApiError throws (network/timeout)', () => {
            const Stub = createRoutesStub([
                {
                    path: '/order-confirmation/:orderNo',
                    Component: () => {
                        throw new Error('boom');
                    },
                    ErrorBoundary,
                },
            ]);

            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/order-confirmation/ORD-9001']} />
                </AllProvidersWrapper>
            );

            expect(screen.getByText(t('checkout:confirmation.orderPlacedDetailsUnavailable'))).toBeInTheDocument();
        });

        test('handles a deferred ApiError(404) rejection with the route ErrorBoundary', async () => {
            renderRouteWithDeferredError('INVALID', createApiError(404));

            expect(await screen.findByText(t('checkout:confirmation.orderNotFound'))).toBeInTheDocument();
            expect(screen.getByText(t('checkout:confirmation.orderNotFoundDescription'))).toBeInTheDocument();
            expect(screen.queryByText(/INVALID/)).not.toBeInTheDocument();
        });

        test('handles a deferred ApiError(500) rejection with the route ErrorBoundary', async () => {
            renderRouteWithDeferredError('ORD-9001', createApiError(500));

            expect(
                await screen.findByText(t('checkout:confirmation.orderPlacedDetailsUnavailable'))
            ).toBeInTheDocument();
            expect(
                screen.getByText(t('checkout:confirmation.orderPlacedDetailsUnavailableDescription'))
            ).toBeInTheDocument();
            expect(screen.getByText(/ORD-9001/)).toBeInTheDocument();
        });
    });

    describe('rendering', () => {
        test('displays order number and customer info', async () => {
            renderRoute(baseOrder);

            await waitFor(() => {
                expect(screen.getByTestId('order-number')).toHaveTextContent('TEST-ORDER-12345');
            });
        });

        test('displays shipping address and method', async () => {
            renderRoute(baseOrder);

            await waitFor(() => {
                expect(screen.getByText('123 Main St')).toBeInTheDocument();
                expect(screen.getByText('Standard Shipping')).toBeInTheDocument();
            });
        });

        test('displays product item name and discounted price', async () => {
            const order: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                productItems: [
                    {
                        itemId: 'item1',
                        productId: 'product1',
                        productName: 'Checked Silk Tie',
                        quantity: 1,
                        basePrice: 19.19,
                        price: 19.19,
                        priceAfterItemDiscount: 4.59,
                        priceAfterOrderDiscount: 4.59,
                        priceAdjustments: [{ priceAdjustmentId: 'pa1', itemText: '$10 Off Ties', price: -14.6 }],
                    },
                ],
            };

            renderRoute(order);

            await waitFor(() => {
                expect(screen.getByText('Checked Silk Tie')).toBeInTheDocument();
            });
        });

        test('displays payment card info', async () => {
            renderRoute(baseOrder);

            await waitFor(() => {
                expect(screen.getByText('Visa')).toBeInTheDocument();
            });
        });
    });

    describe('promotions display', () => {
        test('includes item-level price adjustments in promotions total', async () => {
            const order: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                productTotal: 4.59,
                productSubTotal: 4.59,
                orderTotal: 10.58,
                taxTotal: 0.5,
                shippingTotal: 5.99,
                productItems: [
                    {
                        itemId: 'item1',
                        productId: 'product1',
                        productName: 'Checked Silk Tie',
                        quantity: 1,
                        basePrice: 19.19,
                        price: 19.19,
                        priceAfterItemDiscount: 4.59,
                        priceAfterOrderDiscount: 4.59,
                        priceAdjustments: [{ priceAdjustmentId: 'pa1', itemText: '$10 Off Ties', price: -14.6 }],
                    },
                ],
            };

            renderRoute(order);

            await waitFor(() => {
                const promotionsLabel = screen.getByText(t('checkout:confirmation.totals.promotions'));
                const promotionsRow = promotionsLabel.closest('li');
                const promotionsValue = promotionsRow?.querySelector('span:last-child');
                expect(promotionsValue?.textContent).not.toContain('0.00');
            });
        });

        test('sums both order-level and item-level adjustments', async () => {
            const order: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                productTotal: 30.0,
                orderTotal: 50.0,
                taxTotal: 5.0,
                shippingTotal: 10.0,
                orderPriceAdjustments: [{ priceAdjustmentId: 'opa1', itemText: '10% Off Order', price: -5.0 }],
                productItems: [
                    {
                        itemId: 'item1',
                        productId: 'product1',
                        productName: 'Tie',
                        quantity: 1,
                        basePrice: 50.0,
                        price: 50.0,
                        priceAfterItemDiscount: 40.0,
                        priceAdjustments: [{ priceAdjustmentId: 'pa1', itemText: '$10 Off Ties', price: -10.0 }],
                    },
                ],
            };

            renderRoute(order);

            await waitFor(() => {
                const promotionsLabel = screen.getByText(t('checkout:confirmation.totals.promotions'));
                const promotionsRow = promotionsLabel.closest('li');
                const promotionsValue = promotionsRow?.querySelector('span:last-child');
                // -5 + -10 = -15, should not be 0
                expect(promotionsValue?.textContent).not.toContain('0.00');
            });
        });

        test('shows zero promotions when no adjustments exist', async () => {
            const order: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                orderPriceAdjustments: undefined,
                productItems: [
                    {
                        itemId: 'item1',
                        productId: 'product1',
                        productName: 'Belt',
                        quantity: 1,
                        basePrice: 50.0,
                        price: 50.0,
                    },
                ],
            };

            renderRoute(order);

            await waitFor(() => {
                const promotionsLabel = screen.getByText(t('checkout:confirmation.totals.promotions'));
                const promotionsRow = promotionsLabel.closest('li');
                const promotionsValue = promotionsRow?.querySelector('span:last-child');
                expect(promotionsValue?.textContent).toContain('0.00');
            });
        });

        test('applies green styling to non-zero promotions', async () => {
            const order: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                productItems: [
                    {
                        itemId: 'item1',
                        productId: 'product1',
                        productName: 'Tie',
                        quantity: 1,
                        basePrice: 50.0,
                        price: 50.0,
                        priceAfterItemDiscount: 40.0,
                        priceAdjustments: [{ priceAdjustmentId: 'pa1', itemText: 'Sale', price: -10.0 }],
                    },
                ],
            };

            renderRoute(order);

            await waitFor(() => {
                const promotionsLabel = screen.getByText(t('checkout:confirmation.totals.promotions'));
                const promotionsRow = promotionsLabel.closest('li');
                const promotionsValue = promotionsRow?.querySelector('span:last-child');
                expect(promotionsValue).toHaveClass('text-success');
            });
        });

        test('shows original price with strikethrough when item has discount', async () => {
            const order: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                productItems: [
                    {
                        itemId: 'item1',
                        productId: 'product1',
                        productName: 'Checked Silk Tie',
                        quantity: 1,
                        basePrice: 19.19,
                        price: 19.19,
                        priceAfterItemDiscount: 4.59,
                        priceAfterOrderDiscount: 4.59,
                        priceAdjustments: [{ priceAdjustmentId: 'pa1', itemText: '$10 Off Ties', price: -14.6 }],
                    },
                ],
            };

            renderRoute(order);

            await waitFor(() => {
                const strikethroughEl = document.querySelector('.line-through');
                expect(strikethroughEl).toBeInTheDocument();
            });
        });
    });

    describe('delivery window', () => {
        const baseShipment: NonNullable<ShopperOrders.schemas['Order']['shipments']>[number] = {
            shipmentId: 'shipment-123',
            shippingAddress: baseOrder.shipments?.[0]?.shippingAddress,
            shippingMethod: { id: 'standard', name: 'Standard Shipping' },
        };

        // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
        test('shows formatted delivery window when shipment has c_ custom attributes', async () => {
            const order: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                shipments: [
                    {
                        ...baseShipment,
                        ...({
                            c_deliveryWindow: '2026-04-30T12:00:00Z--2026-05-07T12:00:00Z',
                        } as Record<string, unknown>),
                    },
                ],
            };
            renderRoute(order);

            await waitFor(() => {
                expect(screen.getByText(/30.*Apr|Apr 30/)).toBeInTheDocument();
            });
        });
        // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

        test('falls back to shippingMethod description when no deliveryWindow', async () => {
            const order: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                shipments: [
                    {
                        ...baseShipment,
                        shippingMethod: { id: 'standard', name: 'Standard Shipping', description: '5-7 business days' },
                    },
                ],
            };
            renderRoute(order);

            await waitFor(() => {
                expect(screen.getByText('5-7 business days')).toBeInTheDocument();
            });
        });

        test('shows placeholder when no deliveryWindow and no description', async () => {
            const order: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                shipments: [baseShipment],
            };
            renderRoute(order);

            await waitFor(() => {
                expect(
                    screen.getByText(t('checkout:confirmation.summaryLabels.estimatedDatePlaceholder'))
                ).toBeInTheDocument();
            });
        });
    });

    describe('totals row', () => {
        test('displays subtotal, shipping, tax, and total', async () => {
            renderRoute(baseOrder);

            await waitFor(() => {
                expect(screen.getByText(t('checkout:confirmation.totals.subtotal'))).toBeInTheDocument();
                expect(screen.getByText(t('checkout:confirmation.totals.shipping'))).toBeInTheDocument();
                expect(screen.getByText(t('checkout:confirmation.totals.tax'))).toBeInTheDocument();
                expect(screen.getByText(t('checkout:confirmation.totals.total'))).toBeInTheDocument();
            });
        });

        test('shows free shipping label when shipping is zero', async () => {
            const order: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                shippingTotal: 0,
            };

            renderRoute(order);

            await waitFor(() => {
                expect(screen.getByText(t('checkout:confirmation.summaryLabels.freeShipping'))).toBeInTheDocument();
            });
        });
    });

    describe('Shipping detail markup', () => {
        // The per-shipment labels are description-list terms, not headings: promoting them
        // to h2 inside the shipment .map emits a repeated context-free heading list on
        // multi-shipment orders. <dt>/<dd> pairs the label with its value instead.
        test('renders shipping detail labels as description-list terms', async () => {
            renderRoute(baseOrder);

            await waitFor(() => {
                expect(screen.getByText(t('checkout:confirmation.summaryLabels.arriving'))).toBeInTheDocument();
            });

            for (const label of [
                t('checkout:confirmation.summaryLabels.arriving'),
                t('checkout:confirmation.summaryLabels.shippingAddress'),
                t('checkout:confirmation.summaryLabels.shippingMethod'),
            ]) {
                const term = screen.getByText(label);
                expect(term.tagName).toBe('DT');
            }

            expect(
                screen.queryByRole('heading', { name: t('checkout:confirmation.summaryLabels.arriving') })
            ).not.toBeInTheDocument();
        });
    });

    describe('Newsletter section markup', () => {
        // The newsletter card is a section with its own title, like the store-pickup and order-summary
        // cards, so its title must be a heading rather than a plain paragraph — otherwise the card has
        // no entry in the heading outline a screen-reader user navigates by. Regression guard for W-23325709.
        test('exposes the newsletter title as a heading', async () => {
            renderRoute(baseOrder);

            await waitFor(() => {
                expect(
                    screen.getByRole('heading', { name: t('checkout:confirmation.newsletter.title') })
                ).toBeInTheDocument();
            });
        });
    });

    describe('accessibility - status announcement', () => {
        // A screen reader only announces content written into a live region that was already
        // present (empty) when the region was observed. The confirmation content mounts inside
        // an <Await> boundary already holding the "order confirmed" copy, so on its own it is
        // never announced. A persistent region must exist from first paint (through the Suspense
        // fallback) and be filled once the order resolves — the empty→filled transition an SR
        // needs. Regression guard for W-23325712.
        test('keeps a polite status region mounted and empty while the order is still loading', async () => {
            // Hold orderData pending so the page sits in its Suspense fallback, then assert the
            // live region is already in the DOM and empty. The region must exist ahead of the
            // content (it must not mount together with its text) or a screen reader stays silent.
            let resolveOrder: (data: unknown) => void = () => {};
            const pendingOrder = new Promise<unknown>((resolve) => {
                resolveOrder = resolve;
            });

            const Stub = createRoutesStub([
                {
                    path: '/order-confirmation/:orderNo',
                    Component: OrderConfirmationPage,
                    HydrateFallback: () => null,
                    loader: () => ({
                        orderData: pendingOrder,
                        showPostOrderRegistration: false,
                    }),
                },
            ]);

            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/order-confirmation/PENDING']} />
                </AllProvidersWrapper>
            );

            // While the order is still loading (skeleton showing), the region exists and is empty.
            const region = await screen.findByRole('status');
            expect(region).toHaveAttribute('aria-live', 'polite');
            expect(region).toHaveAttribute('aria-atomic', 'true');
            expect(region).toHaveTextContent('');

            // Let the deferred promise settle so the test doesn't leak a pending microtask.
            resolveOrder({
                order: baseOrder,
                productsById: {},
                // @sfdc-extension-line SFDC_EXT_BOPIS
                storesByStoreId: new Map(),
            });
        });

        test('announces the order-confirmed status once the order resolves', async () => {
            renderRoute(baseOrder);

            await waitFor(() => {
                expect(screen.getByRole('status')).toHaveTextContent(
                    t('checkout:confirmation.hero.statusAnnouncement', { orderNo: baseOrder.orderNo })
                );
            });
        });
    });

    describe('accessibility - list markup', () => {
        test('renders product items as semantic list with role="list"', async () => {
            const order: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                productItems: [
                    {
                        itemId: 'item1',
                        productId: 'product1',
                        productName: 'Checked Silk Tie',
                        quantity: 1,
                        basePrice: 50.0,
                        price: 50.0,
                    },
                    {
                        itemId: 'item2',
                        productId: 'product2',
                        productName: 'Leather Belt',
                        quantity: 2,
                        basePrice: 35.0,
                        price: 35.0,
                    },
                ],
            };

            renderRoute(order);

            await waitFor(() => {
                const list = screen.getByTestId('order-confirmation-product-list');
                expect(list).toBeInTheDocument();
                const listItems = list.querySelectorAll(':scope > li');
                expect(listItems.length).toBe(2);
            });
        });

        test('renders single product item in semantic list', async () => {
            renderRoute(baseOrder);

            await waitFor(() => {
                const list = screen.getByTestId('order-confirmation-product-list');
                expect(list).toBeInTheDocument();
                const listItems = list.querySelectorAll(':scope > li');
                expect(listItems.length).toBe(1);
            });
        });

        test('does not render list when no product items', async () => {
            const order: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                productItems: [],
            };

            renderRoute(order);

            await waitFor(() => {
                expect(screen.getByText(t('checkout:confirmation.emptyItemsFallback'))).toBeInTheDocument();
                // Other lists (help actions, shipping, totals) always render; only the
                // product list must disappear when there are no items.
                expect(screen.queryByTestId('order-confirmation-product-list')).not.toBeInTheDocument();
            });
        });

        test('renders help actions in semantic list', async () => {
            renderRoute(baseOrder);

            await waitFor(() => {
                // Anchor off the FAQ action; <Link to="#"> resolves to a real href, so the
                // list can't be found by a[href="#"].
                const helpActionsList = screen
                    .getByText(t('checkout:confirmation.helpLinks.faq'))
                    .closest('ul[role="list"]');
                expect(helpActionsList).toBeInTheDocument();
                const listItems = helpActionsList?.querySelectorAll(':scope > li');
                expect(listItems?.length).toBe(3);
            });
        });

        test('renders delivery shipments in semantic list', async () => {
            renderRoute(baseOrder);

            await waitFor(() => {
                const shippingSection = screen
                    .getByText(t('checkout:confirmation.summaryLabels.arriving'))
                    .closest('ul[role="list"]');
                expect(shippingSection).toBeInTheDocument();
            });
        });

        test('renders variation values as a description list', async () => {
            const orderWithVariations: ShopperOrders.schemas['Order'] = {
                ...baseOrder,
                productItems: [
                    {
                        productId: 'prod-1',
                        productName: 'Test Product',
                        quantity: 1,
                        price: 50.0,
                        priceAfterItemDiscount: 50.0,
                    },
                ],
            };

            // Variation labels/values only render when the loader resolved product data
            // carrying variationAttributes + matching variationValues.
            const productWithVariations: ShopperProducts.schemas['Product'] = {
                id: 'prod-1',
                name: 'Test Product',
                variationAttributes: [
                    {
                        id: 'color',
                        name: 'Color',
                        values: [{ value: 'RED', name: 'Red' }],
                    },
                    {
                        id: 'size',
                        name: 'Size',
                        values: [{ value: 'M', name: 'Medium' }],
                    },
                ],
                variationValues: { color: 'RED', size: 'M' },
            };

            renderRoute(orderWithVariations, { 'prod-1': productWithVariations });

            // Variation pairs use <dl>/<dt>/<dd> so screen readers announce "term, description".
            const colorTerm = await screen.findByText('Color:');
            expect(colorTerm.tagName).toBe('DT');
            const list = colorTerm.closest('dl');
            expect(list).toBeInTheDocument();

            expect(screen.getByText('Size:').tagName).toBe('DT');
            const redValue = screen.getByText('Red');
            expect(redValue.tagName).toBe('DD');
            expect(screen.getByText('Medium').tagName).toBe('DD');
        });

        test('renders summary rows in semantic list', async () => {
            renderRoute(baseOrder);

            await waitFor(() => {
                const summarySection = screen
                    .getByText(t('checkout:confirmation.totals.total'))
                    .closest('ul[role="list"]');
                expect(summarySection).toBeInTheDocument();
                const listItems = summarySection?.querySelectorAll(':scope > li');
                expect(listItems?.length).toBe(5);
            });
        });
    });
});
