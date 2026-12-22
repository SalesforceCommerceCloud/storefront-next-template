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
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { SiteProvider } from '@salesforce/storefront-next-runtime/site-context';
import { mockConfig, mockLocale, mockSiteObject } from '@/test-utils/config';
import BasketPaymentRemoval from './basket-payment-removal';
vi.mock('@/providers/auth', () => ({ useAuth: () => ({ authContextVersion: 'test-owner' }) }));
afterEach(() => vi.clearAllMocks());
function show(protectedPayment = false) {
    const calls: string[] = [];
    const onRemoved = vi.fn();
    let finish: (() => void) | undefined;
    const router = createMemoryRouter(
        [
            {
                path: '*',
                element: (
                    <ConfigProvider config={mockConfig}>
                        <SiteProvider site={mockSiteObject} locale={mockLocale} language="en-GB" currency="GBP">
                            <BasketPaymentRemoval onRemoved={onRemoved} />
                        </SiteProvider>
                    </ConfigProvider>
                ),
                action: async ({ request }) => {
                    const intent = (await request.formData()).get('intent') as string;
                    calls.push(intent);
                    if (intent === 'remove')
                        await new Promise<void>((resolve) => {
                            finish = resolve;
                        });
                    return protectedPayment
                        ? { success: false, code: 'PAYMENT_SELECTION_PROTECTED' }
                        : { success: true, version: 'a'.repeat(64), removed: intent === 'remove' };
                },
            },
        ],
        { initialEntries: ['/'] }
    );
    render(<RouterProvider router={router} />);
    return { calls, onRemoved, finish: () => finish?.() };
}
it('reviews without removal, keeps keyboard focus during removal, and requires a separate store retry', async () => {
    const state = show();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Review payment selection' }));
    const remove = await screen.findByRole('button', { name: 'Remove payment selection' });
    await waitFor(() => expect(remove).toHaveAttribute('aria-disabled', 'false'));
    expect(state.calls).toEqual(['review']);
    expect(state.onRemoved).not.toHaveBeenCalled();
    remove.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(remove).toHaveAttribute('aria-disabled', 'true'));
    expect(remove).toHaveFocus();
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/saved cards/i);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    state.finish();
    await screen.findByText(/Payment selection removed/);
    expect(remove).toHaveFocus();
    expect(state.onRemoved).toHaveBeenCalledTimes(1);
    expect(state.calls).toEqual(['review', 'remove']);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Review payment selection' })).toHaveFocus();
});
it('cancel and protected provider selections never submit removal', async () => {
    const state = show(true);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Review payment selection' }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: 'Remove payment selection' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep payment' }));
    expect(state.calls).toEqual(['review']);
    expect(state.onRemoved).not.toHaveBeenCalled();
});
