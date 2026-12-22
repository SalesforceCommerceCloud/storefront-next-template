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
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { mockConfig } from '@/test-utils/config';
import {
    StoreLocatorStateProvider,
    useStoreLocator,
    useStoreLocatorApi,
    type StoreLocatorStoreApi,
} from '@/extensions/store-locator/providers/store-locator';
import CheckoutStoreSelectionHost from '@/extensions/store-locator/components/checkout/checkout-store-selection-host';
import CheckoutLayout from './_checkout';

vi.mock('@/components/header', () => ({ default: () => null }));
vi.mock('@/components/footer', () => ({ default: () => null }));
vi.mock('@/components/skip-link', () => ({ SkipLink: () => null }));
vi.mock('@/extensions/store-locator/components/store-entry-gate', () => ({
    default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/targets/ui-target', () => ({
    UITarget: ({ targetId }: { targetId: string }) =>
        targetId === 'sfcc.checkout.page.before' ? <CheckoutStoreSelectionHost /> : null,
}));
vi.mock('@/extensions/store-locator/components/header/store-locator-sheet', () => ({
    default: function Chooser({ open }: { open: boolean }) {
        const pending = useStoreLocator((state) => state.selectionPending);
        return open ? <div role="dialog">{pending ? 'Saving your store…' : 'Choose your store'}</div> : null;
    },
}));

/** Model checkout withholding its basket while a whole-basket switch is unverified. */
function CheckoutBody() {
    const pending = useStoreLocator((state) => state.selectionPending);
    return <p>{pending ? 'Loading checkout…' : 'Checkout ready'}</p>;
}

function setup() {
    let api!: StoreLocatorStoreApi;
    function Capture() {
        api = useStoreLocatorApi();
        return <CheckoutLayout />;
    }
    const config = {
        ...mockConfig,
        features: { ...mockConfig.features, storeEntry: { enabled: true, fulfillmentModes: ['pickup' as const] } },
    };
    const router = createMemoryRouter([
        {
            path: '/',
            element: (
                <AllProvidersWrapper config={config}>
                    <StoreLocatorStateProvider>
                        <Capture />
                    </StoreLocatorStateProvider>
                </AllProvidersWrapper>
            ),
            children: [{ index: true, element: <CheckoutBody /> }],
        },
    ]);
    render(<RouterProvider router={router} />);
    act(() => api.getState().open());
    return api;
}

describe('checkout store chooser lifetime', () => {
    it.each([
        'success',
        'failure',
    ] as const)('keeps the same chooser mounted through a pending switch and %s', async (outcome) => {
        const api = setup();
        const dialog = await screen.findByRole('dialog');
        act(() => api.setState({ selectionPending: true }));
        expect(screen.getByText('Loading checkout…')).toBeVisible();
        expect(screen.getByRole('dialog')).toBe(dialog);
        expect(dialog).toHaveTextContent('Saving your store…');
        act(() =>
            api.setState({
                selectionPending: false,
                selectionError: outcome === 'failure' ? 'outcome_unknown' : null,
                isOpen: outcome === 'failure',
            })
        );
        expect(screen.getByText('Checkout ready')).toBeVisible();
        if (outcome === 'success') expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        else expect(screen.getByRole('dialog')).toBe(dialog);
    });
});
