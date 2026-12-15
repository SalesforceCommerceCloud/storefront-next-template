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
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useFetcher, useLoaderData } from 'react-router';
import { CartSwapBoundary } from '@/providers/cart-swap';
import { isCartSwapRefreshPending, useCartSwapPending } from './use-cart-swap-pending';
const basket = { basketId: 'cart', lastModified: '2026-12-08T12:00:00.000Z' };
const updated = { ...basket, lastModified: '2026-12-08T12:00:01.000Z' };
afterEach(cleanup);
const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
};
it.each([true, false])('locks through the request and refresh, then releases on success=%s', async (success) => {
    const actionReply = deferred<unknown>();
    const reload = deferred<typeof basket>();
    let loads = 0;
    function Page() {
        const current = useLoaderData<typeof basket>();
        return (
            <CartSwapBoundary basket={current}>
                <Content />
            </CartSwapBoundary>
        );
    }
    function Content() {
        const fetcher = useFetcher({ key: 'cart-substitute:cart:line' });
        const locked = useCartSwapPending();
        return (
            <>
                <output data-testid="lock">{locked ? 'locked' : 'ready'}</output>
                <fetcher.Form method="post" action="/action/cart-item-substitute">
                    <button>Swap</button>
                </fetcher.Form>
            </>
        );
    }
    const action = vi.fn(() => actionReply.promise);
    const router = createMemoryRouter(
        [
            { path: '/cart', Component: Page, loader: () => (++loads === 1 ? basket : reload.promise) },
            { path: '/action/cart-item-substitute', action },
        ],
        { initialEntries: ['/cart'] }
    );
    render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Swap' }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(screen.getByTestId('lock')).toHaveTextContent('locked');
    await act(async () => {
        actionReply.resolve(success ? { success, basket: updated } : { success, code: 'unknown' });
        await actionReply.promise;
    });
    await waitFor(() => expect(loads).toBe(2));
    expect(screen.getByTestId('lock')).toHaveTextContent('locked');
    await act(async () => {
        reload.resolve(success ? updated : basket);
        await reload.promise;
    });
    await waitFor(() => expect(screen.getByTestId('lock')).toHaveTextContent('ready'));
    router.dispose();
});
it('keeps successful mutation data locked until the rendered basket catches up, without blocking newer/other baskets', () => {
    const result = { success: true, basket: updated };
    expect(isCartSwapRefreshPending(result, basket)).toBe(true);
    expect(isCartSwapRefreshPending(result, updated)).toBe(false);
    expect(isCartSwapRefreshPending(result, { ...updated, lastModified: '2026-12-08T12:00:02.000Z' })).toBe(false);
    expect(isCartSwapRefreshPending(result, { ...basket, basketId: 'another' })).toBe(false);
    expect(isCartSwapRefreshPending({ success: false, basket: updated }, basket)).toBe(false);
});

it('compares instants across equivalent ISO offsets and precision', () => {
    const result = { success: true, basket: { ...basket, lastModified: '2026-12-08T13:00:00+01:00' } };
    expect(isCartSwapRefreshPending(result, basket)).toBe(false);
    expect(
        isCartSwapRefreshPending(
            { success: true, basket: updated },
            { ...basket, lastModified: '2026-12-08T13:00:00+01:00' }
        )
    ).toBe(true);
    expect(isCartSwapRefreshPending({ success: true, basket: { ...basket, lastModified: 'unknown' } }, basket)).toBe(
        true
    );
});

it('does not rerender cart consumers for unrelated fetcher activity', async () => {
    const reply = deferred<{ ok: boolean }>();
    let renders = 0;
    function HeavyCart() {
        renders++;
        return <output>{useCartSwapPending() ? 'locked' : 'ready'}</output>;
    }
    function OtherRead() {
        const fetcher = useFetcher();
        return <button onClick={() => void fetcher.load('/other')}>Read another resource</button>;
    }
    function Page() {
        return (
            <CartSwapBoundary basket={basket}>
                <HeavyCart />
                <OtherRead />
            </CartSwapBoundary>
        );
    }
    const loader = vi.fn(() => reply.promise);
    const router = createMemoryRouter([
        { path: '/', Component: Page },
        { path: '/other', loader },
    ]);
    render(<RouterProvider router={router} />);
    const initial = renders;
    fireEvent.click(screen.getByRole('button', { name: 'Read another resource' }));
    await waitFor(() => expect(loader).toHaveBeenCalledOnce());
    expect(renders).toBe(initial);
    await act(async () => {
        reply.resolve({ ok: true });
        await reply.promise;
    });
    expect(renders).toBe(initial);
    router.dispose();
});
