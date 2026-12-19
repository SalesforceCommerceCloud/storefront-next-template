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
import {
    afterEach,
    beforeEach,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    describe,
    expect,
    it,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    vi,
} from 'vitest';
import {
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    act,
    cleanup,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    render,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    screen,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    waitFor,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    within,
} from '@testing-library/react';
import {
    clearPreSelectedSlot,
    clearPreConfirmedCache,
    setPreConfirmedCache,
    readPreSelectedSlot,
    writePreSelectedSlot,
} from '@/extensions/delivery-slots/lib/pre-selected-slot-cookie';
import { projectCartSlot } from '@/lib/cart/cart-slot-context';

// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import userEvent from '@testing-library/user-event';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { createMemoryRouter, RouterProvider, useLocation, Outlet } from 'react-router';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
vi.mock('@/providers/auth', async (original) => ({
    ...(await original<typeof import('@/providers/auth')>()),
    useAuth: () => ({ userType: 'registered', authContextVersion: 'test' }),
}));
import { mockConfig } from '@/test-utils/config';
import type { AppConfig } from '@/types/config';
import StoreLocatorProvider, {
    useStoreLocator,
    type SelectedStoreResolution,
} from '@/extensions/store-locator/providers/store-locator';
import { useStoreSelection } from '@/extensions/store-locator/providers/selection';
import StoreLocatorSheetHost from '@/extensions/store-locator/components/header/store-locator-sheet-host';
import type { SelectedStoreInfo } from '@/extensions/store-locator/stores/store-locator-store';
import { shouldRevalidate } from '@/lib/revalidation/routes/cart';
import CartSlotBridge from './cart-slot-bridge';
import { CartSlotOwner } from '@/extensions/delivery-slots/components/cart-slot-owner';
import SlotCard, { type SlotCardLabels } from './slot-card';

// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

beforeEach(() => {
    clearPreSelectedSlot();
    clearPreConfirmedCache();
});
afterEach(() => {
    cleanup();
    clearPreSelectedSlot();
    clearPreConfirmedCache();
});

// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
// Keep the cookie helpers, bridge, real owner panel, slot sheet and calendar intact.
// Branded insertion targets and unrelated basket hydration are outside this booking boundary.
vi.mock('@/targets/ui-target', () => ({ UITarget: () => null }));
vi.mock('@/extensions/store-locator/components/header/store-locator-sheet', () => ({ default: FixtureStorePicker }));
vi.mock('@/hooks/use-scapi-fetcher', () => ({
    useScapiFetcher: () => ({ load: vi.fn(), submit: vi.fn(), data: null, state: 'idle' }),
}));

