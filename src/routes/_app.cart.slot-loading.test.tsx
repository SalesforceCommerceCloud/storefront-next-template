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

/** @sfdc-extension-file SFDC_EXT_DELIVERY_SLOTS */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { mockConfig } from '@/test-utils/config';
import { CartSlotOwner } from '@/extensions/delivery-slots/components/cart-slot-owner';
import { clearPreSelectedSlot, writePreSelectedSlot } from '@/extensions/delivery-slots/lib/pre-selected-slot-cookie';

const gate = vi.hoisted(() => {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
        release = resolve;
    });
    return { promise, release: () => release() };
});

vi.mock('@/providers/auth', async (original) => ({
    ...(await original<typeof import('@/providers/auth')>()),
    useAuth: () => ({ userType: 'registered' }),
}));
vi.mock('@/extensions/delivery-slots/components/StoreSlotPanel', async () => {
    await gate.promise;
    return { default: () => <p>Slot editor ready</p> };
});
vi.mock('@/components/cart/cart-content', () => ({
    default: ({ fulfillmentContext }: { fulfillmentContext?: { bookedSlot: { id: string } } }) => (
        <>
            <output data-testid="slot-state">{fulfillmentContext ? 'booked' : 'none'}</output>
            <input aria-label="Cart quantity" defaultValue="1" />
        </>
    ),
}));
vi.mock('@/components/cart/cart-skeleton', () => ({
    default: () => <div role="status">Loading cart</div>,
}));
vi.mock('@/components/seo-meta', () => ({ SeoMeta: () => null }));
vi.mock('@/extensions/bopis/context/pickup-context', () => ({
    default: ({ children }: { children: React.ReactNode }) => children,
}));

async function renderRoute(enabled: boolean) {
    const Cart = (await import('./_app.cart')).default;
    const router = createMemoryRouter(
        [
            {
                path: '/cart',
                element: (
                    <CartSlotOwner>
                        <Cart />
                    </CartSlotOwner>
                ),
                loader: () => ({
                    basketDataPromise: Promise.resolve({
                        basket: { basketId: 'b1', productItems: [{ itemId: 'i1' }] },
                        productsByItemId: {},
                        bonusProductsById: {},
                        promotions: {},
                        storesByStoreId: {},
                    }),
                    wishlistProductIdsPromise: Promise.resolve([]),
                    cartMayAlsoLikePromise: Promise.resolve(null),
                    cartRecentlyViewedPromise: Promise.resolve(null),
                    ruleBasedBonusProductsPromise: Promise.resolve({}),
                    basketSnapshot: null,
                    pageUrl: 'http://localhost/cart',
                }),
            },
        ],
        { initialEntries: [enabled ? '/cart?cartSlot=change' : '/cart'] }
    );
    const config = {
        ...mockConfig,
        deliverySlots: {
            provider: 'bff' as const,
            horizonDays: 14,
            holdDurationMinutes: 30,
            countdownThresholdMinutes: 5,
            maxBookingsPerCustomer: 2,
            ...mockConfig.deliverySlots,
            enabled,
            mode: 'store' as const,
        },
    };
    const view = render(
        <AllProvidersWrapper config={config}>
            <RouterProvider router={router} />
        </AllProvidersWrapper>
    );
    return { ...view, router };
}

afterEach(() => clearPreSelectedSlot());

describe('cart slot owner loading', () => {
    test('disabled integration renders without loading the owner', async () => {
        const view = await renderRoute(false);
        expect(await screen.findByRole('textbox', { name: 'Cart quantity' })).toBeVisible();
        expect(screen.queryByText('Loading cart')).not.toBeInTheDocument();
        view.unmount();
    });

    test('renders rows while the slot editor loads and keeps their state after events', async () => {
        await renderRoute(true);
        const input = await screen.findByRole('textbox', { name: 'Cart quantity' });
        expect(input).toBeVisible();
        expect(screen.queryByText('Slot editor ready')).not.toBeInTheDocument();
        await act(async () => {
            gate.release();
            await gate.promise;
        });
        expect(await screen.findByText('Slot editor ready')).toBeInTheDocument();
        fireEvent.change(input, { target: { value: '2' } });
        input.focus();
        act(() => {
            writePreSelectedSlot(
                'fixture-slot',
                '2030-01-01T10:00:00Z--2030-01-01T12:00:00Z',
                'delivery-native',
                'deliver',
                'store',
                undefined,
                'Store',
                'UTC'
            );
            window.dispatchEvent(new Event('sfcc:delivery-slot-booked'));
        });
        expect(await screen.findByText('booked')).toBeInTheDocument();
        await waitFor(() => expect(screen.getByRole('textbox', { name: 'Cart quantity' })).toBe(input));
        expect(input).toHaveValue('2');
        expect(input).toHaveFocus();
    });
});
