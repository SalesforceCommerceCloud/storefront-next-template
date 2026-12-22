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
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { mockConfig } from '@/test-utils/config';
import StoreLocatorProvider from '@/extensions/store-locator/providers/store-locator';
import DeliverySlotSheet from './DeliverySlotSheet';
import StoreSlotPanel from './StoreSlotPanel';
import { clearPreSelectedSlot, readPreSelectedSlot, writePreSelectedSlot } from '../lib/pre-selected-slot-cookie';

const auth = vi.hoisted(() => ({ version: 'review-auth-version' }));
const submission = vi.hoisted(() => ({ fail: '' as '' | 'throw' | 'reject' }));
vi.mock('@/hooks/use-auth-fetcher', async (original) => {
    const actual = await original<typeof import('@/hooks/use-auth-fetcher')>();
    return {
        ...actual,
        useAuthFetcher: (...args: Parameters<typeof actual.useAuthFetcher>) => {
            const fetcher = actual.useAuthFetcher(...args);
            return {
                ...fetcher,
                submit: (...submitArgs: Parameters<typeof fetcher.submit>) => {
                    if (submitArgs[1]?.action === '/resource/delivery-slots') {
                        if (submission.fail === 'throw') throw new Error('submit failed');
                        if (submission.fail === 'reject') return Promise.reject(new Error('submit failed'));
                    }
                    return fetcher.submit(...submitArgs);
                },
            };
        },
    };
});
vi.mock('@/providers/auth', async (original) => ({
    ...(await original<typeof import('@/providers/auth')>()),
    useAuth: () => ({ userType: 'registered', authContextVersion: auth.version }),
}));
vi.mock('@/components/scheduler/SchedulerDateSlotPicker', () => ({
    default: ({
        slots,
        onConfirm,
        selectedDate,
        bookingError,
    }: {
        slots: Array<{ id: string; priceSuffix?: string }>;
        onConfirm: (slot: { id: string }) => void;
        selectedDate?: string;
        bookingError?: string | null;
    }) => (
        <div>
            <output data-testid="scheduler-date">{selectedDate}</output>
            {bookingError && <p role="alert">{bookingError}</p>}
            {slots.map((slot) => (
                <span key={slot.id}>
                    <button type="button" onClick={() => onConfirm(slot)}>{`Book ${slot.id}`}</button>
                    <output data-testid="slot-price">{slot.priceSuffix ?? ''}</output>
                </span>
            ))}
        </div>
    ),
}));

