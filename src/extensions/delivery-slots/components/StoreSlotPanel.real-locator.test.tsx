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
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { useLayoutEffect, useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { mockConfig } from '@/test-utils/config';
import StoreLocatorProvider, { useStoreLocatorApi } from '@/extensions/store-locator/providers/store-locator';
import StoreLocatorSheetHost from '@/extensions/store-locator/components/header/store-locator-sheet-host';
import CheckoutStoreSelectionHost from '@/extensions/store-locator/components/checkout/checkout-store-selection-host';
import StoreSlotPanel from './StoreSlotPanel';

vi.mock('@/targets/ui-target', () => ({ UITarget: () => null }));

describe('store slot panel with the real locator', () => {
    it.each([
        ['storefront', StoreLocatorSheetHost, true],
        ['checkout', CheckoutStoreSelectionHost, true],
        ['storefront after a normal open', StoreLocatorSheetHost, false],
        ['checkout after a normal open', CheckoutStoreSelectionHost, false],
    ])('retains chooser ownership and advances after a null store selection is committed in %s', async (_location, Host, initiallyRequired) => {
        const selected = { id: 'store-A', name: 'Market A', inventoryId: 'inventory-A' };
        const writes: string[] = [];
        let storeApi: ReturnType<typeof useStoreLocatorApi> | undefined;
        function SeedSearch() {
            const api = useStoreLocatorApi();
            storeApi = api;
            useLayoutEffect(() => {
                api.setState({ searchResult: { success: true, stores: { data: [selected], limit: 1, total: 1 } } });
            }, [api]);
            return null;
        }
        function Page() {
            const [open, setOpen] = useState(true);
            const [required, setRequired] = useState(initiallyRequired);
            return (
                <AllProvidersWrapper
                    config={{
                        ...mockConfig,
                        features: {
                            ...mockConfig.features,
                            storeEntry: { enabled: false, fulfillmentModes: ['pickup', 'delivery'] },
                        },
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
                    currency="GBP">
                    <StoreLocatorProvider selectedStoreInfo={null}>
                        <SeedSearch />
                        <Host />
                        <button
                            onClick={() => {
                                setRequired(true);
                                setOpen(true);
                            }}>
                            Reopen panel
                        </button>
                        <StoreSlotPanel
                            open={open}
                            onClose={() => setOpen(false)}
                            requireStoreSelection={required}
                            postalCode="W1K"
                            basketId="basket"
                        />
                    </StoreLocatorProvider>
                </AllProvidersWrapper>
            );
        }
        const router = createMemoryRouter([
            { path: '/', Component: Page },
            {
                path: '/action/set-selected-store',
                action: async ({ request }) => {
                    const data = await request.formData();
                    writes.push(String(data.get('storeId')));
                    return {
                        success: true,
                        selectedStoreInfo: selected,
                        effects: { storeSelection: 'committed', nativeContext: 'committed' },
                    };
                },
            },
            {
                path: '/resource/delivery-slots-coverage',
                loader: () => ({
                    success: true,
                    territories: [
                        {
                            id: 'territory-A',
                            storeId: selected.id,
                            name: selected.name,
                            inventoryId: selected.inventoryId,
                            allItemsInStock: true,
                        },
                    ],
                    workTypes: [],
                }),
            },
            { path: '/resource/appointment-territories', loader: () => ({ success: false, territories: [] }) },
            { path: '/resource/boutiques', loader: () => ({ success: true, stores: [selected] }) },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            expect(await screen.findByRole('dialog', { name: /^Find a (Store|Boutique)$/ })).toBeVisible();
            expect(screen.getAllByRole('dialog')).toHaveLength(1);
            // Canonical locator renders a radio; the Luxury overlay renders a boutique button.
            const storeOption = await waitFor(() => {
                const option =
                    screen.queryByRole('radio', { name: /Market A/ }) ??
                    screen.queryByTestId('boutique-option-store-A');
                if (!option) throw new Error('Expected the selected store to be available in the locator');
                expect(option).toBeVisible();
                return option;
            });
            await userEvent.click(storeOption);
            await waitFor(() => expect(writes).toEqual(['store-A']));
            expect(await screen.findByRole('heading', { name: 'Market A' })).toBeVisible();
            await userEvent.click(screen.getByRole('button', { name: 'Close' }));
            if (!initiallyRequired) act(() => storeApi?.setState({ selectedStoreInfo: null }));
            await userEvent.click(screen.getByRole('button', { name: 'Reopen panel' }));
            expect(await screen.findByRole('dialog', { name: /^Find a (Store|Boutique)$/ })).toBeVisible();
            expect(screen.queryByRole('heading', { name: 'Market A' })).not.toBeInTheDocument();
            // Simulate the native chooser's confirmed-selection notification after its write.
            act(() => {
                const state = storeApi?.getState();
                if (!state?.chooserOwner) throw new Error('Expected a chooser owner');
                storeApi?.setState({
                    isOpen: false,
                    confirmedSelection: {
                        owner: state.chooserOwner,
                        session: state.session,
                        generation: state.generation,
                        store: selected,
                    },
                });
            });
            expect(await screen.findByRole('heading', { name: 'Market A' })).toBeVisible();
        } finally {
            router.dispose();
        }
    });
    it.each([false, true])('closes only its own chooser on controlled close (newer chooser: %s)', async (newer) => {
        let api: ReturnType<typeof useStoreLocatorApi> | undefined;
        function Page() {
            const [open, setOpen] = useState(true);
            function Capture() {
                api = useStoreLocatorApi();
                return null;
            }
            return (
                <AllProvidersWrapper>
                    <StoreLocatorProvider selectedStoreInfo={null}>
                        <Capture />
                        <button onClick={() => setOpen(false)}>Close controlled</button>
                        <StoreSlotPanel open={open} onClose={() => setOpen(false)} requireStoreSelection />
                    </StoreLocatorProvider>
                </AllProvidersWrapper>
            );
        }
        const router = createMemoryRouter([
            { path: '/', Component: Page },
            { path: '/resource/delivery-slot-pricing', loader: () => ({ success: true, prices: {} }) },
        ]);
        try {
            render(<RouterProvider router={router} />);
            await waitFor(() => expect(api?.getState().isOpen).toBe(true));
            const session = api?.getState().session;
            if (newer) act(() => api?.getState().openChooser({ owner: 'another-owner' }));
            fireEvent.click(screen.getByText('Close controlled'));
            expect(api?.getState().isOpen).toBe(newer);
            if (newer) expect(api?.getState().session).not.toBe(session);
        } finally {
            router.dispose();
        }
    });
});
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
