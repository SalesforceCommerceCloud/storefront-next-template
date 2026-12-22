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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { renderToString } from 'react-dom/server';
import { hydrateRoot, type Root } from 'react-dom/client';
import { StrictMode, useState, type ComponentProps } from 'react';
import SlotCard, { type SlotCardLabels } from '@/components/cart/slot-card';
import type { CartFulfillmentContext } from '@/components/cart/cart-fulfillment-summary';
import type StoreSlotPanel from '@/extensions/delivery-slots/components/StoreSlotPanel';
import { setPreConfirmedCache, clearPreConfirmedCache } from '@/extensions/delivery-slots/lib/pre-selected-slot-cookie';
import { projectCartSlot } from '@/lib/cart/cart-slot-context';
import CartSlotBridge from './cart-slot-bridge';
import { CartSlotOwner } from '@/extensions/delivery-slots/components/cart-slot-owner';

type PanelProps = ComponentProps<typeof StoreSlotPanel>;
const mocks = vi.hoisted(() => ({
    enabled: true,
    mode: 'store',
    read: vi.fn(),
    panel: undefined as PanelProps | undefined,
    nextBooking: undefined as { slotId: string } | undefined,
    authoritativeStoreId: 'store-A' as string | null,
    selectedStoreInfo: null as { id: string; fulfillmentMode: 'delivery' | 'pickup' } | null,
    userType: 'registered' as 'registered' | 'guest',
}));
vi.mock('@/providers/auth', () => ({ useAuth: () => ({ userType: mocks.userType }) }));
vi.mock('@/hooks/use-navigate', async () => ({ useNavigate: (await import('react-router')).useNavigate }));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({
    useConfig: () => ({ deliverySlots: { enabled: mocks.enabled, mode: mocks.mode } }),
}));
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
vi.mock('@/extensions/store-locator/providers/store-locator', () => ({
    useStoreLocator: (selector: (state: { selectedStoreInfo: typeof mocks.selectedStoreInfo }) => unknown) =>
        selector({ selectedStoreInfo: mocks.selectedStoreInfo }),
}));
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
vi.mock('@/extensions/delivery-slots/lib/use-authoritative-slot-store', () => ({
    useAuthoritativeSlotStore: () => mocks.authoritativeStoreId,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/extensions/delivery-slots/lib/pre-selected-slot-cookie', async (original) => ({
    ...(await original<typeof import('@/extensions/delivery-slots/lib/pre-selected-slot-cookie')>()),
    readPreSelectedSlot: mocks.read,
}));
vi.mock('@/extensions/delivery-slots/components/StoreSlotPanel', () => ({
    default: (props: PanelProps) => {
        mocks.panel = props;
        if (!props.open) return null;
        return (
            <div role="dialog" aria-label="Owner store and slot picker">
                <button
                    onClick={props.onClose}
                    onKeyDown={(event) => {
                        if (event.key === 'Escape') props.onClose();
                    }}>
                    Cancel rebooking
                </button>
                <button
                    onClick={() => {
                        if (!mocks.nextBooking) throw new Error('Missing test booking');
                        mocks.read.mockReturnValue(mocks.nextBooking);
                        window.dispatchEvent(new Event('sfcc:delivery-slot-booked'));
                        props.onClose();
                    }}>
                    Complete owner reservation
                </button>
            </div>
        );
    },
}));

const ownerSlot = {
    slotId: 'held-appointment',
    storeId: 'store-A',
    window: '2030-06-05T10:00:00Z--2030-06-05T12:00:00Z',
    methodId: 'native-method',
    mode: 'deliver',
    timezone: 'Europe/London',
};
const labels: SlotCardLabels = {
    delivery: 'Delivery',
    pickup: 'Collection',
    change: 'Change',
    rebook: 'Rebook',
    expired: 'Hold expired',
    held: (minutes, seconds) => `Held for ${minutes}:${seconds}`,
};
function content(context?: CartFulfillmentContext) {
    if (context?.verifying) return <div data-testid="verifying-slot" />;
    return context?.bookedSlot && !context.needsRebooking ? (
        <>
            <SlotCard slot={context.bookedSlot} onOpenContext={context.openContext} locale="en-GB" labels={labels} />
            <output data-testid="slot-data">{JSON.stringify(context.bookedSlot)}</output>
        </>
    ) : (
        <p>No booked slot</p>
    );
}
function Navigation() {
    const { search, pathname } = useLocation();
    const navigate = useNavigate();
    return (
        <>
            <output data-testid="search">{search}</output>
            <output data-testid="pathname">{pathname}</output>
            <button onClick={() => navigate(-1)}>History back</button>
            <button onClick={() => navigate(1)}>History forward</button>
        </>
    );
}
function app(basketId = 'basket-A', initial = projectCartSlot(ownerSlot), entry = '/cart?keep=one&filter=two') {
    return (
        <MemoryRouter initialEntries={[entry]}>
            <CartSlotOwner>
                <Navigation />
                <CartSlotBridge
                    initialSlot={initial}
                    basketId={basketId}
                    postalCode="W1K"
                    shippingMethodId="native-method">
                    {content}
                </CartSlotBridge>
            </CartSlotOwner>
        </MemoryRouter>
    );
}