const storeA: SelectedStoreInfo = {
    id: 'fixture-store-a',
    name: 'Fixture Market A',
    inventoryId: 'fixture-inventory-a',
};
const storeB: SelectedStoreInfo = {
    id: 'fixture-store-b',
    name: 'Fixture Market B',
    inventoryId: 'fixture-inventory-b',
};
const storeC: SelectedStoreInfo = {
    id: 'fixture-store-c',
    name: 'Fixture Market C',
    inventoryId: 'fixture-inventory-c',
};
function FixtureStorePicker({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
    const { select } = useStoreSelection();
    return (
        <Sheet open onOpenChange={onOpenChange}>
            <SheetContent aria-describedby={undefined}>
                <SheetTitle>Find a Store</SheetTitle>
                <button onClick={() => select(storeA)}>Select Fixture Market A</button>
                <button onClick={() => select(storeC)}>Select Fixture Market C</button>
                <button onClick={() => onOpenChange(false)}>Cancel store chooser</button>
            </SheetContent>
        </Sheet>
    );
}
const labels: SlotCardLabels = {
    delivery: 'Delivery',
    pickup: 'Collection',
    change: 'Change',
    rebook: 'Rebook',
    expired: 'Hold expired',
    held: (minutes, seconds) => `Held for ${minutes}:${seconds}`,
};
const config: AppConfig = {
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
};

function SelectedStoreStatus() {
    const store = useStoreLocator((state) => state.selectedStoreInfo);
    return <output data-testid="selected-store">{JSON.stringify(store)}</output>;
}

function BookingStatus() {
    const { search } = useLocation();
    return <output data-testid="owner-search">{search}</output>;
}

function setup({
    store = storeA,
    mode = 'deliver',
    postalCode = 'W1K',
    optionalMetadata = true,
    failFirstReservation = false,
    failStorePersistence = false,
    confirmed = false,
    resolution,
    reservationGate,
}: {
    store?: SelectedStoreInfo;
    mode?: 'deliver' | 'collect';
    postalCode?: string;
    optionalMetadata?: boolean;
    failFirstReservation?: boolean;
    failStorePersistence?: boolean;
    confirmed?: boolean;
    resolution?: Promise<SelectedStoreResolution>;
    reservationGate?: Promise<void>;
} = {}) {
    const start = new Date();
    start.setDate(start.getDate() + 1);
    start.setUTCHours(10, 0, 0, 0);
    const startTime = start.toISOString();
    const endTime = new Date(start.getTime() + 2 * 60 * 60 * 1000).toISOString();
    const oldExpiry = new Date(Date.now() + 120_000).toISOString();
    const newExpiry = new Date(Date.now() + 600_000).toISOString();
    writePreSelectedSlot(
        'held-a',
        `${startTime}--${endTime}`,
        'delivery-native',
        mode,
        storeA.id,
        oldExpiry,
        storeA.name,
        'Europe/London'
    );
    const original = readPreSelectedSlot();
    if (confirmed && original) {
        setPreConfirmedCache({
            window: original.window,
            storeId: original.storeId,
            storeName: original.storeName,
            mode: original.mode,
        });
        clearPreSelectedSlot();
    }
    const requests: Array<{ method: string; url: URL; body?: Record<string, unknown> }> = [];
    const reservations: Record<string, unknown>[] = [];
    const selections: string[] = [];
    const network = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('Only local resource routes are permitted'));
    function Page() {
        return (
            <>
                <StoreLocatorSheetHost />
                <BookingStatus />
                <SelectedStoreStatus />
                <CartSlotBridge
                    initialSlot={projectCartSlot(original)}
                    basketId="fixture-basket"
                    postalCode={postalCode}
                    shippingMethodId={mode === 'collect' ? 'collect-native' : 'delivery-native'}>
                    {(context) =>
                        context?.needsRebooking ? (
                            <button onClick={context.openContext}>Rebook</button>
                        ) : context?.bookedSlot ? (
                            <>
                                <SlotCard
                                    slot={context.bookedSlot}
                                    locale="en-GB"
                                    labels={labels}
                                    onOpenContext={context.openContext}
                                />
                                <output data-testid="owner-projection">{JSON.stringify(context.bookedSlot)}</output>
                            </>
                        ) : (
                            <p>No held booking</p>
                        )
                    }
                </CartSlotBridge>
            </>
        );
    }
    function Layout() {
        return (
            <AllProvidersWrapper config={config} currency="GBP">
                <StoreLocatorProvider selectedStoreInfo={store} selectedStoreResolution={resolution}>
                    <CartSlotOwner>
                        <Outlet />
                    </CartSlotOwner>
                </StoreLocatorProvider>
            </AllProvidersWrapper>
        );
    }
    const router = createMemoryRouter(
        [
            {
                Component: Layout,
                children: [
                    { path: '/checkout', element: <p>Checkout fixture</p> },
                    {
                        path: '/cart',
                        Component: Page,
                        loader: () => null,
                        shouldRevalidate,
                        HydrateFallback: () => null,
                    },
                    {
                        path: '/action/set-selected-store',
                        action: async ({ request }) => {
                            const id = String((await request.formData()).get('storeId'));
                            selections.push(id);
                            const canonical = [storeA, storeB, storeC].find((candidate) => candidate.id === id);
                            return failStorePersistence
                                ? { success: false, code: 'STORE_SAVE_FAILED' }
                                : {
                                      success: true,
                                      selectedStoreInfo: canonical,
                                      effects: { storeSelection: 'committed', nativeContext: 'committed' },
                                  };
                        },
                    },
                    {
                        path: '/action/delivery-slot-confirm',
                        action: ({ request }) => {
                            requests.push({ method: request.method, url: new URL(request.url) });
                            throw new Error('Pre-checkout booking must not confirm an order slot');
                        },
                    },
                    {
                        path: '/resource/delivery-slot-pricing',
                        loader: ({ request }) => {
                            requests.push({ method: request.method, url: new URL(request.url) });
                            return { success: true, prices: { 'delivery-native': 3, 'collect-native': 0 } };
                        },
                    },
                    {
                        path: '/resource/delivery-slots-coverage',
                        loader: ({ request }) => {
                            const url = new URL(request.url);
                            requests.push({ method: request.method, url });
                            const collect = url.searchParams.get('mode') === 'collect';
                            const kind = collect ? 'collect' : 'delivery';
                            const requestedStore =
                                [storeA, storeB, storeC].find(
                                    (candidate) => candidate.id === url.searchParams.get('storeId')
                                ) ?? storeA;
                            return {
                                success: true,
                                territories:
                                    !collect && !postalCode
                                        ? []
                                        : [
                                              {
                                                  id: `${kind}-territory-${requestedStore.id}`,
                                                  name: requestedStore.name,
                                                  storeId: requestedStore.id,
                                                  inventoryId: requestedStore.inventoryId,
                                                  allItemsInStock: true,
                                              },
                                          ],
                                workTypes: [
                                    {
                                        id: `${kind}-work`,
                                        name: kind,
                                        shippingMethodId: `${kind}-native`,
                                        workTypeGroupId: `${kind}-group`,
                                    },
                                ],
                            };
                        },
                    },
                    {
                        path: '/resource/delivery-slots',
                        shouldRevalidate: () => false,
                        loader: ({ request }) => {
                            const url = new URL(request.url);
                            requests.push({ method: request.method, url });
                            const kind =
                                url.searchParams.get('workTypeGroupId') === 'collect-group' ? 'collect' : 'delivery';
                            return {
                                success: true,
                                slots: [
                                    {
                                        id: `${startTime}:${endTime}:${kind}-work`,
                                        startTime,
                                        endTime,
                                        shippingMethodId: `${kind}-native`,
                                    },
                                ],
                                ...(optionalMetadata ? { timezone: 'Europe/Paris' } : {}),
                            };
                        },
                        action: async ({ request }) => {
                            const body = (await request.json()) as Record<string, unknown>;
                            requests.push({ method: request.method, url: new URL(request.url), body });
                            reservations.push(body);
                            await reservationGate;
                            if (failFirstReservation && reservations.length === 1)
                                return { success: false, error: 'SLOT_TAKEN' };
                            return {
                                success: true,
                                serviceAppointmentId: 'held-b',
                                ...(optionalMetadata ? { holdExpiresAt: newExpiry } : {}),
                            };
                        },
                    },
                ],
            },
        ],
        { initialEntries: ['/cart?keep=one'] }
    );
    render(<RouterProvider router={router} />);
    return { router, requests, reservations, selections, original, startTime, endTime, newExpiry, network };
}