describe('delivery slot coverage', () => {
    it.each(['basket', 'store'] as const)('preserves a ZIP entered before the %s loads', async (late) => {
        clearPreSelectedSlot();
        writePreSelectedSlot(
            'saved',
            'window',
            'method',
            'deliver',
            'store-a',
            undefined,
            undefined,
            undefined,
            '10001',
            'basket-a'
        );
        const store = { id: 'store-a', name: 'Store A' };
        const coverageRequests: string[] = [];
        function Fixture() {
            const [loaded, setLoaded] = useState(false);
            const selectedStore = late === 'store' && !loaded ? { id: '', name: 'Loading store' } : store;
            return (
                <>
                    <button onClick={() => setLoaded(true)}>Finish loading</button>
                    <StoreLocatorProvider selectedStoreInfo={selectedStore}>
                        <DeliverySlotSheet
                            basketId={late === 'basket' && !loaded ? undefined : 'basket-a'}
                            initialMode="deliver"
                            storeOverride={selectedStore}
                        />
                    </StoreLocatorProvider>
                </>
            );
        }
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper config={mockConfig} currency="USD">
                        <Fixture />
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: ({ request }) => {
                    const url = new URL(request.url);
                    if (url.searchParams.get('mode') === 'deliver')
                        coverageRequests.push(url.searchParams.get('postalCode') ?? '');
                    return {
                        success: true,
                        territories: [{ id: 'territory-a', storeId: store.id, name: store.name }],
                        workTypes: [],
                    };
                },
            },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
            { path: '/resource/delivery-slots', loader: () => ({ success: true, slots: [] }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            fireEvent.change(screen.getByLabelText(/delivery (zip code|postcode)/i), { target: { value: '02116' } });
            await userEvent.click(screen.getByRole('button', { name: 'Check delivery' }));
            await userEvent.click(screen.getByRole('button', { name: 'Finish loading' }));
            expect(screen.getByLabelText(/delivery (zip code|postcode)/i)).toHaveValue('02116');
            await waitFor(() => expect(coverageRequests).toContain('02116'));
        } finally {
            clearPreSelectedSlot();
            router.dispose();
        }
    });
    it.each([
        ['other basket', 'basket-b', 'store-a'],
        ['other store', 'basket-a', 'store-b'],
    ])('does not reuse a saved ZIP for an %s', (_label, basketId, storeId) => {
        clearPreSelectedSlot();
        writePreSelectedSlot(
            'saved',
            'window',
            'method',
            'deliver',
            'store-a',
            undefined,
            undefined,
            undefined,
            '02116',
            'basket-a'
        );
        const store = { id: storeId, name: 'Store' };
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper config={mockConfig} currency="USD">
                        <StoreLocatorProvider selectedStoreInfo={store}>
                            <DeliverySlotSheet basketId={basketId} storeOverride={store} />
                        </StoreLocatorProvider>
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: () => ({ success: true, territories: [], workTypes: [] }),
            },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            expect(screen.getByLabelText(/delivery (zip code|postcode)/i)).toHaveValue('');
        } finally {
            clearPreSelectedSlot();
            router.dispose();
        }
    });
    it('restores the booked delivery ZIP after the editor remounts', async () => {
        clearPreSelectedSlot();
        const store = { id: 'store-a', name: 'Store A' };
        const territory = {
            id: 'territory-a',
            storeId: 'store-a',
            name: 'Store A',
            inventoryId: null,
            allItemsInStock: null,
        };
        const onBooked = vi.fn();
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper
                        config={{
                            ...mockConfig,
                            deliverySlots: {
                                enabled: true,
                                provider: 'bff',
                                mode: 'store',
                                horizonDays: 14,
                                holdDurationMinutes: 30,
                                countdownThresholdMinutes: 5,
                                maxBookingsPerCustomer: 2,
                            },
                        }}
                        currency="USD">
                        <StoreLocatorProvider selectedStoreInfo={store}>
                            <DeliverySlotSheet
                                basketId="basket-a"
                                initialMode="deliver"
                                storeOverride={store}
                                onBooked={onBooked}
                            />
                        </StoreLocatorProvider>
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: () => ({ success: true, territories: [territory], workTypes: [] }),
            },
            {
                path: '/resource/delivery-slots',
                loader: () => ({
                    success: true,
                    slots: [{ id: 'slot', startTime: '2030-06-05T10:00:00Z', endTime: '2030-06-05T12:00:00Z' }],
                }),
                action: () => ({ success: true, serviceAppointmentId: 'saved-hold' }),
            },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            const first = render(<RouterProvider router={router} />);
            fireEvent.change(screen.getByLabelText(/delivery (zip code|postcode)/i), { target: { value: '02116' } });
            await userEvent.click(screen.getByRole('button', { name: 'Check delivery' }));
            await userEvent.click(await screen.findByRole('button', { name: 'Book slot' }));
            await waitFor(() => expect(onBooked).toHaveBeenCalledWith('saved-hold'));
            first.unmount();
            render(<RouterProvider router={router} />);
            expect(screen.getByLabelText(/delivery (zip code|postcode)/i)).toHaveValue('02116');
        } finally {
            clearPreSelectedSlot();
            router.dispose();
        }
    });
    it('refreshes prices for each basket and opening without showing the prior quote', async () => {
        const store = { id: 'store-a', name: 'Store A' };
        let resolvePrice!: (value: { success: boolean; prices: Record<string, number> }) => void;
        const later = new Promise<{ success: boolean; prices: Record<string, number> }>((resolve) => {
            resolvePrice = resolve;
        });
        const prices: string[] = [];
        function Panel() {
            const [open, setOpen] = useState(true);
            const [basket, setBasket] = useState('basket-a');
            return (
                <>
                    <button onClick={() => setOpen(false)}>Close fixture</button>
                    <button
                        onClick={() => {
                            setBasket('basket-b');
                            setOpen(true);
                        }}>
                        Open next basket
                    </button>
                    <DeliverySlotSheet
                        editorOpen={open}
                        portalTarget={open ? undefined : null}
                        basketId={basket}
                        postalCode="94105"
                        initialMode="deliver"
                        storeOverride={store}
                    />
                </>
            );
        }
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper
                        config={{
                            ...mockConfig,
                            deliverySlots: {
                                enabled: true,
                                provider: 'bff',
                                mode: 'store',
                                horizonDays: 14,
                                holdDurationMinutes: 30,
                                countdownThresholdMinutes: 5,
                                maxBookingsPerCustomer: 2,
                            },
                        }}
                        currency="USD">
                        <StoreLocatorProvider selectedStoreInfo={store}>
                            <Panel />
                        </StoreLocatorProvider>
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: () => ({
                    success: true,
                    territories: [{ id: 'territory-a', storeId: 'store-a', name: 'Store A' }],
                    workTypes: [{ id: 'work', shippingMethodId: 'method', workTypeGroupId: 'group' }],
                }),
            },
            {
                path: '/resource/delivery-slots',
                loader: () => ({
                    success: true,
                    slots: [
                        {
                            id: 'slot',
                            startTime: '2030-06-05T10:00:00Z',
                            endTime: '2030-06-05T12:00:00Z',
                            shippingMethodId: 'method',
                        },
                    ],
                }),
            },
            {
                path: '/resource/delivery-slot-pricing',
                loader: ({ request }) => {
                    const basket = new URL(request.url).searchParams.get('basketId') ?? '';
                    prices.push(basket);
                    return basket === 'basket-a' ? { success: true, prices: { method: 0 } } : later;
                },
            },
        ]);
        try {
            render(<RouterProvider router={router} />);
            expect(await screen.findByTestId('slot-price')).toHaveTextContent('Free');
            await userEvent.click(screen.getByRole('button', { name: 'Close fixture' }));
            await userEvent.click(screen.getByRole('button', { name: 'Open next basket' }));
            await waitFor(() => expect(prices).toContain('basket-b'));
            expect(screen.queryByText('Free')).not.toBeInTheDocument();
            await act(async () => {
                resolvePrice({ success: true, prices: { method: 8 } });
                await later;
            });
            await waitFor(() => expect(screen.getByTestId('slot-price')).toHaveTextContent('$8.00'));
        } finally {
            router.dispose();
        }
    });

    it('uses the current booking mode and date when the editor reopens', async () => {
        const store = { id: 'store-a', name: 'Store A' };
        function Panel() {
            const [open, setOpen] = useState(true);
            const [next, setNext] = useState(false);
            return (
                <>
                    <button onClick={() => setOpen(false)}>Close fixture</button>
                    <button
                        onClick={() => {
                            setNext(true);
                            setOpen(true);
                        }}>
                        Open collection
                    </button>
                    <DeliverySlotSheet
                        editorOpen={open}
                        portalTarget={open ? undefined : null}
                        initialMode={next ? 'collect' : 'deliver'}
                        initialSlot={{
                            startTime: next ? '2030-07-06T10:00:00Z' : '2030-06-05T10:00:00Z',
                            endTime: next ? '2030-07-06T12:00:00Z' : '2030-06-05T12:00:00Z',
                        }}
                        postalCode="94105"
                        storeOverride={store}
                    />
                </>
            );
        }
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper
                        config={{
                            ...mockConfig,
                            deliverySlots: {
                                enabled: true,
                                provider: 'bff',
                                mode: 'store',
                                collectShippingMethodId: 'collect-method',
                                horizonDays: 14,
                                holdDurationMinutes: 30,
                                countdownThresholdMinutes: 5,
                                maxBookingsPerCustomer: 2,
                            },
                        }}
                        currency="USD">
                        <StoreLocatorProvider selectedStoreInfo={store}>
                            <Panel />
                        </StoreLocatorProvider>
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: () => ({
                    success: true,
                    territories: [{ id: 'territory-a', storeId: 'store-a', name: 'Store A' }],
                    workTypes: [
                        { id: 'work', shippingMethodId: 'method', workTypeGroupId: 'group' },
                        { id: 'collect-work', shippingMethodId: 'collect-method', workTypeGroupId: 'collect-group' },
                    ],
                }),
            },
            { path: '/resource/delivery-slots', loader: () => ({ success: true, slots: [] }) },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            expect(await screen.findByRole('tab', { name: 'Deliver', selected: true })).toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', { name: 'Close fixture' }));
            await userEvent.click(screen.getByRole('button', { name: 'Open collection' }));
            expect(await screen.findByRole('tab', { name: 'Collect', selected: true })).toBeInTheDocument();
            expect(await screen.findByTestId('scheduler-date')).toHaveTextContent('2030-07-06');
        } finally {
            router.dispose();
        }
    });

    it.each([
        'change store',
        'close panel',
        'history close and reopen',
        'history stale failure',
    ] as const)('cancels a reservation completed after %s', async (transition) => {
        clearPreSelectedSlot();
        const store = { id: 'store-a', name: 'Store A' };
        const territory = {
            id: 'territory-a',
            storeId: 'store-a',
            name: 'Store A',
            inventoryId: null,
            allItemsInStock: null,
        };
        let finish!: (value: unknown) => void;
        const reservation = new Promise((resolve) => {
            finish = resolve;
        });
        const cancel = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
        const onBooked = vi.fn();
        function Panel() {
            const [open, setOpen] = useState(true);
            const location = useLocation();
            return (
                <StoreSlotPanel
                    open={transition.startsWith('history') ? location.search === '?open=1' : open}
                    onClose={() => setOpen(false)}
                    initialMode="deliver"
                    postalCode="OLD"
                    onBooked={onBooked}
                />
            );
        }
        const router = createMemoryRouter(
            [
                {
                    path: '/',
                    element: (
                        <AllProvidersWrapper
                            config={{
                                ...mockConfig,
                                deliverySlots: {
                                    enabled: true,
                                    provider: 'bff',
                                    mode: 'store',
                                    horizonDays: 14,
                                    holdDurationMinutes: 30,
                                    countdownThresholdMinutes: 5,
                                    maxBookingsPerCustomer: 2,
                                },
                            }}
                            currency="USD">
                            <StoreLocatorProvider selectedStoreInfo={store}>
                                <Panel />
                            </StoreLocatorProvider>
                        </AllProvidersWrapper>
                    ),
                },
                {
                    path: '/resource/delivery-slots-coverage',
                    loader: () => ({ success: true, territories: [territory], workTypes: [] }),
                },
                {
                    path: '/resource/delivery-slots',
                    loader: () => ({
                        success: true,
                        slots: [{ id: 'slot', startTime: '2030-06-05T10:00:00Z', endTime: '2030-06-05T12:00:00Z' }],
                    }),
                    action: () => reservation,
                },
                { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
            ],
            {
                initialEntries: transition.startsWith('history') ? ['/', '/?open=1'] : ['/'],
                initialIndex: transition.startsWith('history') ? 1 : 0,
            }
        );
        try {
            render(<RouterProvider router={router} />);
            await userEvent.click(await screen.findByRole('button', { name: 'Book slot' }));
            if (transition.startsWith('history')) {
                await act(async () => {
                    await router.navigate(-1);
                });
                await act(async () => {
                    await router.navigate(1);
                });
            } else {
                await userEvent.click(
                    screen.getByRole('button', { name: transition === 'change store' ? 'Change' : 'Close' })
                );
            }
            await act(async () => {
                finish(
                    transition === 'history stale failure'
                        ? { success: false, error: 'SLOT_TAKEN' }
                        : { success: true, serviceAppointmentId: 'late-hold' }
                );
                await reservation;
            });
            if (transition === 'history stale failure') {
                await waitFor(() =>
                    expect(
                        screen.queryByText('That delivery window is no longer available. Please select another.')
                    ).not.toBeInTheDocument()
                );
                expect(cancel).not.toHaveBeenCalled();
                return;
            }
            await waitFor(() =>
                expect(cancel).toHaveBeenCalledWith(
                    '/resource/delivery-slot-cancel?__authContext=review-auth-version',
                    expect.objectContaining({ body: JSON.stringify({ serviceAppointmentId: 'late-hold' }) })
                )
            );
            expect(onBooked).not.toHaveBeenCalled();
            expect(readPreSelectedSlot()).toBeNull();
        } finally {
            clearPreSelectedSlot();
            vi.restoreAllMocks();
            router.dispose();
        }
    });

    it('allows a fresh shopper to book when session storage is unavailable', async () => {
        const denied = vi.spyOn(sessionStorage, 'getItem').mockImplementation(() => {
            throw new Error('storage unavailable');
        });
        const onBooked = vi.fn();
        const store = { id: 'store-a', name: 'Store A' };
        const territory = {
            id: 'territory-a',
            storeId: 'store-a',
            name: 'Store A',
            inventoryId: null,
            allItemsInStock: null,
        };
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper
                        config={{
                            ...mockConfig,
                            deliverySlots: {
                                enabled: true,
                                provider: 'bff',
                                mode: 'store',
                                horizonDays: 14,
                                holdDurationMinutes: 30,
                                countdownThresholdMinutes: 5,
                                maxBookingsPerCustomer: 2,
                            },
                        }}
                        currency="USD">
                        <StoreLocatorProvider selectedStoreInfo={store}>
                            <DeliverySlotSheet initialMode="deliver" storeOverride={store} onBooked={onBooked} />
                        </StoreLocatorProvider>
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: () => ({ success: true, territories: [territory], workTypes: [] }),
            },
            {
                path: '/resource/delivery-slots',
                loader: () => ({
                    success: true,
                    slots: [{ id: 'slot', startTime: '2030-06-05T10:00:00Z', endTime: '2030-06-05T12:00:00Z' }],
                }),
                action: () => ({ success: true, serviceAppointmentId: 'fresh-hold' }),
            },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            fireEvent.change(screen.getByLabelText(/delivery (zip code|postcode)/i), { target: { value: 'OLD' } });
            await userEvent.click(screen.getByRole('button', { name: 'Check delivery' }));
            await userEvent.click(await screen.findByRole('button', { name: 'Book slot' }));
            await waitFor(() => expect(onBooked).toHaveBeenCalledWith('fresh-hold'));
        } finally {
            denied.mockRestore();
            clearPreSelectedSlot();
            router.dispose();
        }
    });

    it('retries an unconfirmed hold after reopening and clears it only after cancellation succeeds', async () => {
        const key = 'sfcc:delivery-slot-unconfirmed-holds';
        sessionStorage.setItem(
            key,
            JSON.stringify([{ serviceAppointmentId: 'pending-hold', authVersion: auth.version }])
        );
        const cancel = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(new Response('{}', { status: 502 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }));
        const store = { id: 'store-a', name: 'Store A' };
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper
                        config={{
                            ...mockConfig,
                            deliverySlots: {
                                enabled: true,
                                provider: 'bff',
                                mode: 'store',
                                horizonDays: 14,
                                holdDurationMinutes: 30,
                                countdownThresholdMinutes: 5,
                                maxBookingsPerCustomer: 2,
                            },
                        }}
                        currency="USD">
                        <StoreLocatorProvider selectedStoreInfo={store}>
                            <DeliverySlotSheet storeOverride={store} />
                        </StoreLocatorProvider>
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: () => ({ success: true, territories: [], workTypes: [] }),
            },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
            expect(sessionStorage.getItem(key)).toContain('pending-hold');
            expect(readPreSelectedSlot()).toBeNull();
            await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
            await waitFor(() => expect(sessionStorage.getItem(key)).toBeNull());
            expect(cancel).toHaveBeenCalledTimes(2);
        } finally {
            sessionStorage.removeItem(key);
            cancel.mockRestore();
            router.dispose();
        }
    });

    it.each(['throw', 'reject'] as const)('allows retry when a reservation submit fails: %s', async (failure) => {
        const store = { id: 'store-a', name: 'Store A' };
        const territory = {
            id: 'territory-a',
            storeId: 'store-a',
            name: 'Store A',
            inventoryId: null,
            allItemsInStock: null,
        };
        const onBooked = vi.fn();
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper
                        config={{
                            ...mockConfig,
                            deliverySlots: {
                                enabled: true,
                                provider: 'bff',
                                mode: 'store',
                                horizonDays: 14,
                                holdDurationMinutes: 30,
                                countdownThresholdMinutes: 5,
                                maxBookingsPerCustomer: 2,
                            },
                        }}
                        currency="USD">
                        <StoreLocatorProvider selectedStoreInfo={store}>
                            <DeliverySlotSheet initialMode="deliver" storeOverride={store} onBooked={onBooked} />
                        </StoreLocatorProvider>
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: () => ({ success: true, territories: [territory], workTypes: [] }),
            },
            {
                path: '/resource/delivery-slots',
                loader: () => ({
                    success: true,
                    slots: [{ id: 'slot', startTime: '2030-06-05T10:00:00Z', endTime: '2030-06-05T12:00:00Z' }],
                }),
                action: () => ({ success: true, serviceAppointmentId: 'retry-hold' }),
            },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            fireEvent.change(screen.getByLabelText(/delivery (zip code|postcode)/i), { target: { value: 'OLD' } });
            await userEvent.click(screen.getByRole('button', { name: 'Check delivery' }));
            const button = await screen.findByRole('button', { name: 'Book slot' });
            submission.fail = failure;
            await userEvent.click(button);
            submission.fail = '';
            await userEvent.click(button);
            await waitFor(() => expect(onBooked).toHaveBeenCalledWith('retry-hold'));
        } finally {
            submission.fail = '';
            clearPreSelectedSlot();
            router.dispose();
        }
    });

    it.each([
        'cancelled',
        'prefixed-cancel',
        'failed',
        'newer-booking',
        'auth-switch',
        'storage-failure',
        'read-failure-after-write',
    ] as const)('reconciles a stale hold: %s', async (outcome) => {
        clearPreSelectedSlot();
        sessionStorage.removeItem('sfcc:delivery-slot-unconfirmed-holds');
        const oldId = `held-${outcome}`;
        const store = { id: 'store-a', name: 'Store A' };
        const territory = {
            id: 'territory-a',
            storeId: 'store-a',
            name: 'Store A',
            inventoryId: null,
            allItemsInStock: null,
        };
        let finish!: (value: unknown) => void;
        const reservation = new Promise((resolve) => {
            finish = resolve;
        });
        const onBooked = vi.fn();
        let finishCancel!: (response: Response) => void;
        const cancelResult = new Promise<Response>((resolve) => {
            finishCancel = resolve;
        });
        const cancel = vi.spyOn(globalThis, 'fetch').mockReturnValue(cancelResult);
        const router = createMemoryRouter(
            [
                {
                    path: '/',
                    element: (
                        <AllProvidersWrapper
                            config={{
                                ...mockConfig,
                                deliverySlots: {
                                    enabled: true,
                                    provider: 'bff',
                                    mode: 'store',
                                    horizonDays: 14,
                                    holdDurationMinutes: 30,
                                    countdownThresholdMinutes: 5,
                                    maxBookingsPerCustomer: 2,
                                },
                            }}
                            currency="USD">
                            <StoreLocatorProvider selectedStoreInfo={store}>
                                <DeliverySlotSheet initialMode="deliver" storeOverride={store} onBooked={onBooked} />
                            </StoreLocatorProvider>
                        </AllProvidersWrapper>
                    ),
                },
                {
                    path: '/resource/delivery-slots-coverage',
                    loader: () => ({ success: true, territories: [territory], workTypes: [] }),
                },
                {
                    path: '/resource/delivery-slots',
                    loader: () => ({
                        success: true,
                        slots: [{ id: 'old-slot', startTime: '2030-06-05T10:00:00Z', endTime: '2030-06-05T12:00:00Z' }],
                    }),
                    action: () => reservation,
                },
                { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
            ],
            outcome === 'prefixed-cancel' ? { basename: '/shop', initialEntries: ['/shop/'] } : undefined
        );
        try {
            const view = render(<RouterProvider router={router} />);
            const input = screen.getByLabelText(/delivery (zip code|postcode)/i);
            fireEvent.change(input, { target: { value: 'OLD' } });
            await userEvent.click(screen.getByRole('button', { name: 'Check delivery' }));
            await userEvent.click(await screen.findByRole('button', { name: 'Book old-slot' }));
            if (outcome === 'auth-switch') auth.version = 'new-auth-version';
            fireEvent.change(input, { target: { value: 'NEW' } });
            await act(async () => {
                finish({ success: true, serviceAppointmentId: oldId });
                await reservation;
            });
            await waitFor(() =>
                expect(cancel).toHaveBeenCalledWith(
                    `${outcome === 'prefixed-cancel' ? '/shop' : ''}/resource/delivery-slot-cancel?__authContext=review-auth-version`,
                    expect.objectContaining({
                        method: 'POST',
                        body: JSON.stringify({ serviceAppointmentId: oldId }),
                    })
                )
            );
            if (outcome === 'newer-booking') {
                writePreSelectedSlot('newer', '2031-01-01T10:00:00Z--2031-01-01T12:00:00Z', '', 'deliver', 'store-b');
            }
            const failStorage =
                outcome === 'storage-failure'
                    ? vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => {
                          throw new Error('storage unavailable');
                      })
                    : undefined;
            const failStorageRead =
                outcome === 'storage-failure'
                    ? vi.spyOn(sessionStorage, 'getItem').mockImplementation(() => {
                          throw new Error('storage unavailable');
                      })
                    : undefined;
            await act(async () => {
                finishCancel(
                    new Response(
                        JSON.stringify({ success: outcome === 'cancelled' || outcome === 'prefixed-cancel' }),
                        {
                            status: outcome === 'cancelled' || outcome === 'prefixed-cancel' ? 200 : 502,
                        }
                    )
                );
                await cancelResult;
            });
            expect(onBooked).not.toHaveBeenCalled();
            if (
                outcome === 'cancelled' ||
                outcome === 'prefixed-cancel' ||
                outcome === 'auth-switch' ||
                outcome === 'failed' ||
                outcome === 'storage-failure' ||
                outcome === 'read-failure-after-write'
            ) {
                expect(readPreSelectedSlot()).toBeNull();
            } else {
                expect(readPreSelectedSlot()?.slotId).toBe('newer');
            }
            if (outcome === 'failed' || outcome === 'newer-booking' || outcome === 'read-failure-after-write') {
                await waitFor(() =>
                    expect(sessionStorage.getItem('sfcc:delivery-slot-unconfirmed-holds')).toContain(oldId)
                );
                if (outcome !== 'read-failure-after-write') {
                    cancel.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
                    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
                    await waitFor(() =>
                        expect(sessionStorage.getItem('sfcc:delivery-slot-unconfirmed-holds')).toBeNull()
                    );
                }
            } else if (outcome !== 'storage-failure')
                expect(sessionStorage.getItem('sfcc:delivery-slot-unconfirmed-holds')).toBeNull();
            if (outcome === 'storage-failure') {
                expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
                cancel.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
                view.unmount();
                render(<RouterProvider router={router} />);
                await waitFor(() => expect(cancel).toHaveBeenCalledTimes(2));
                await waitFor(() =>
                    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
                );
                failStorage?.mockRestore();
                failStorageRead?.mockRestore();
            }
            if (outcome === 'read-failure-after-write') {
                const denyRead = vi.spyOn(sessionStorage, 'getItem').mockImplementation(() => {
                    throw new Error('storage unavailable');
                });
                cancel.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
                view.unmount();
                const reopened = render(<RouterProvider router={router} />);
                await waitFor(() => expect(cancel).toHaveBeenCalledTimes(2));
                await waitFor(() =>
                    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
                );
                denyRead.mockRestore();
                reopened.unmount();
                render(<RouterProvider router={router} />);
                await waitFor(() => expect(sessionStorage.getItem('sfcc:delivery-slot-unconfirmed-holds')).toBeNull());
                expect(cancel).toHaveBeenCalledTimes(2);
            }
        } finally {
            auth.version = 'review-auth-version';
            clearPreSelectedSlot();
            sessionStorage.removeItem('sfcc:delivery-slot-unconfirmed-holds');
            vi.restoreAllMocks();
            router.dispose();
        }
    });

    it('checks delivery independently from collect for the shopper-entered delivery postcode', async () => {
        const requests: URL[] = [];
        const store = { id: 'store-a', name: 'Store A' };
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper
                        config={{
                            ...mockConfig,
                            deliverySlots: {
                                enabled: true,
                                provider: 'bff',
                                mode: 'store',
                                horizonDays: 14,
                                holdDurationMinutes: 30,
                                countdownThresholdMinutes: 5,
                                maxBookingsPerCustomer: 2,
                            },
                        }}
                        currency="USD">
                        <StoreLocatorProvider selectedStoreInfo={store}>
                            <DeliverySlotSheet initialMode="collect" storeOverride={store} />
                        </StoreLocatorProvider>
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: ({ request }) => {
                    const url = new URL(request.url);
                    requests.push(url);
                    return {
                        success: true,
                        territories:
                            url.searchParams.get('mode') === 'collect'
                                ? [
                                      {
                                          id: 'territory-a',
                                          storeId: 'store-a',
                                          name: 'Store A',
                                          inventoryId: null,
                                          allItemsInStock: null,
                                      },
                                  ]
                                : [],
                        workTypes: [],
                    };
                },
            },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            await waitFor(() => expect(requests.some((url) => url.searchParams.get('mode') === 'collect')).toBe(true));
            expect(screen.getByRole('tab', { name: 'Deliver' })).toBeDisabled();
            await userEvent.type(screen.getByLabelText(/delivery (zip code|postcode)/i), '94105');
            expect(requests.filter((url) => url.searchParams.get('mode') === 'deliver')).toHaveLength(0);
            await userEvent.click(screen.getByRole('button', { name: 'Check delivery' }));
            await waitFor(() =>
                expect(
                    requests.some(
                        (url) =>
                            url.searchParams.get('mode') === 'deliver' &&
                            url.searchParams.get('postalCode') === '94105' &&
                            url.searchParams.get('storeId') === 'store-a'
                    )
                ).toBe(true)
            );
            await screen.findByText('Delivery not available for your address');
            expect(screen.getByRole('tab', { name: 'Deliver' })).toBeDisabled();
        } finally {
            router.dispose();
        }
    });
    it('explains that the selected store is unavailable when it has no Scheduler territory', async () => {
        const store = { id: 'store-missing', name: 'Missing store' };
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper
                        config={{
                            ...mockConfig,
                            deliverySlots: {
                                enabled: true,
                                provider: 'bff',
                                mode: 'store',
                                horizonDays: 14,
                                holdDurationMinutes: 30,
                                countdownThresholdMinutes: 5,
                                maxBookingsPerCustomer: 2,
                            },
                        }}
                        currency="USD">
                        <StoreLocatorProvider selectedStoreInfo={store}>
                            <DeliverySlotSheet initialMode="collect" storeOverride={store} postalCode="94105" />
                        </StoreLocatorProvider>
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: () => ({ success: true, territories: [], workTypes: [] }),
            },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            expect(await screen.findByText('Delivery slot booking is not available from this store.')).toBeVisible();
            expect(screen.queryByText('Delivery not available for your address')).not.toBeInTheDocument();
        } finally {
            router.dispose();
        }
    });
    it('does not apply stale coverage from an earlier delivery postcode', async () => {
        const store = { id: 'store-a', name: 'Store A' };
        const territory = {
            id: 'territory-a',
            storeId: 'store-a',
            name: 'Store A',
            inventoryId: null,
            allItemsInStock: null,
        };
        let resolveOld: ((value: { success: boolean; territories: never[]; workTypes: never[] }) => void) | undefined;
        const oldResponse = new Promise<{ success: boolean; territories: never[]; workTypes: never[] }>((resolve) => {
            resolveOld = resolve;
        });
        const requested: string[] = [];
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper
                        config={{
                            ...mockConfig,
                            deliverySlots: {
                                enabled: true,
                                provider: 'bff',
                                mode: 'store',
                                horizonDays: 14,
                                holdDurationMinutes: 30,
                                countdownThresholdMinutes: 5,
                                maxBookingsPerCustomer: 2,
                            },
                        }}
                        currency="USD">
                        <StoreLocatorProvider selectedStoreInfo={store}>
                            <DeliverySlotSheet initialMode="collect" storeOverride={store} />
                        </StoreLocatorProvider>
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: ({ request }) => {
                    const url = new URL(request.url);
                    if (url.searchParams.get('mode') === 'collect')
                        return { success: true, territories: [territory], workTypes: [] };
                    const zip = url.searchParams.get('postalCode') ?? '';
                    requested.push(zip);
                    return zip === 'OLD' ? oldResponse : { success: true, territories: [territory], workTypes: [] };
                },
            },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            const input = screen.getByLabelText(/delivery (zip code|postcode)/i);
            fireEvent.change(input, { target: { value: 'OLD' } });
            await userEvent.click(screen.getByRole('button', { name: 'Check delivery' }));
            await waitFor(() => expect(requested).toContain('OLD'));
            fireEvent.change(input, { target: { value: 'NEW' } });
            await userEvent.click(screen.getByRole('button', { name: 'Check delivery' }));
            await waitFor(() => expect(screen.getByRole('tab', { name: 'Deliver' })).toBeEnabled());
            resolveOld?.({ success: true, territories: [], workTypes: [] });
            await waitFor(() => expect(screen.getByRole('tab', { name: 'Deliver' })).toBeEnabled());
        } finally {
            router.dispose();
        }
    });
    it('removes old selectable slots while a changed postcode is awaiting coverage and availability', async () => {
        const store = { id: 'store-a', name: 'Store A' };
        const territory = {
            id: 'territory-a',
            storeId: 'store-a',
            name: 'Store A',
            inventoryId: null,
            allItemsInStock: null,
        };
        let resolveNew:
            | ((value: { success: boolean; territories: (typeof territory)[]; workTypes: never[] }) => void)
            | undefined;
        const newCoverage = new Promise<{ success: boolean; territories: (typeof territory)[]; workTypes: never[] }>(
            (resolve) => {
                resolveNew = resolve;
            }
        );
        let availabilityCalls = 0;
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper
                        config={{
                            ...mockConfig,
                            deliverySlots: {
                                enabled: true,
                                provider: 'bff',
                                mode: 'store',
                                horizonDays: 14,
                                holdDurationMinutes: 30,
                                countdownThresholdMinutes: 5,
                                maxBookingsPerCustomer: 2,
                            },
                        }}
                        currency="USD">
                        <StoreLocatorProvider selectedStoreInfo={store}>
                            <DeliverySlotSheet initialMode="deliver" storeOverride={store} />
                        </StoreLocatorProvider>
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: ({ request }) => {
                    const url = new URL(request.url);
                    if (url.searchParams.get('mode') === 'collect')
                        return { success: true, territories: [territory], workTypes: [] };
                    return url.searchParams.get('postalCode') === 'NEW'
                        ? newCoverage
                        : { success: true, territories: [territory], workTypes: [] };
                },
            },
            {
                path: '/resource/delivery-slots',
                loader: () => {
                    availabilityCalls++;
                    return {
                        success: true,
                        slots: [
                            {
                                id: availabilityCalls === 1 ? 'old-slot' : 'new-slot',
                                startTime: '2030-06-05T10:00:00Z',
                                endTime: '2030-06-05T12:00:00Z',
                            },
                        ],
                    };
                },
            },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            const input = screen.getByLabelText(/delivery (zip code|postcode)/i);
            fireEvent.change(input, { target: { value: 'OLD' } });
            await userEvent.click(screen.getByRole('button', { name: 'Check delivery' }));
            expect(await screen.findByRole('button', { name: 'Book old-slot' })).toBeVisible();
            fireEvent.change(input, { target: { value: 'NEW' } });
            expect(screen.queryByText('Delivery not available for your address')).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'Book old-slot' })).not.toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', { name: 'Check delivery' }));
            expect(screen.queryByRole('button', { name: 'Book old-slot' })).not.toBeInTheDocument();
            resolveNew?.({ success: true, territories: [territory], workTypes: [] });
            expect(await screen.findByRole('button', { name: 'Book new-slot' })).toBeVisible();
            expect(screen.queryByRole('button', { name: 'Book old-slot' })).not.toBeInTheDocument();
        } finally {
            router.dispose();
        }
    });
    it('retries failed coverage for the same saved delivery postcode', async () => {
        const store = { id: 'store-a', name: 'Store A' };
        const territory = {
            id: 'territory-a',
            storeId: 'store-a',
            name: 'Store A',
            inventoryId: null,
            allItemsInStock: null,
        };
        let deliveryRequests = 0;
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <AllProvidersWrapper
                        config={{
                            ...mockConfig,
                            deliverySlots: {
                                enabled: true,
                                provider: 'bff',
                                mode: 'store',
                                horizonDays: 14,
                                holdDurationMinutes: 30,
                                countdownThresholdMinutes: 5,
                                maxBookingsPerCustomer: 2,
                            },
                        }}
                        currency="USD">
                        <StoreLocatorProvider selectedStoreInfo={store}>
                            <DeliverySlotSheet initialMode="collect" storeOverride={store} postalCode="02116" />
                        </StoreLocatorProvider>
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: ({ request }) => {
                    const url = new URL(request.url);
                    if (url.searchParams.get('mode') === 'collect')
                        return { success: true, territories: [territory], workTypes: [] };
                    deliveryRequests++;
                    return deliveryRequests === 1
                        ? { success: false, error: 'unavailable' }
                        : { success: true, territories: [territory], workTypes: [] };
                },
            },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
            await waitFor(() => expect(screen.getByRole('tab', { name: 'Deliver' })).toBeEnabled());
            expect(deliveryRequests).toBe(2);
        } finally {
            router.dispose();
        }
    });
});