beforeEach(() => {
    clearPreConfirmedCache();
    vi.clearAllMocks();
    mocks.authoritativeStoreId = 'store-A';
    mocks.selectedStoreInfo = null;
    mocks.enabled = true;
    mocks.userType = 'registered';
    mocks.mode = 'store';
    mocks.panel = undefined;
    mocks.nextBooking = undefined;
    mocks.read.mockReturnValue(ownerSlot);
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    clearPreConfirmedCache();
});

describe('cart slot bridge', () => {
    it('opens a requested editor when its deferred owner loads after the cart', async () => {
        function DelayedOwner() {
            const [ready, setReady] = useState(false);
            return (
                <>
                    <button onClick={() => setReady(true)}>Load slot owner</button>
                    <CartSlotBridge initialSlot={projectCartSlot(ownerSlot)}>{content}</CartSlotBridge>
                    {ready && <CartSlotOwner />}
                </>
            );
        }
        render(
            <StrictMode>
                <MemoryRouter initialEntries={['/cart?cartSlot=change']}>
                    <DelayedOwner />
                </MemoryRouter>
            </StrictMode>
        );
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Load slot owner' }));
        expect(await screen.findByRole('dialog')).toBeVisible();
    });

    it('requires store confirmation and does not seed a stale window for a direct editor URL', async () => {
        mocks.authoritativeStoreId = 'store-B';
        mocks.selectedStoreInfo = { id: 'store-B', fulfillmentMode: 'delivery' };
        render(app('basket-A', projectCartSlot(ownerSlot), '/cart?cartSlot=change'));
        await screen.findByRole('dialog');
        await waitFor(() => expect(mocks.panel?.requireStoreSelection).toBe(true));
        expect(mocks.panel?.initialSlot).toBeNull();
    });

    it('sends a guest to sign-in for a direct editor URL and preserves the return location', async () => {
        mocks.userType = 'guest';
        render(app('basket-A', projectCartSlot(ownerSlot), '/cart?keep=one&cartSlot=change'));
        await waitFor(() => expect(screen.getByTestId('pathname')).toHaveTextContent('/login'));
        expect(new URLSearchParams(screen.getByTestId('search').textContent ?? '').get('returnUrl')).toBe(
            '/cart?keep=one&cartSlot=change'
        );
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('sends a guest to sign-in when the cart slot button is used', async () => {
        mocks.userType = 'guest';
        render(app());
        await userEvent.click(await screen.findByRole('button', { name: /change/i }));
        await waitFor(() => expect(screen.getByTestId('pathname')).toHaveTextContent('/login'));
        expect(new URLSearchParams(screen.getByTestId('search').textContent ?? '').get('returnUrl')).toBe(
            '/cart?keep=one&filter=two&cartSlot=change'
        );
    });
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    it.each([
        { storeId: 'store-A', mode: 'delivery', expected: 'delivery' },
        { storeId: 'store-A', mode: 'pickup', expected: 'pickup' },
        { storeId: 'store-B', mode: 'pickup', expected: 'unknown' },
    ] as const)('exposes only a verified store mode for the unbooked prompt: %j', ({ storeId, mode, expected }) => {
        mocks.read.mockReturnValue(null);
        mocks.selectedStoreInfo = { id: storeId, fulfillmentMode: mode };
        render(
            <MemoryRouter>
                <CartSlotBridge>{(context) => <p>{context?.preferredMode ?? 'unknown'}</p>}</CartSlotBridge>
            </MemoryRouter>
        );
        expect(screen.getByText(expected)).toBeInTheDocument();
    });
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    it.each([
        { enabled: false, mode: 'store' },
        { enabled: true, mode: 'address' },
    ])('preserves the Router-free disabled/address path: %j', ({ enabled, mode }) => {
        mocks.enabled = enabled;
        mocks.mode = mode;
        render(<CartSlotBridge initialSlot={projectCartSlot(ownerSlot)}>{content}</CartSlotBridge>);
        expect(screen.getByText('No booked slot')).toBeInTheDocument();
        expect(mocks.read).not.toHaveBeenCalled();
        expect(mocks.panel).toBeUndefined();
    });

    it('shows the confirmed owner cache after checkout has cleared its held-slot cookies', async () => {
        mocks.read.mockReturnValue(null);
        setPreConfirmedCache({
            window: ownerSlot.window,
            storeId: 'store-A',
            mode: 'collect',
            timezone: ownerSlot.timezone,
        });
        const user = userEvent.setup();
        render(app('basket-A', null));
        const card = await screen.findByRole('button', { name: /Collection.*Change/ });
        expect(card).toBeVisible();
        await user.click(card);
        await screen.findByRole('dialog');
        expect(mocks.panel?.initialSlot).toMatchObject({
            startTime: '2030-06-05T10:00:00Z',
            endTime: '2030-06-05T12:00:00Z',
        });
        await user.click(screen.getByRole('button', { name: 'Cancel rebooking' }));
        expect(screen.getByRole('button', { name: /Collection.*Change/ })).toBeVisible();
    });

    it('opens exactly the lazy owner picker through the URL, preserves other params and forwards basket inputs', async () => {
        const user = userEvent.setup();
        render(app());
        expect(mocks.panel).toBeUndefined();
        await user.click(screen.getByRole('button', { name: /Delivery.*Change/ }));
        expect(await screen.findAllByRole('dialog')).toHaveLength(1);
        expect(screen.getByTestId('search')).toHaveTextContent('?keep=one&filter=two&cartSlot=change');
        expect(mocks.panel).toMatchObject({
            open: true,
            basketId: 'basket-A',
            postalCode: 'W1K',
            shippingMethodId: 'native-method',
            initialMode: 'deliver',
        });
        await user.click(screen.getByRole('button', { name: 'Cancel rebooking' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByTestId('search')).toHaveTextContent('?keep=one&filter=two');
        expect(screen.getAllByRole('button', { name: /Delivery.*Change/ })).toHaveLength(1);
        expect(JSON.parse(screen.getByTestId('slot-data').textContent ?? '')).toEqual(projectCartSlot(ownerSlot));
    });

    it('uses browser back/forward for picker visibility', async () => {
        const user = userEvent.setup();
        render(app());
        await user.click(screen.getByRole('button', { name: /Change/ }));
        await screen.findByRole('dialog');
        await user.click(screen.getByRole('button', { name: 'History back' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'History forward' }));
        expect(await screen.findAllByRole('dialog')).toHaveLength(1);
    });

    it.each(['Cancel', 'Escape'])('returns focus to the invoking card after %s closes the picker', async (close) => {
        const user = userEvent.setup();
        render(app());
        const trigger = screen.getByRole('button', { name: /Delivery.*Change/ });
        // A pointer activation can invoke a button without moving browser focus to it.
        fireEvent.click(trigger);
        await screen.findByRole('dialog');
        const cancel = screen.getByRole('button', { name: 'Cancel rebooking' });
        if (close === 'Cancel') {
            await user.click(cancel);
        } else {
            cancel.focus();
            await user.keyboard('{Escape}');
        }
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        await waitFor(() => expect(trigger).toHaveFocus());
    });

    it('does not focus an invoking card removed while the picker is open', async () => {
        const user = userEvent.setup();
        render(app());
        const trigger = screen.getByRole('button', { name: /Delivery.*Change/ });
        await user.click(trigger);
        await screen.findByRole('dialog');
        const focus = vi.spyOn(trigger, 'focus');
        act(() => {
            mocks.read.mockReturnValue(null);
            window.dispatchEvent(new Event('sfcc:delivery-slot-cleared'));
        });
        expect(trigger.isConnected).toBe(false);
        await user.click(screen.getByRole('button', { name: 'Cancel rebooking' }));
        await act(async () => {
            await new Promise((resolve) => window.setTimeout(resolve, 0));
        });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(focus).not.toHaveBeenCalled();
    });

    it('closes a direct-URL picker without inventing a focus-return target', async () => {
        render(app('basket-A', projectCartSlot(ownerSlot), '/cart?keep=one&cartSlot=change'));
        await screen.findByRole('dialog');
        const unrelated = screen.getByRole('button', { name: 'History back' });
        unrelated.focus();
        act(() => mocks.panel?.onClose());
        await act(async () => {
            await new Promise((resolve) => window.setTimeout(resolve, 0));
        });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByTestId('search')).toHaveTextContent('?keep=one');
        expect(unrelated).toHaveFocus();
    });

    it('publishes the owner replacement with mode, timezone and expiry intact, without issuing a request', async () => {
        const fetch = vi.spyOn(globalThis, 'fetch');
        const user = userEvent.setup();
        render(app());
        await user.click(screen.getByRole('button', { name: /Change/ }));
        await screen.findByRole('dialog');
        const next = {
            ...ownerSlot,
            slotId: 'replacement-held-appointment',
            mode: 'collect',
            timezone: 'Europe/Paris',
            holdExpiresAt: '2030-06-05T09:15:00Z',
        };
        mocks.nextBooking = next;
        await user.click(screen.getByRole('button', { name: 'Complete owner reservation' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(JSON.parse(screen.getByTestId('slot-data').textContent ?? '')).toEqual(projectCartSlot(next));
        expect(screen.getByRole('button', { name: /Collection.*12:00.*14:00.*Change/ })).toBeInTheDocument();
        expect(fetch).not.toHaveBeenCalled();
    });

    it('refreshes complete owner fields on booked/cleared events and removes subscriptions on unmount', () => {
        const { unmount } = render(app());
        const next = { ...ownerSlot, timezone: 'Asia/Tokyo', mode: 'collect', holdExpiresAt: '2030-06-05T09:15:00Z' };
        act(() => {
            mocks.read.mockReturnValue(next);
            window.dispatchEvent(new Event('sfcc:delivery-slot-booked'));
        });
        expect(JSON.parse(screen.getByTestId('slot-data').textContent ?? '')).toEqual(projectCartSlot(next));
        act(() => {
            mocks.read.mockReturnValue(null);
            window.dispatchEvent(new Event('sfcc:delivery-slot-cleared'));
        });
        expect(screen.getByText('No booked slot')).toBeInTheDocument();
        unmount();
        mocks.read.mockClear();
        window.dispatchEvent(new Event('sfcc:delivery-slot-booked'));
        expect(mocks.read).not.toHaveBeenCalled();
    });

    it('keeps the cart mounted when the slot context changes', () => {
        const page = (shippingMethodId: string) => (
            <MemoryRouter>
                <CartSlotBridge basketId="basket-A" postalCode="W1K" shippingMethodId={shippingMethodId}>
                    {() => <input aria-label="Quantity" defaultValue="2" />}
                </CartSlotBridge>
            </MemoryRouter>
        );
        const { rerender } = render(page('method-A'));
        const input = screen.getByRole('textbox', { name: 'Quantity' });
        fireEvent.change(input, { target: { value: '3' } });
        input.focus();
        rerender(page('method-B'));
        expect(screen.getByRole('textbox', { name: 'Quantity' })).toBe(input);
        expect(input).toHaveValue('3');
        expect(input).toHaveFocus();
    });

    it('ignores callbacks from a picker unmounted by a basket-context change', async () => {
        const user = userEvent.setup();
        const { rerender } = render(app());
        await user.click(screen.getByRole('button', { name: /Change/ }));
        await screen.findByRole('dialog');
        const previous = mocks.panel;
        rerender(app('basket-B'));
        await waitFor(() => expect(mocks.panel?.basketId).toBe('basket-B'));
        const dispatch = vi.spyOn(window, 'dispatchEvent');
        act(() => {
            previous?.onClose();
        });
        expect(dispatch).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByTestId('search')).toHaveTextContent('cartSlot=change');
    });

    it('does not reactivate stale picker callbacks when a previous basket context returns', async () => {
        const user = userEvent.setup();
        const { rerender } = render(app('basket-A'));
        await user.click(screen.getByRole('button', { name: /Change/ }));
        await screen.findByRole('dialog');
        const firstPicker = mocks.panel;
        rerender(app('basket-B'));
        await waitFor(() => expect(mocks.panel?.basketId).toBe('basket-B'));
        rerender(app('basket-A'));
        await waitFor(() => expect(mocks.panel?.basketId).toBe('basket-A'));
        const dispatch = vi.spyOn(window, 'dispatchEvent');
        act(() => {
            firstPicker?.onClose();
        });
        expect(dispatch).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByTestId('search')).toHaveTextContent('cartSlot=change');
    });

    it('ignores a previous picker callback after closing and reopening the same context', async () => {
        const user = userEvent.setup();
        render(app());
        await user.click(screen.getByRole('button', { name: /Change/ }));
        await screen.findByRole('dialog');
        const firstPicker = mocks.panel;
        await user.click(screen.getByRole('button', { name: 'Cancel rebooking' }));
        await user.click(screen.getByRole('button', { name: /Change/ }));
        await screen.findByRole('dialog');
        const dispatch = vi.spyOn(window, 'dispatchEvent');
        act(() => {
            firstPicker?.onClose();
        });
        expect(dispatch).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByTestId('search')).toHaveTextContent('cartSlot=change');
    });

    it('opens safely if the cookie becomes malformed after a booking was rendered', async () => {
        const user = userEvent.setup();
        render(app());
        mocks.read.mockImplementation(() => {
            throw new URIError('Malformed cookie');
        });
        await user.click(screen.getByRole('button', { name: /Change/ }));
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    it('requires rebooking when the selected store differs or is unresolved', () => {
        for (const storeId of ['store-B', null]) {
            mocks.authoritativeStoreId = storeId;
            const view = render(app());
            expect(screen.queryByRole('button', { name: /Delivery.*Change/ })).not.toBeInTheDocument();
            expect(screen.getByText('No booked slot')).toBeInTheDocument();
            view.unmount();
        }
    });

    it('does not expose malformed owner cookie data as a booking', () => {
        mocks.read.mockImplementation(() => {
            throw new URIError('Malformed cookie');
        });
        render(app());
        expect(screen.getByText('No booked slot')).toBeInTheDocument();
    });

    it.each([
        { authoritativeStoreId: 'store-A', showsSlot: true },
        { authoritativeStoreId: 'store-B', showsSlot: false },
        { authoritativeStoreId: null, showsSlot: false },
    ])('hydrates request-held data only after store verification: %j', async ({ authoritativeStoreId, showsSlot }) => {
        mocks.authoritativeStoreId = authoritativeStoreId;
        const ui = app();
        const html = renderToString(ui);
        expect(html).toContain('verifying-slot');
        expect(html).not.toContain('held-appointment');
        const container = document.createElement('div');
        container.innerHTML = html;
        document.body.appendChild(container);
        const onRecoverableError = vi.fn();
        let root: Root | undefined;
        try {
            await act(async () => {
                root = hydrateRoot(container, ui, { onRecoverableError });
                await Promise.resolve();
            });
            expect(onRecoverableError).not.toHaveBeenCalled();
            expect(container.querySelector('[data-testid="verifying-slot"]')).not.toBeInTheDocument();
            expect(Boolean(container.querySelector('[data-slot="cart-slot-card"]'))).toBe(showsSlot);
        } finally {
            act(() => root?.unmount());
            container.remove();
        }
    });

    it('hydrates an expired hold after leaving the server slot unverified', async () => {
        const expired = { ...ownerSlot, holdExpiresAt: '2000-01-01T00:00:00Z', timezone: undefined };
        mocks.read.mockReturnValue(expired);
        const ui = app('basket-A', projectCartSlot(expired));
        const html = renderToString(ui);
        expect(html).not.toContain('held-appointment');
        expect(mocks.read).not.toHaveBeenCalled();
        const container = document.createElement('div');
        container.innerHTML = html;
        document.body.appendChild(container);
        const onRecoverableError = vi.fn();
        let root: Root | undefined;
        try {
            await act(async () => {
                root = hydrateRoot(container, ui, { onRecoverableError });
                await Promise.resolve();
            });
            expect(onRecoverableError).not.toHaveBeenCalled();
            expect(container.querySelector('[data-slot="cart-slot-card"]')).toHaveAttribute('data-state', 'expired');
            expect(container).toHaveTextContent('Rebook');
        } finally {
            act(() => root?.unmount());
            container.remove();
        }
    });
});