type Fixture = ReturnType<typeof setup>;
async function openOwner() {
    const trigger = await screen.findByRole('button', { name: /(?:Delivery|Collection).*Change|Rebook/ });
    await userEvent.click(trigger);
    const dialog = await screen.findByRole('dialog');
    return { trigger, dialog };
}
const slotRange = /(?:\d{1,2}:\d{2}.*[–-].*\d{1,2}:\d{2}|\d{1,2}\s*-\s*\d{1,2}\s*(?:am|pm))/i;
async function selectWindow(dialog: HTMLElement) {
    const button = await within(dialog).findByRole('button', { name: slotRange });
    await userEvent.click(button);
    const confirm = within(dialog).queryByRole('button', { name: 'Choose a time' });
    if (confirm) await userEvent.click(confirm);
}
async function expectBooked(fixture: Fixture) {
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fixture.reservations).toHaveLength(1);
    expect(fixture.requests.filter(({ method }) => method === 'POST')).toHaveLength(1);
    expect(readPreSelectedSlot()?.slotId).toBe('held-b');
    expect(screen.getByTestId('owner-search')).toHaveTextContent('?keep=one');
    expect(fixture.network).not.toHaveBeenCalled();
}

afterEach(() => vi.restoreAllMocks());

describe('real cart slot-owner integration through local resource routes', () => {
    it('reconciles a delayed reservation after navigating from cart to checkout', async () => {
        let release!: () => void;
        const reservationGate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const fixture = setup({ reservationGate });
        fixture.network.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
        try {
            const { dialog } = await openOwner();
            await selectWindow(dialog);
            await waitFor(() => expect(fixture.reservations).toHaveLength(1));
            await act(async () => {
                await fixture.router.navigate('/checkout');
            });
            expect(screen.getByText('Checkout fixture')).toBeVisible();
            act(() => {
                release();
            });
            await waitFor(() =>
                expect(fixture.network).toHaveBeenCalledWith(
                    expect.stringContaining('/resource/delivery-slot-cancel'),
                    expect.objectContaining({ method: 'POST' })
                )
            );
            expect(readPreSelectedSlot()).toEqual(fixture.original);
        } finally {
            fixture.router.dispose();
        }
    });

    it('opens one real owner panel and preserves the held cookies and focus on cancel without reserving', async () => {
        const fixture = setup();
        try {
            const { trigger, dialog } = await openOwner();
            await within(dialog).findByRole('button', { name: slotRange });
            expect(screen.getAllByRole('dialog')).toHaveLength(1);
            expect(fixture.reservations).toHaveLength(0);
            expect(readPreSelectedSlot()).toEqual(fixture.original);
            await userEvent.keyboard('{Escape}');
            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
            await waitFor(() => expect(trigger).toHaveFocus());
            expect(readPreSelectedSlot()).toEqual(fixture.original);
            expect(fixture.requests.every(({ method }) => method === 'GET')).toBe(true);
            expect(fixture.network).not.toHaveBeenCalled();
        } finally {
            fixture.router.dispose();
        }
    });

    it.each([
        false,
        true,
    ])('requires a canonical choice when booking and current store differ (confirmed=%s)', async (confirmed) => {
        const fixture = setup({ store: storeB, confirmed });
        try {
            await openOwner();
            expect(await screen.findByRole('button', { name: 'Select Fixture Market A' })).toBeVisible();
            expect(fixture.reservations).toHaveLength(0);
            expect(JSON.parse(screen.getByTestId('selected-store').textContent ?? '')).toMatchObject(storeB);
            await userEvent.click(screen.getByRole('button', { name: 'Select Fixture Market A' }));
            await screen.findByRole('button', { name: slotRange });
            expect(fixture.selections).toEqual([storeA.id]);
            expect(JSON.parse(screen.getByTestId('selected-store').textContent ?? '')).toMatchObject(storeA);
        } finally {
            fixture.router.dispose();
        }
    });

    it('does not present a hold as valid until the real store resolution settles', async () => {
        let resolve!: (value: SelectedStoreResolution) => void;
        const resolution = new Promise<SelectedStoreResolution>((done) => {
            resolve = done;
        });
        const fixture = setup({ resolution });
        try {
            expect(await screen.findByRole('button', { name: 'Rebook' })).toBeVisible();
            expect(screen.queryByTestId('owner-projection')).not.toBeInTheDocument();
            await act(async () => {
                resolve({ selectedStoreInfo: storeA, error: null });
                await resolution;
            });
            expect(await screen.findByRole('button', { name: /Delivery.*Change/ })).toBeVisible();
        } finally {
            fixture.router.dispose();
        }
    });

    it('preserves the old hold after a failed explicit replacement, then publishes the real new cookies and clear event', async () => {
        const fixture = setup({ failFirstReservation: true });
        const booked = vi.fn();
        window.addEventListener('sfcc:delivery-slot-booked', booked);
        try {
            const { dialog } = await openOwner();
            await within(dialog).findByRole('button', { name: slotRange });
            await userEvent.click(within(dialog).getByRole('button', { name: 'Change' }));
            await userEvent.click(await screen.findByRole('button', { name: 'Select Fixture Market C' }));
            await selectWindow(dialog);
            await within(dialog).findByRole('alert');
            expect(fixture.reservations).toHaveLength(1);
            expect(readPreSelectedSlot()).toEqual(fixture.original);
            await selectWindow(dialog);
            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
            expect(fixture.reservations).toHaveLength(2);
            expect(booked).toHaveBeenCalledTimes(1);
            expect(fixture.requests.filter(({ method }) => method === 'POST')).toHaveLength(2);
            expect(fixture.reservations[1]).toMatchObject({
                territoryId: `delivery-territory-${storeC.id}`,
                workTypeId: 'delivery-work',
            });
            await waitFor(() => expect(fixture.selections).toEqual([storeC.id]));
            expect(readPreSelectedSlot()).toMatchObject({
                slotId: 'held-b',
                storeId: storeC.id,
                mode: 'deliver',
                timezone: 'Europe/Paris',
                holdExpiresAt: fixture.newExpiry,
            });
            expect(JSON.parse(screen.getByTestId('owner-projection').textContent ?? '')).toMatchObject({
                id: 'held-b',
                timeZone: 'Europe/Paris',
                holdExpiresAt: fixture.newExpiry,
            });
            act(() => {
                clearPreSelectedSlot();
                window.dispatchEvent(new Event('sfcc:delivery-slot-cleared'));
            });
            expect(screen.getByText('No held booking')).toBeVisible();
            expect(screen.queryByRole('button', { name: /Change/ })).not.toBeInTheDocument();
            expect(fixture.network).not.toHaveBeenCalled();
        } finally {
            window.removeEventListener('sfcc:delivery-slot-booked', booked);
            fixture.router.dispose();
        }
    });

    it('preserves the canonical store and hold on chooser cancel', async () => {
        const fixture = setup();
        try {
            const { dialog } = await openOwner();
            await within(dialog).findByRole('button', { name: slotRange });
            await userEvent.click(within(dialog).getByRole('button', { name: 'Change' }));
            await screen.findByRole('button', { name: 'Select Fixture Market C' });
            expect(JSON.parse(screen.getByTestId('selected-store').textContent ?? '')).toMatchObject(storeA);
            expect(fixture.selections).toEqual([]);
            await userEvent.click(screen.getByRole('button', { name: 'Cancel store chooser' }));
            expect(JSON.parse(screen.getByTestId('selected-store').textContent ?? '')).toMatchObject(storeA);
            await userEvent.click(
                within(dialog).getByRole('button', { name: /Choose (?:(?:a|your) )?(?:store|boutique)/i })
            );
            expect(await screen.findByRole('button', { name: 'Select Fixture Market C' })).toBeVisible();
            await userEvent.keyboard('{Escape}');
            expect(
                await within(dialog).findByRole('button', { name: /Choose (?:(?:a|your) )?(?:store|boutique)/i })
            ).toBeVisible();
            await userEvent.keyboard('{Escape}');
            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
            expect(JSON.parse(screen.getByTestId('selected-store').textContent ?? '')).toMatchObject(storeA);
            expect(readPreSelectedSlot()).toEqual(fixture.original);
        } finally {
            fixture.router.dispose();
        }
    });

    it('commits an explicit store choice before booking; canceling the slot retains the old hold', async () => {
        const fixture = setup();
        try {
            const { dialog } = await openOwner();
            await within(dialog).findByRole('button', { name: slotRange });
            await userEvent.click(within(dialog).getByRole('button', { name: 'Change' }));
            await userEvent.click(await screen.findByRole('button', { name: 'Select Fixture Market C' }));
            await within(dialog).findByRole('heading', { name: storeC.name });
            expect(fixture.selections).toEqual([storeC.id]);
            await userEvent.keyboard('{Escape}');
            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
            expect(JSON.parse(screen.getByTestId('selected-store').textContent ?? '')).toMatchObject(storeC);
            expect(readPreSelectedSlot()).toEqual(fixture.original);
            expect(screen.getByRole('button', { name: 'Rebook' })).toBeVisible();
            expect(screen.queryByTestId('owner-projection')).not.toBeInTheDocument();
        } finally {
            fixture.router.dispose();
        }
    });

    it('does not advance or book when canonical store selection fails', async () => {
        const fixture = setup({ store: storeB, failStorePersistence: true });
        try {
            await openOwner();
            await userEvent.click(await screen.findByRole('button', { name: 'Select Fixture Market A' }));
            await waitFor(() => expect(fixture.selections).toEqual([storeA.id]));
            expect(fixture.reservations).toHaveLength(0);
            expect(JSON.parse(screen.getByTestId('selected-store').textContent ?? '')).toMatchObject(storeB);
            expect(readPreSelectedSlot()).toEqual(fixture.original);
        } finally {
            fixture.router.dispose();
        }
    });

    it('does not carry old optional expiry or timezone onto a replacement that omits them', async () => {
        const fixture = setup({ optionalMetadata: false });
        try {
            const { dialog } = await openOwner();
            await selectWindow(dialog);
            await expectBooked(fixture);
            expect(readPreSelectedSlot()?.holdExpiresAt).toBeUndefined();
            expect(readPreSelectedSlot()?.timezone).toBeUndefined();
            expect(JSON.parse(screen.getByTestId('owner-projection').textContent ?? '')).not.toHaveProperty(
                'holdExpiresAt'
            );
            expect(JSON.parse(screen.getByTestId('owner-projection').textContent ?? '')).not.toHaveProperty('timeZone');
            expect(screen.queryByText(/Held for/)).not.toBeInTheDocument();
        } finally {
            fixture.router.dispose();
        }
    });

    it('books collection without a delivery postcode using the collection territory, work type and method', async () => {
        const fixture = setup({ mode: 'collect', postalCode: '' });
        try {
            const { dialog } = await openOwner();
            expect(fixture.reservations).toHaveLength(0);
            await selectWindow(dialog);
            await expectBooked(fixture);
            expect(fixture.reservations[0]).toMatchObject({
                territoryId: `collect-territory-${storeA.id}`,
                workTypeId: 'collect-work',
            });
            expect(readPreSelectedSlot()).toMatchObject({ mode: 'collect', methodId: 'collect-native' });
            expect(screen.getByRole('button', { name: /Collection.*Change/ })).toBeVisible();
        } finally {
            fixture.router.dispose();
        }
    });
});
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

it('projects the actual encoded held-cookie fields without requiring store UI state', () => {
    writePreSelectedSlot(
        'held-slot',
        '2030-06-05T10:00:00Z--2030-06-05T12:00:00Z',
        'native-method',
        'collect',
        'fixture-store',
        undefined,
        undefined,
        'Europe/Paris'
    );
    expect(projectCartSlot(readPreSelectedSlot())).toEqual({
        id: 'held-slot',
        mode: 'pickup',
        startTime: '2030-06-05T10:00:00Z',
        endTime: '2030-06-05T12:00:00Z',
        timeZone: 'Europe/Paris',
    });
});
