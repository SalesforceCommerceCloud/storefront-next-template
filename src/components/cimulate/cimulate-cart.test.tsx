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

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BASKET_COOKIE_NAME, BASKET_COOKIE_RESPONSE_HEADER, parseBasketCookie } from '@/lib/basket/cookie';
import {
    CART_ACTION_EVENT,
    CART_CHANGED_EVENT,
    CART_CHECK_REQUIRED,
    CART_SESSION_CHANGED,
    CART_UNAVAILABLE,
    CART_UPDATE_EVENT,
    mapBasketToWidgetCart,
    type CartAction,
    type WidgetCartResult,
} from '@/lib/cimulate/cart';
import { CimulateCart } from './cimulate-cart';

const mocks = vi.hoisted(() => ({ updateBasket: vi.fn(), revalidate: vi.fn(), snapshot: vi.fn(), site: vi.fn() }));
const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ warn }) }));
vi.mock('@/providers/basket', () => ({
    useBasketSnapshot: mocks.snapshot,
    useBasketUpdater: () => mocks.updateBasket,
}));
vi.mock('react-router', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router')>()),
    useMatches: () => [{ id: 'routes/_app.cart' }],
    useRevalidator: () => ({ revalidate: mocks.revalidate }),
}));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({ useConfig: () => ({}) }));
vi.mock('@salesforce/storefront-next-runtime/site-context', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/site-context')>()),
    useSite: mocks.site,
}));

const fetchMock = vi.fn();
const catalogFetch = vi.fn();
const widgetUpdate = vi.fn();
const guest = { siteId: 'RefArch', userType: 'guest' as const, usid: 'guest-1' };
const add = { action: 'add', productId: 'blue-small', quantity: 2 } as const;
const get = { action: 'get' } as const;
const basket = (quantity: number) => ({
    basketId: 'basket',
    lastModified: `revision-${quantity}`,
    productItems: [{ itemId: 'line', productId: 'blue-small', quantity }],
});
const snapshotCookie = (quantity: number) => {
    const snapshot = { ...basket(quantity), totalItemCount: quantity, uniqueProductCount: 1 };
    return `${BASKET_COOKIE_NAME}=${encodeURIComponent(btoa(JSON.stringify(snapshot)))}; Path=/`;
};
const cartResponse = (quantity: number, session = 'guest-session', recoveryKey = 'guest') =>
    Response.json(
        {
            ok: true,
            state: {
                session,
                recoveryKey,
                basket: basket(quantity),
                cart: mapBasketToWidgetCart(basket(quantity), '/en-US/checkout'),
            },
        },
        { headers: { [BASKET_COOKIE_RESPONSE_HEADER]: snapshotCookie(quantity) } }
    );

function dispatch(operation: CartAction) {
    return new Promise<WidgetCartResult>((respond) => {
        window.dispatchEvent(new CustomEvent(CART_ACTION_EVENT, { detail: { ...operation, respond } }));
    });
}

function sentAction(index: number) {
    return JSON.parse(fetchMock.mock.calls[index][1].body as string) as CartAction;
}

function deferredResponse() {
    let resolve!: (value: Response) => void;
    const promise = new Promise<Response>((finish) => {
        resolve = finish;
    });
    return { promise, resolve };
}

