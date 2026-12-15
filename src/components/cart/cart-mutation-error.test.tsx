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
import { expect, it, vi } from 'vitest';
import { Outlet, createMemoryRouter, RouterProvider } from 'react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { useAuthFetcher } from '@/hooks/use-auth-fetcher';
import CartMutationError from './cart-mutation-error';

it.each([
    '/action/cart-item-substitute',
    '/action/cart-item-update',
])('recovers a lost %s response through a cart GET without retrying the write', async (action) => {
    const cartPath = '/global/en-GB/cart';
    const reads = vi.fn(() => null);
    const writes = vi.fn(() => {
        throw new TypeError('Failed to fetch');
    });
    function Cart() {
        const mutation = useAuthFetcher();
        return (
            <button
                onClick={() => {
                    void mutation.submit({}, { method: 'POST', action });
                }}>
                Update cart
            </button>
        );
    }
    const router = createMemoryRouter(
        [
            {
                HydrateFallback: () => null,
                Component: () => (
                    <AllProvidersWrapper>
                        <Outlet />
                    </AllProvidersWrapper>
                ),
                children: [
                    { path: cartPath, Component: Cart, loader: reads, ErrorBoundary: CartMutationError },
                    { path: action, action: writes },
                ],
            },
        ],
        { initialEntries: [cartPath] }
    );
    render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update cart' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not confirm your cart update.');
    expect(screen.getByRole('alert')).not.toHaveTextContent('replacement');
    expect(screen.getByRole('alert')).toHaveTextContent('Your request will not be repeated automatically');
    expect(screen.getByRole('link', { name: 'Refresh cart' })).toHaveAttribute('href', '/global/en-GB/cart');
    expect(writes).toHaveBeenCalledTimes(1);
    // Model the document GET exposed by the native reloadDocument link, not a mutation retry.
    await router.navigate(cartPath);
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
    expect(writes).toHaveBeenCalledTimes(1);
    router.dispose();
});
