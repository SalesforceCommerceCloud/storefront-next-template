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
// @sfdc-extension-file SFDC_EXT_STORE_LOCATOR
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import DeliveryOptions from '@/components/fulfillment/delivery-options';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { mockConfig } from '@/test-utils/config';
import {
    StoreLocatorStateProvider,
    useStoreLocatorApi,
    type StoreLocatorStoreApi,
    type SelectedStoreResolution,
} from '@/extensions/store-locator/providers/store-locator';
import type { SelectedStoreInfo } from '@/extensions/store-locator/stores/store-locator-store';
// @sfdc-extension-block-start SFDC_EXT_BOPIS
import PickupProvider, { usePickup } from '@/extensions/bopis/context/pickup-context';
// @sfdc-extension-block-end SFDC_EXT_BOPIS

const selected: SelectedStoreInfo = {
    id: 'store-a',
    inventoryId: 'inventory-a',
    name: 'St. Petersburg',
    fulfillmentMode: 'pickup',
};
const pickupSelection = { optionId: 'pickup', metadata: { storeId: 'store-a', inventoryId: 'inventory-a' } };

function setup({
    selection = selected,
    allowMixedFulfillment = false,
    entryEnabled = true,
    resolution,
    available = true,
}: {
    selection?: SelectedStoreInfo | null;
    allowMixedFulfillment?: boolean | 'missing';
    entryEnabled?: boolean;
    resolution?: Promise<SelectedStoreResolution>;
    available?: boolean;
} = {}) {
    let api!: StoreLocatorStoreApi;
    const onSelectionChange = vi.fn();
    function Capture() {
        api = useStoreLocatorApi();
        return (
            <DeliveryOptions
                product={{
                    id: 'product-1',
                    inventory: { id: 'site-inventory', ats: available ? 10 : 0, orderable: available },
                    inventories: [{ id: 'inventory-a', stockLevel: available ? 10 : 0, orderable: available }],
                }}
                quantity={1}
                onSelectionChange={onSelectionChange}
            />
        );
    }
    const config = {
        ...mockConfig,
        pages: {
            ...mockConfig.pages,
            cart: {
                ...mockConfig.pages.cart,
                allowMixedFulfillment: allowMixedFulfillment === 'missing' ? undefined : allowMixedFulfillment,
            },
        },
        features: {
            ...mockConfig.features,
            storeEntry: {
                enabled: entryEnabled,
                fulfillmentModes: ['pickup', 'delivery'] as ('pickup' | 'delivery')[],
            },
        },
    };
    render(
        <AllProvidersWrapper config={config}>
            <StoreLocatorStateProvider selectedStoreInfo={selection} selectedStoreResolution={resolution}>
                <Capture />
            </StoreLocatorStateProvider>
        </AllProvidersWrapper>
    );
    return { getApi: () => api, onSelectionChange, user: userEvent.setup() };
}

