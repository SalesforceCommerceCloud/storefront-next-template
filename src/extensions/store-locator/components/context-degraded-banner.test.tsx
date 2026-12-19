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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import ContextDegradedBanner, { DegradedNotice } from '@/extensions/store-locator/components/context-degraded-banner';
import type { PublicContextReadiness } from '@/lib/auth/context-readiness.server';

function renderBanner(contextReadiness: PublicContextReadiness) {
    const router = createMemoryRouter([
        { id: 'root', path: '/', loader: () => ({ contextReadiness }), Component: ContextDegradedBanner },
    ]);
    return render(
        <AllProvidersWrapper>
            <RouterProvider router={router} />
        </AllProvidersWrapper>
    );
}

describe('ContextDegradedBanner', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('renders nothing while the store context is ready', async () => {
        renderBanner({ status: 'ready' });
        await act(async () => {});
        expect(screen.queryByRole('region')).not.toBeInTheDocument();
    });

    it('renders a transient failure as a labelled region and retries with a full document reload', async () => {
        const reload = vi.fn();
        vi.stubGlobal('location', { ...window.location, reload });
        renderBanner({ status: 'degraded', kind: 'transient' });
        const status = await screen.findByRole('region', { name: 'Store-specific information is unavailable.' });
        expect(status).toHaveTextContent('Store-specific information is unavailable.');
        expect(status).toHaveTextContent('Prices, availability and checkout are unavailable');
        // Announced through a live region that was mounted before its text, so client-side navigations are read out.
        // The region exists empty first and is filled after mount, so wait for the text rather than the element.
        await waitFor(() =>
            expect(screen.getByRole('status')).toHaveTextContent('Prices, availability and checkout are unavailable')
        );
        await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('offers no retry for a configuration conflict', async () => {
        renderBanner({ status: 'degraded', kind: 'conflict' });
        expect(
            await screen.findByRole('region', { name: 'Store-specific information is unavailable.' })
        ).toHaveTextContent('Retrying will not change your store or basket');
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('says retrying does not confirm a pending store change', async () => {
        renderBanner({ status: 'degraded', kind: 'pending-confirmation' });
        expect(
            await screen.findByRole('region', { name: 'Store-specific information is unavailable.' })
        ).toHaveTextContent('Retrying will not confirm the change');
    });

    it('re-enables retry when a revalidation drops Retry-After', async () => {
        const { rerender } = render(
            <AllProvidersWrapper>
                <DegradedNotice readiness={{ status: 'degraded', kind: 'transient', retryAfter: 30 }} />
            </AllProvidersWrapper>
        );
        expect(screen.getByRole('button', { name: 'Try again in 30 seconds' })).toHaveAttribute(
            'aria-disabled',
            'true'
        );

        rerender(
            <AllProvidersWrapper>
                <DegradedNotice readiness={{ status: 'degraded', kind: 'transient' }} />
            </AllProvidersWrapper>
        );

        expect(await screen.findByRole('button', { name: 'Try again' })).not.toHaveAttribute('aria-disabled');
    });

    it('keeps retry disabled until Retry-After elapses', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        renderBanner({ status: 'degraded', kind: 'transient', retryAfter: 30 });
        const button = await screen.findByRole('button', { name: 'Try again in 30 seconds' });
        expect(button).toHaveAttribute('aria-disabled', 'true');
        const reload = vi.fn();
        vi.stubGlobal('location', { ...window.location, reload });
        await userEvent.click(button);
        expect(reload).not.toHaveBeenCalled();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(30_000);
        });
        expect(screen.getByRole('button', { name: 'Try again' })).not.toHaveAttribute('aria-disabled');
    });
});
