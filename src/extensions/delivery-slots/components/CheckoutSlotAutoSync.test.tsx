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
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    clearPreConfirmedCache,
    clearPreSelectedSlot,
    getPreConfirmedCache,
    setPreConfirmedCache,
} from '../lib/pre-selected-slot-cookie';
import CheckoutSlotAutoSync from './CheckoutSlotAutoSync';

const mock = vi.hoisted(() => ({ storeId: 'A' }));
vi.mock('../lib/use-authoritative-slot-store', () => ({ useAuthoritativeSlotStore: () => mock.storeId }));
vi.mock('@/extensions/store-locator/providers/store-locator', () => ({
    useStoreLocator: (selector: (state: unknown) => unknown) =>
        selector({ selectedStoreInfo: null, setSelectedStoreInfo: vi.fn() }),
}));
vi.mock('@/hooks/use-auth-fetcher', async () => ({ useAuthFetcher: (await import('react-router')).useFetcher }));

afterEach(() => {
    clearPreSelectedSlot();
    clearPreConfirmedCache();
});

describe('checkout slot coverage request ownership', () => {
    it('does not clear a newer booking at the same store and mode after an old validation returns', async () => {
        let finish!: (value: unknown) => void;
        const first = new Promise((resolve) => {
            finish = resolve;
        });
        let calls = 0;
        mock.storeId = 'A';
        setPreConfirmedCache({ storeId: 'A', window: 'old', mode: 'collect' });
        const router = createMemoryRouter([
            {
                path: '/',
                element: (
                    <CheckoutSlotAutoSync
                        deliverySlotsEnabled
                        deliverySlotsMode="store"
                        shippingAddressFetcherState="idle"
                        shippingAddressFetcherData={undefined}
                        cart={{
                            basketId: 'basket',
                            shipments: [{ shipmentId: 'me', shippingAddress: { postalCode: '12345' } }],
                        }}
                    />
                ),
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: () => (++calls === 1 ? first : { success: true, territories: [{ storeId: 'A' }] }),
            },
        ]);
        try {
            render(<RouterProvider router={router} />);
            await waitFor(() => expect(calls).toBe(1));
            act(() => {
                setPreConfirmedCache({ storeId: 'A', window: 'new', mode: 'collect' });
                window.dispatchEvent(new Event('sfcc:delivery-slot-booked'));
            });
            await waitFor(() => expect(calls).toBe(2));
            await act(async () => {
                finish({ success: true, territories: [] });
                await first;
            });
            expect(getPreConfirmedCache()?.window).toBe('new');
        } finally {
            router.dispose();
        }
    });

    it('validates a newly booked collection using collect coverage', async () => {
        const requests: URL[] = [];
        mock.storeId = 'A';
        function Page() {
            return (
                <CheckoutSlotAutoSync
                    deliverySlotsEnabled
                    deliverySlotsMode="store"
                    shippingAddressFetcherState="idle"
                    shippingAddressFetcherData={undefined}
                    cart={{
                        basketId: 'basket',
                        shipments: [{ shipmentId: 'me', shippingAddress: { postalCode: '12345' } }],
                    }}
                />
            );
        }
        const router = createMemoryRouter([
            { path: '/', Component: Page },
            {
                path: '/resource/delivery-slots-coverage',
                loader: ({ request }) => {
                    const url = new URL(request.url);
                    requests.push(url);
                    return {
                        success: true,
                        territories: url.searchParams.get('mode') === 'collect' ? [{ storeId: 'A' }] : [],
                    };
                },
            },
        ]);
        try {
            render(<RouterProvider router={router} />);
            act(() => {
                setPreConfirmedCache({ storeId: 'A', window: 'collection', mode: 'collect' });
                window.dispatchEvent(new Event('sfcc:delivery-slot-booked'));
            });
            await waitFor(() => expect(requests).toHaveLength(1));
            expect(requests[0].searchParams.get('mode')).toBe('collect');
            await waitFor(() => expect(getPreConfirmedCache()?.mode).toBe('collect'));
        } finally {
            router.dispose();
        }
    });

    it('requests and retains B when a delayed response for A returns at the same postal code', async () => {
        let resolveA!: (value: unknown) => void;
        const deferredA = new Promise((done) => {
            resolveA = done;
        });
        const requested: string[] = [];
        setPreConfirmedCache({ storeId: 'A', window: 'A-window' });
        mock.storeId = 'A';
        function Page() {
            const [, setVersion] = useState(0);
            return (
                <>
                    <button
                        onClick={() => {
                            mock.storeId = 'B';
                            setPreConfirmedCache({ storeId: 'B', window: 'B-window' });
                            window.dispatchEvent(new Event('sfcc:delivery-slot-booked'));
                            setVersion((v) => v + 1);
                        }}>
                        Use B
                    </button>
                    <CheckoutSlotAutoSync
                        deliverySlotsEnabled
                        deliverySlotsMode="store"
                        shippingAddressFetcherState="idle"
                        shippingAddressFetcherData={undefined}
                        cart={{
                            basketId: 'basket',
                            shipments: [{ shipmentId: 'me', shippingAddress: { postalCode: '12345' } }],
                        }}
                    />
                </>
            );
        }
        const router = createMemoryRouter([
            { path: '/', Component: Page },
            {
                path: '/resource/delivery-slots-coverage',
                loader: ({ request }) => {
                    const store = new URL(request.url).searchParams.get('storeId') ?? '';
                    requested.push(store);
                    return store === 'A' ? deferredA : { success: true, territories: [{ storeId: 'B' }] };
                },
            },
        ]);
        try {
            render(<RouterProvider router={router} />);
            await waitFor(() => expect(requested).toEqual(['A']));
            await userEvent.click(screen.getByRole('button', { name: 'Use B' }));
            await waitFor(() => expect(requested).toEqual(['A', 'B']));
            await act(async () => {
                resolveA({ success: true, territories: [{ storeId: 'A' }] });
                await deferredA;
            });
            expect(getPreConfirmedCache()?.storeId).toBe('B');
        } finally {
            router.dispose();
        }
    });
});