describe('whole-basket PDP and quick-add fulfillment', () => {
    it.each(['pickup', 'delivery'] as const)('inherits committed %s without per-item choices', (fulfillmentMode) => {
        const { onSelectionChange } = setup({ selection: { ...selected, fulfillmentMode } });
        expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
        expect(screen.getByRole('region', { name: 'Shopping store' })).toHaveTextContent('St. Petersburg');
        expect(screen.getByRole('region')).toHaveTextContent(fulfillmentMode === 'pickup' ? 'Collection' : 'Delivery');
        expect(onSelectionChange).toHaveBeenLastCalledWith(
            fulfillmentMode === 'pickup' ? pickupSelection : { optionId: 'delivery' }
        );
    });

    it('opens store entry without an implicit per-item selection when no committed choice exists', async () => {
        const { getApi, onSelectionChange, user } = setup({ selection: null });
        expect(screen.queryByRole('radio')).not.toBeInTheDocument();
        expect(onSelectionChange).toHaveBeenLastCalledWith(undefined);
        await user.click(screen.getByRole('button', { name: 'Choose store' }));
        expect(getApi().getState().isOpen).toBe(true);
        expect(onSelectionChange).not.toHaveBeenCalledWith({ optionId: 'delivery' });
    });

    it('retains the committed mode when unavailable rather than falling back', () => {
        const { onSelectionChange } = setup({ available: false });
        expect(screen.queryByRole('radio')).not.toBeInTheDocument();
        expect(onSelectionChange).toHaveBeenLastCalledWith(pickupSelection);
    });

    it('opens the shared chooser with focus restoration and ignores candidates and cancellation', async () => {
        const { getApi, onSelectionChange, user } = setup();
        const button = screen.getByRole('button', { name: /Change shopping store/ });
        await user.click(button);
        expect(getApi().getState().isOpen).toBe(true);
        expect(getApi().getState().returnFocusTarget).toBe(button);
        onSelectionChange.mockClear();
        act(() =>
            getApi().setState({
                chooserStoreInfo: {
                    ...selected,
                    id: 'store-b',
                    name: 'Uncommitted store',
                    fulfillmentMode: 'delivery',
                },
                fulfillmentMode: 'delivery',
                selectionPending: true,
            })
        );
        expect(button).toHaveAttribute('aria-disabled', 'true');
        expect(screen.queryByText('Uncommitted store')).not.toBeInTheDocument();
        expect(onSelectionChange).not.toHaveBeenCalled();
        act(() => {
            getApi().setState({ selectionPending: false });
            getApi().getState().close();
        });
        expect(screen.getByRole('region')).toHaveTextContent('Collection');
        expect(onSelectionChange).not.toHaveBeenCalled();
    });

    it('updates metadata after the store and then the delivery mode are committed', () => {
        const { getApi, onSelectionChange } = setup();
        act(() =>
            getApi()
                .getState()
                .setSelectedStoreInfo({ ...selected, id: 'store-b', inventoryId: 'inventory-b' })
        );
        expect(onSelectionChange).toHaveBeenLastCalledWith({
            optionId: 'pickup',
            metadata: { storeId: 'store-b', inventoryId: 'inventory-b' },
        });
        act(() =>
            getApi()
                .getState()
                .setSelectedStoreInfo({ ...selected, fulfillmentMode: 'delivery' })
        );
        expect(onSelectionChange).toHaveBeenLastCalledWith({ optionId: 'delivery' });
        expect(screen.getByRole('region')).toHaveTextContent('Delivery');
    });

    it('waits for streamed selection without flashing the per-item picker', async () => {
        let resolve!: (value: SelectedStoreResolution) => void;
        const resolution = new Promise<SelectedStoreResolution>((done) => {
            resolve = done;
        });
        const { onSelectionChange } = setup({ selection: null, resolution });
        expect(screen.getByText('Loading store selection…')).toHaveAttribute('role', 'status');
        expect(screen.queryByRole('radio')).not.toBeInTheDocument();
        expect(onSelectionChange).not.toHaveBeenCalled();
        await act(async () => {
            resolve({ selectedStoreInfo: selected, error: null });
            await resolution;
        });
        expect(screen.getByRole('region')).toHaveTextContent('St. Petersburg');
        expect(onSelectionChange).toHaveBeenLastCalledWith(pickupSelection);
    });

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    it.each([true, 'missing'] as const)('preserves per-item controls when mixed fulfillment is %s', (setting) => {
        setup({ allowMixedFulfillment: setting });
        expect(screen.getAllByRole('radio')).toHaveLength(2);
        expect(screen.queryByRole('region', { name: 'Shopping store' })).not.toBeInTheDocument();
    });
    it('preserves per-item controls when store entry is disabled', () => {
        setup({ entryEnabled: false });
        expect(screen.getAllByRole('radio')).toHaveLength(2);
    });
    it('aligns pickup stock context and clears it after switching to delivery', () => {
        let api!: StoreLocatorStoreApi;
        const pickup: { current: ReturnType<typeof usePickup> } = { current: null };
        function Capture() {
            api = useStoreLocatorApi();
            pickup.current = usePickup();
            return <DeliveryOptions product={{ id: 'product-1' }} quantity={1} />;
        }
        const config = {
            ...mockConfig,
            pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, allowMixedFulfillment: false } },
            features: {
                ...mockConfig.features,
                storeEntry: {
                    enabled: true,
                    fulfillmentModes: ['pickup', 'delivery'] as ('pickup' | 'delivery')[],
                },
            },
        };
        render(
            <AllProvidersWrapper config={config}>
                <StoreLocatorStateProvider selectedStoreInfo={selected}>
                    <PickupProvider>
                        <Capture />
                    </PickupProvider>
                </StoreLocatorStateProvider>
            </AllProvidersWrapper>
        );
        expect(pickup.current?.pickupBasketItems.get('product-1')).toEqual({
            storeId: 'store-a',
            inventoryId: 'inventory-a',
        });
        act(() => api.getState().setSelectedStoreInfo({ ...selected, fulfillmentMode: 'delivery' }));
        expect(pickup.current?.pickupBasketItems.has('product-1')).toBe(false);
    });
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
});