describe('Cimulate cart bridge', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        mocks.snapshot.mockReturnValue(null);
        mocks.site.mockReturnValue({ site: { id: 'RefArch' }, locale: { id: 'en-US' }, currency: 'USD' });
        fetchMock.mockReset().mockImplementation(() => Promise.resolve(cartResponse(1)));
        catalogFetch
            .mockReset()
            .mockImplementation(() => Promise.resolve(Response.json({ success: true, data: { data: [] } })));
        vi.stubGlobal('fetch', (input: string, init: RequestInit) =>
            input.includes('/resource/api/client/') ? catalogFetch(input, init) : fetchMock(input, init)
        );
        window.CimulateMessaging = {
            injectMessagingWidget: vi.fn(),
            eventHandlers: { cart: { update: widgetUpdate } },
        };
    });

    afterEach(() => {
        cleanup();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        window.sessionStorage.clear();
        document.cookie = `${BASKET_COOKIE_NAME}=; Max-Age=0; Path=/`;
        delete window.CimulateMessaging;
    });

    it('synchronizes direct edits and reloads after storefront, confirmed agent and iframe changes', async () => {
        const view = render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        fetchMock.mockResolvedValueOnce(cartResponse(2));
        await act(async () => {
            expect(await dispatch(add)).toMatchObject({ ok: true, cart: { items: [{ quantity: 2 }] } });
        });
        expect(widgetUpdate).toHaveBeenCalledTimes(1); // Only the initial background read pushed.
        expect(sentAction(1)).toMatchObject({ ...add, session: 'guest-session' });
        expect(fetchMock.mock.calls[1][0]).toBe('/resource/cimulate-cart?site=RefArch&lng=en-US');
        expect(mocks.updateBasket).toHaveBeenLastCalledWith(basket(2));
        expect(parseBasketCookie(document.cookie)?.totalItemCount).toBe(2);
        expect(mocks.revalidate).toHaveBeenCalled();

        fetchMock.mockResolvedValueOnce(cartResponse(3));
        mocks.snapshot.mockReturnValue({ ...basket(3), totalItemCount: 3 });
        view.rerender(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        expect(widgetUpdate).toHaveBeenLastCalledWith(
            expect.objectContaining({ items: [expect.objectContaining({ quantity: 3 })] })
        );

        for (const [index, event] of [CART_UPDATE_EVENT, CART_CHANGED_EVENT].entries()) {
            const quantity = index + 4;
            fetchMock.mockResolvedValueOnce(cartResponse(quantity));
            await act(() => {
                window.dispatchEvent(new CustomEvent(event, { detail: { basket: basket(99) } }));
                return Promise.resolve();
            });
            expect(widgetUpdate).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    items: [expect.objectContaining({ quantity })],
                })
            );
        }
    });

    it('waits for a timed-out write to settle, then requires an explicit View Cart before another edit', async () => {
        const view = render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        const delayed = deferredResponse();
        fetchMock.mockReturnValueOnce(delayed.promise);
        const pending = dispatch(add);
        await act(async () => vi.advanceTimersByTimeAsync(8000));
        expect(await pending).toEqual({ ok: false, error: CART_CHECK_REQUIRED });

        view.unmount();
        render(<CimulateCart identity={guest} />);
        await act(async () => {
            expect(await dispatch(get)).toEqual({ ok: false, error: CART_CHECK_REQUIRED });
        });
        await act(() => {
            delayed.resolve(cartResponse(2));
            return delayed.promise;
        });
        await act(async () => {
            window.dispatchEvent(new Event(CART_CHANGED_EVENT));
            expect(await dispatch(add)).toEqual({
                ok: false,
                error: CART_CHECK_REQUIRED,
                cart: mapBasketToWidgetCart(basket(1), '/en-US/checkout'),
            });
        });
        expect(fetchMock.mock.calls.filter((_, i) => sentAction(i).action === 'add')).toHaveLength(1);
        await act(async () => {
            expect(await dispatch(get)).toMatchObject({ ok: true });
            expect(await dispatch(add)).toMatchObject({ ok: true });
        });
    });

    it.each([
        ['fr-FR', 'USD'],
        ['en-US', 'EUR'],
    ])('keeps the uncertain-write guard after switching to %s/%s', async (locale, currency) => {
        const view = render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        fetchMock.mockRejectedValueOnce(new Error('Connection lost'));
        expect(await dispatch(add)).toEqual({ ok: false, error: CART_CHECK_REQUIRED });

        mocks.site.mockReturnValue({ site: { id: 'RefArch' }, locale: { id: locale }, currency });
        fetchMock.mockImplementation(() => Promise.resolve(cartResponse(2, 'changed-scope', 'guest')));
        view.rerender(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        expect(await dispatch(add)).toEqual({ ok: false, error: CART_CHECK_REQUIRED });
        expect(fetchMock.mock.calls.filter((_, index) => sentAction(index).action === 'add')).toHaveLength(1);
        expect(await dispatch(get)).toMatchObject({ ok: true });
        expect(await dispatch(add)).toMatchObject({ ok: true });
    });

    it('restores a previous document’s pending write until the shopper explicitly reads the basket', async () => {
        const key = 'sfnext:shopper-agent:cart-read:previous-document-shopper';
        window.sessionStorage.setItem(key, '1');
        fetchMock.mockImplementation(() => Promise.resolve(cartResponse(2, 'new-locale', 'previous-document-shopper')));
        render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        expect(await dispatch(add)).toEqual({ ok: false, error: CART_CHECK_REQUIRED });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(await dispatch(get)).toMatchObject({ ok: true });
        expect(window.sessionStorage.getItem(key)).toBeNull();

        const delayed = deferredResponse();
        fetchMock.mockReturnValueOnce(delayed.promise);
        const pending = dispatch(add);
        await act(() => Promise.resolve());
        expect(window.sessionStorage.getItem(key)).toBe('1');
        delayed.resolve(cartResponse(3, 'new-locale', 'previous-document-shopper'));
        expect(await pending).toMatchObject({ ok: true });
        expect(window.sessionStorage.getItem(key)).toBeNull();
    });

    it('requires View Cart on a fresh document if tab storage is blocked', async () => {
        const storage = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
            throw new DOMException('Storage unavailable', 'SecurityError');
        });
        try {
            fetchMock.mockImplementation(() => Promise.resolve(cartResponse(1, 'private-session', 'private-shopper')));
            render(<CimulateCart identity={guest} />);
            await act(() => Promise.resolve());
            expect(await dispatch(add)).toEqual({ ok: false, error: CART_CHECK_REQUIRED });
            expect(await dispatch(get)).toMatchObject({ ok: true });
            expect(await dispatch(add)).toMatchObject({ ok: true });
        } finally {
            storage.mockRestore();
        }
    });

    it('returns the repriced basket with a coupon rejection and keeps the error visible', async () => {
        const original = { ...basket(1), currency: 'EUR', orderTotal: 23 };
        fetchMock.mockResolvedValueOnce(
            Response.json({
                ok: true,
                state: {
                    session: 'guest-session',
                    recoveryKey: 'guest',
                    basket: original,
                    cart: mapBasketToWidgetCart(original, '/checkout'),
                },
            })
        );
        render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        widgetUpdate.mockClear();
        const repriced = { ...basket(1), currency: 'USD', orderTotal: 25 };
        const state = {
            session: 'guest-session',
            recoveryKey: 'guest',
            basket: repriced,
            cart: mapBasketToWidgetCart(repriced, '/checkout'),
        };
        fetchMock.mockImplementation(() => Promise.resolve(Response.json({ ok: true, state })));
        fetchMock.mockResolvedValueOnce(Response.json({ ok: false, error: 'Coupon rejected', state }, { status: 400 }));
        expect(await dispatch({ action: 'coupon', code: 'SAVE' })).toEqual({
            ok: false,
            error: 'Coupon rejected',
            cart: state.cart,
        });
        expect(mocks.updateBasket).toHaveBeenLastCalledWith(repriced);
        expect(widgetUpdate).not.toHaveBeenCalled();
        window.dispatchEvent(new Event(CART_CHANGED_EVENT));
        await act(() => Promise.resolve());
        expect(widgetUpdate).not.toHaveBeenCalled();
    });

    it('refreshes the storefront after an agent edit without registering direct actions or pushing into chat', async () => {
        const respond = vi.fn();
        const view = render(<CimulateCart identity={guest} direct={false} />);
        window.dispatchEvent(new CustomEvent(CART_ACTION_EVENT, { detail: { ...add, respond } }));
        window.dispatchEvent(new Event(CART_CHANGED_EVENT));
        await act(() => Promise.resolve());
        expect(fetchMock).not.toHaveBeenCalled();
        expect(respond).not.toHaveBeenCalled();
        window.dispatchEvent(new Event(CART_UPDATE_EVENT));
        await act(() => Promise.resolve());
        expect(sentAction(0)).toMatchObject({ action: 'get' });
        expect(mocks.updateBasket).toHaveBeenCalledWith(basket(1));
        expect(parseBasketCookie(document.cookie)?.totalItemCount).toBe(1);
        expect(mocks.revalidate).toHaveBeenCalled();
        view.unmount();
        expect(widgetUpdate).not.toHaveBeenCalled();
        expect(catalogFetch).not.toHaveBeenCalled();
    });

    it('returns the newest revision on an overlapping edit without replaying the write or pushing a queued refresh', async () => {
        render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        widgetUpdate.mockClear();
        const write = deferredResponse();
        const read = deferredResponse();
        fetchMock
            .mockReturnValueOnce(write.promise)
            .mockReturnValueOnce(read.promise)
            .mockResolvedValueOnce(cartResponse(4));
        const edit = dispatch(add);
        await act(() => Promise.resolve());
        window.dispatchEvent(new Event(CART_UPDATE_EVENT));
        write.resolve(cartResponse(2));
        await act(() => Promise.resolve());
        window.dispatchEvent(new Event(CART_CHANGED_EVENT));
        read.resolve(cartResponse(3));
        expect(await edit).toMatchObject({ ok: true, cart: { items: [{ quantity: 4 }] } });
        await act(() => Promise.resolve());
        expect(fetchMock.mock.calls.map((_, i) => sentAction(i).action)).toEqual(['get', 'add', 'get', 'get']);
        expect(widgetUpdate).not.toHaveBeenCalled();
        expect(mocks.updateBasket).toHaveBeenLastCalledWith(basket(4));
    });

    it('returns an overlapping background snapshot with an action rejection without dismissing it', async () => {
        const read = deferredResponse();
        fetchMock
            .mockReturnValueOnce(read.promise)
            .mockResolvedValueOnce(Response.json({ ok: false, error: 'Rejected' }, { status: 400 }));
        render(<CimulateCart identity={guest} />);
        const edit = dispatch(add);
        read.resolve(cartResponse(2));
        expect(await edit).toMatchObject({ ok: false, error: 'Rejected', cart: { items: [{ quantity: 2 }] } });
        expect(widgetUpdate).not.toHaveBeenCalled();
    });

    it('logs a failed product lookup and retries it on the next cart read', async () => {
        const error = new TypeError('Network request failed');
        catalogFetch.mockRejectedValueOnce(error);
        render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        expect(warn).toHaveBeenCalledExactlyOnceWith('Shopper Agent cart product lookup failed', { error });
        expect(await dispatch(get)).toMatchObject({ ok: true, cart: { items: [{ quantity: 1 }] } });
        expect(catalogFetch).toHaveBeenCalledTimes(2);
    });

    it('keeps a cancelled product lookup quiet when the cart unmounts', async () => {
        catalogFetch.mockImplementationOnce(
            (_url: string, { signal }: { signal: AbortSignal }) =>
                new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
        );
        const view = render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        expect(catalogFetch).toHaveBeenCalledOnce();
        view.unmount();
        await act(() => Promise.resolve());
        expect(catalogFetch.mock.calls[0][1].signal.aborted).toBe(true);
        expect(warn).not.toHaveBeenCalled();
    });

    it('returns the cart while catalog is pending and applies decoration to the latest quantity only when idle', async () => {
        const catalog = deferredResponse();
        catalogFetch.mockReturnValueOnce(catalog.promise);
        render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        expect(await dispatch(get)).toMatchObject({ ok: true, cart: { items: [{ quantity: 1, imageUrl: '' }] } });
        widgetUpdate.mockClear();
        const write = deferredResponse();
        fetchMock.mockReturnValueOnce(write.promise);
        const edit = dispatch(add);
        catalog.resolve(Response.json({ success: true, data: { data: [{ id: 'blue-small', minOrderQuantity: 2 }] } }));
        await act(async () => vi.advanceTimersByTimeAsync(5));
        expect(widgetUpdate).not.toHaveBeenCalled();
        write.resolve(cartResponse(3));
        expect(await edit).toMatchObject({ ok: true, cart: { items: [{ quantity: 3, minQuantity: 2 }] } });
        await act(async () => vi.advanceTimersByTimeAsync(1));
        expect(widgetUpdate).not.toHaveBeenCalled();
        expect(catalogFetch).toHaveBeenCalledTimes(1);
    });

    it('keeps a coupon rejection visible if catalog details arrive after the response', async () => {
        const catalog = deferredResponse();
        catalogFetch.mockReturnValueOnce(catalog.promise);
        render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        widgetUpdate.mockClear();
        fetchMock.mockResolvedValueOnce(Response.json({ ok: false, error: 'Invalid coupon' }, { status: 400 }));
        expect(await dispatch({ action: 'coupon', code: 'INVALID' })).toEqual({ ok: false, error: 'Invalid coupon' });
        catalog.resolve(Response.json({ success: true, data: { data: [{ id: 'blue-small', minOrderQuantity: 2 }] } }));
        await act(async () => vi.advanceTimersByTimeAsync(1));
        expect(widgetUpdate).not.toHaveBeenCalled();
        expect(await dispatch(get)).toMatchObject({ ok: true, cart: { items: [{ minQuantity: 2 }] } });
    });

    it('rejects a previously applied coupon if a concurrent basket change removes it', async () => {
        const write = deferredResponse();
        render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        widgetUpdate.mockClear();
        fetchMock.mockReturnValueOnce(write.promise).mockResolvedValueOnce(cartResponse(2));
        const applying = dispatch({ action: 'coupon', code: 'SAVE' });
        await act(() => Promise.resolve());
        window.dispatchEvent(new Event(CART_CHANGED_EVENT));
        const discounted = { ...basket(1), couponItems: [{ code: 'SAVE', statusCode: 'applied' as const }] };
        write.resolve(
            Response.json({
                ok: true,
                state: {
                    session: 'guest-session',
                    recoveryKey: 'guest',
                    basket: discounted,
                    cart: mapBasketToWidgetCart(discounted, '/checkout'),
                },
            })
        );
        expect(await applying).toMatchObject({ ok: false, cart: { couponsApplied: [], items: [{ quantity: 2 }] } });
        await act(() => Promise.resolve());
        expect(fetchMock.mock.calls.map((_, i) => sentAction(i).action)).toEqual(['get', 'coupon', 'get']);
        expect(widgetUpdate).not.toHaveBeenCalled();
    });

    it('expires queued actions at the widget deadline without sending them or blocking the next edit', async () => {
        render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        const delayed = deferredResponse();
        fetchMock.mockReturnValueOnce(delayed.promise);
        const first = dispatch(get);
        const queued = dispatch(add);
        await act(async () => vi.advanceTimersByTimeAsync(8000));
        expect(await queued).toEqual({ ok: false, error: CART_UNAVAILABLE });
        expect(await first).toEqual({ ok: false, error: CART_UNAVAILABLE });
        expect(fetchMock).toHaveBeenCalledTimes(2);

        delayed.resolve(cartResponse(99));
        await act(async () => {
            expect(await dispatch(add)).toMatchObject({ ok: true });
        });
        expect(mocks.updateBasket).not.toHaveBeenCalledWith(basket(99));
    });

    it('deducts queue time from the write budget and suppresses a late response', async () => {
        render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        const read = deferredResponse();
        const write = deferredResponse();
        fetchMock.mockReturnValueOnce(read.promise).mockReturnValueOnce(write.promise);
        const first = dispatch(get);
        const second = dispatch(add);
        await act(async () => vi.advanceTimersByTimeAsync(6000));
        read.resolve(cartResponse(1));
        expect(await first).toMatchObject({ ok: true });
        await act(() => Promise.resolve());
        expect(sentAction(2)).toMatchObject({ action: 'add', remainingMs: 2000 });
        await act(async () => vi.advanceTimersByTimeAsync(2000));
        expect(await second).toEqual({
            ok: false,
            error: CART_CHECK_REQUIRED,
            cart: mapBasketToWidgetCart(basket(1), '/en-US/checkout'),
        });
        expect(await dispatch(get)).toEqual({ ok: false, error: CART_CHECK_REQUIRED });
        await act(() => {
            write.resolve(cartResponse(99));
            return write.promise;
        });
        await act(async () => {
            expect(await dispatch(get)).toMatchObject({ ok: true });
        });
        expect(mocks.updateBasket).not.toHaveBeenCalledWith(basket(99));
    });

    it('keeps the cart editable after a confirmed rejection', async () => {
        render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        fetchMock.mockResolvedValueOnce(Response.json({ ok: false, error: 'Invalid coupon' }, { status: 400 }));
        expect(await dispatch({ action: 'coupon', code: 'INVALID' })).toEqual({ ok: false, error: 'Invalid coupon' });
        expect(await dispatch(add)).toMatchObject({ ok: true });
        expect(widgetUpdate).toHaveBeenCalledTimes(1);
    });

    it('allows another edit when the resource confirms it never started the write', async () => {
        render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        fetchMock.mockResolvedValueOnce(
            Response.json({ ok: false, error: CART_UNAVAILABLE, writeNotStarted: true }, { status: 503 })
        );
        expect(await dispatch(add)).toEqual({ ok: false, error: CART_UNAVAILABLE });
        expect(await dispatch(add)).toMatchObject({ ok: true });
    });

    it('discards a prior shopper response and their queued action', async () => {
        const view = render(<CimulateCart identity={guest} />);
        await act(() => Promise.resolve());
        const delayed = deferredResponse();
        fetchMock.mockReturnValueOnce(delayed.promise);
        const pending = dispatch(add);
        const queued = dispatch(add);
        await act(() => Promise.resolve());
        view.rerender(<CimulateCart identity={{ ...guest, usid: 'guest-2' }} />);
        fetchMock.mockResolvedValueOnce(cartResponse(3, 'new-session', 'other-shopper'));
        await act(() => {
            delayed.resolve(cartResponse(99));
            return delayed.promise;
        });
        expect(await pending).toEqual({ ok: false, error: CART_SESSION_CHANGED });
        expect(await queued).toEqual({ ok: false, error: CART_SESSION_CHANGED });
        expect(mocks.updateBasket).not.toHaveBeenCalledWith(basket(99));
        expect(mocks.updateBasket).toHaveBeenLastCalledWith(basket(3));
        expect(fetchMock.mock.calls.filter((_, i) => sentAction(i).action === 'add')).toHaveLength(1);
    });
});
