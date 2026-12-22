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
import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
const featureConfig = vi.hoisted(() => ({ features: { storeEntry: { enabled: false } } }));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({ useConfig: () => featureConfig }));
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import StoreLocatorList from './list';
import { useStoreLocatorList } from '@/extensions/store-locator/hooks/use-store-locator-list';

const { t } = getTranslation();

const baseState = {
    mode: 'input',
    searchParams: { countryCode: 'US', postalCode: '94105' },
    config: {
        supportedCountries: [{ countryCode: 'US', countryName: 'United States' }],
        radius: 25,
        radiusUnit: 'mi',
    },
    selectedStoreInfo: null as { id: string; name: string; inventoryId?: string } | null,
    setSelectedStoreInfo: vi.fn(),
    geoError: false,
    hasSearched: true,
    hasError: false,
    isLoading: false,
    isSelecting: false,
    stores: [
        {
            id: 'a',
            name: 'A',
            address1: '1 Market St',
            city: 'SF',
            stateCode: 'CA',
            postalCode: '94105',
            inventoryId: 'inv-a',
        },
        {
            id: 'b',
            name: 'B',
            address1: '2 Main St',
            city: 'SF',
            stateCode: 'CA',
            postalCode: '94107',
            inventoryId: 'inv-b',
        },
        {
            id: 'c',
            name: 'C',
            address1: '3 Pine St',
            city: 'SF',
            stateCode: 'CA',
            postalCode: '94109',
            inventoryId: 'inv-c',
        },
    ],
    storesPaginated: [
        {
            id: 'a',
            name: 'A',
            address1: '1 Market St',
            city: 'SF',
            stateCode: 'CA',
            postalCode: '94105',
            inventoryId: 'inv-a',
        },
        {
            id: 'b',
            name: 'B',
            address1: '2 Main St',
            city: 'SF',
            stateCode: 'CA',
            postalCode: '94107',
            inventoryId: 'inv-b',
        },
    ],
    setPage: vi.fn(),
};

vi.mock('@/extensions/store-locator/hooks/use-store-locator-list', () => ({
    useStoreLocatorList: vi.fn(() => baseState),
}));

describe('StoreLocatorList', () => {
    test('shows the map image only for stores that provide one, keeping the radios selectable', () => {
        const withImage = { ...baseState.storesPaginated[0], image: 'https://example.com/maps/a.png' };
        const state = {
            ...baseState,
            selectionPending: false,
            selectionBlocked: false,
            chooserStoreInfo: null,
            storesPaginated: [withImage, baseState.storesPaginated[1]],
        };
        vi.mocked(useStoreLocatorList).mockImplementation(
            () => state as unknown as ReturnType<typeof useStoreLocatorList>
        );
        render(<StoreLocatorList />);

        const images = document.querySelectorAll('img');
        expect(images).toHaveLength(1);
        expect(images[0]).toHaveAttribute('src', 'https://example.com/maps/a.png');
        expect(screen.getAllByRole('radio')).toHaveLength(2);
    });

    test('retains focus while saving, guards click/space/arrow selection, then restores Radix keyboard selection', async () => {
        const state = {
            ...baseState,
            selectionPending: false,
            selectionBlocked: false,
            chooserStoreInfo: baseState.storesPaginated[0],
        };
        vi.mocked(useStoreLocatorList).mockImplementation(
            () => state as unknown as ReturnType<typeof useStoreLocatorList>
        );
        const { rerender } = render(<StoreLocatorList />);
        const radios = screen.getAllByRole('radio');
        act(() => radios[0].focus());
        state.selectionPending = true;
        state.selectionBlocked = true;
        rerender(<StoreLocatorList />);
        expect(radios[0]).toHaveFocus();
        expect(radios[0]).not.toBeDisabled();
        expect(radios[0]).toHaveAttribute('aria-disabled', 'true');
        await userEvent.click(radios[0]);
        await userEvent.keyboard(' {ArrowDown}');
        expect(baseState.setSelectedStoreInfo).not.toHaveBeenCalled();
        state.selectionPending = false;
        state.selectionBlocked = false;
        rerender(<StoreLocatorList />);
        act(() => radios[1].focus());
        await userEvent.keyboard(' ');
        await waitFor(() => expect(baseState.setSelectedStoreInfo).toHaveBeenCalledWith(baseState.storesPaginated[1]));
    });
    test('shows the requested radio while saving and returns to the confirmed choice after failure', () => {
        const state = {
            ...baseState,
            chooserStoreInfo: baseState.storesPaginated[0],
            selectedStoreInfo: baseState.storesPaginated[0],
            selectionPending: true,
            selectionBlocked: true,
            pendingSelection: { storeId: 'b', generation: 0, session: 1 },
        };
        vi.mocked(useStoreLocatorList).mockImplementation(
            () => state as unknown as ReturnType<typeof useStoreLocatorList>
        );
        const { rerender } = render(<StoreLocatorList />);
        expect(screen.getAllByRole('radio')[1]).toBeChecked();
        expect(screen.getAllByRole('radio')[0]).not.toBeChecked();
        expect(state.selectedStoreInfo.id).toBe('a');
        expect(state.setSelectedStoreInfo).not.toHaveBeenCalled();
        state.selectionPending = false;
        state.selectionBlocked = false;
        rerender(<StoreLocatorList />);
        expect(screen.getAllByRole('radio')[0]).toBeChecked();
        expect(screen.getAllByRole('radio')[1]).not.toBeChecked();
    });
    test('shows the server-confirmed choice after a successful pending selection', () => {
        const state = {
            ...baseState,
            chooserStoreInfo: baseState.storesPaginated[0],
            selectionPending: true,
            selectionBlocked: true,
            pendingSelection: { storeId: 'b', generation: 0, session: 1 },
        };
        vi.mocked(useStoreLocatorList).mockImplementation(
            () => state as unknown as ReturnType<typeof useStoreLocatorList>
        );
        const { rerender } = render(<StoreLocatorList />);
        expect(screen.getAllByRole('radio')[1]).toBeChecked();
        state.selectionPending = false;
        state.selectionBlocked = false;
        state.chooserStoreInfo = baseState.storesPaginated[1];
        rerender(<StoreLocatorList />);
        expect(screen.getAllByRole('radio')[1]).toBeChecked();
    });
    test('lets every eligible radio retry after an uncertain result, including the checked choice', async () => {
        const state = {
            ...baseState,
            chooserStoreInfo: baseState.storesPaginated[0],
            selectedStoreInfo: baseState.storesPaginated[0],
            selectionPending: false,
            selectionBlocked: false,
        };
        vi.mocked(useStoreLocatorList).mockReturnValue(state as unknown as ReturnType<typeof useStoreLocatorList>);
        render(<StoreLocatorList />);
        expect(screen.getAllByRole('radio')[0]).toBeChecked();
        for (const index of [0, 1, 0]) await userEvent.click(screen.getAllByRole('radio')[index]);
        expect(state.setSelectedStoreInfo.mock.calls.map(([store]) => store.id)).toEqual(['a', 'b', 'a']);
    });
    test('honors a blocked legacy or in-flight selection', async () => {
        const state = { ...baseState, selectionPending: false, selectionBlocked: true };
        vi.mocked(useStoreLocatorList).mockReturnValue(state as unknown as ReturnType<typeof useStoreLocatorList>);
        render(<StoreLocatorList />);
        expect(screen.getByRole('radiogroup')).toHaveAttribute('aria-disabled', 'true');
        await userEvent.click(screen.getAllByRole('radio')[0]);
        expect(state.setSelectedStoreInfo).not.toHaveBeenCalled();
    });
    beforeEach(() => {
        vi.mocked(useStoreLocatorList).mockImplementation(
            () => baseState as unknown as ReturnType<typeof useStoreLocatorList>
        );
        baseState.setSelectedStoreInfo.mockClear();
        baseState.setPage.mockClear();
    });

    test('renders status and items, shows Load More when more results', () => {
        render(<StoreLocatorList />);

        const statusText = t('extStoreLocator:storeLocator.list.statusInput', {
            distanceText: `${baseState.config.radius} ${baseState.config.radiusUnit}`,
            postal: baseState.searchParams.postalCode,
            countryName: 'United States',
        });
        expect(screen.getByText(statusText)).toBeInTheDocument();

        expect(screen.getByText('A')).toBeInTheDocument();
        expect(screen.getByText('B')).toBeInTheDocument();

        expect(
            screen.getByRole('button', { name: t('extStoreLocator:storeLocator.list.loadMoreButton') })
        ).toBeInTheDocument();
    });

    test('selecting a store updates selectedStoreInfo', async () => {
        render(<StoreLocatorList />);

        const radios = screen.getAllByRole('radio');
        await userEvent.click(radios[0]);
        expect(baseState.setSelectedStoreInfo).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 'a',
                name: 'A',
                inventoryId: 'inv-a',
            })
        );
    });

    test('marks the cookie-selected store in the rendered results', () => {
        const state = {
            ...baseState,
            selectedStoreInfo: { id: 'b', name: 'B', inventoryId: 'inv-b' },
        };
        vi.mocked(useStoreLocatorList).mockReturnValueOnce(state as any);

        render(<StoreLocatorList />);

        expect(screen.getByRole('radio', { name: /B/i })).toBeChecked();
    });

    test('clicking Load More requests next page', async () => {
        render(<StoreLocatorList />);
        await userEvent.click(
            screen.getByRole('button', { name: t('extStoreLocator:storeLocator.list.loadMoreButton') })
        );
        expect(baseState.setPage).toHaveBeenCalled();
    });

    test('renders nothing when hasSearched is false', () => {
        const state = { ...baseState, hasSearched: false };
        vi.mocked(useStoreLocatorList).mockReturnValueOnce(state as any);

        const { container } = render(<StoreLocatorList />);
        expect(container.firstChild).toBeNull();
    });

    test.each([
        false,
        true,
    ])('keeps empty/error feedback hidden while a search is pending (prior error: %s)', (hasError) => {
        const state = { ...baseState, isLoading: true, hasError, stores: [], storesPaginated: [] };
        vi.mocked(useStoreLocatorList).mockReturnValue(state as unknown as ReturnType<typeof useStoreLocatorList>);
        render(<StoreLocatorList />);
        expect(screen.getByRole('status')).toHaveTextContent('Searching for stores…');
        expect(screen.getByLabelText('loading store results')).toBeInTheDocument();
        expect(screen.queryByText(t('extStoreLocator:storeLocator.list.noResults'))).not.toBeInTheDocument();
        expect(screen.queryByText(t('extStoreLocator:storeLocator.list.fetchError'))).not.toBeInTheDocument();
    });

    test('renders loading skeleton when isLoading is true', () => {
        const state = { ...baseState, isLoading: true };
        vi.mocked(useStoreLocatorList).mockReturnValueOnce(state as any);

        render(<StoreLocatorList />);
        // Check for the skeleton's aria-label
        expect(screen.getByLabelText('loading store results')).toBeInTheDocument();
    });

    test('renders no results message when stores array is empty', () => {
        const state = { ...baseState, stores: [], storesPaginated: [] };
        vi.mocked(useStoreLocatorList).mockReturnValueOnce(state as any);

        render(<StoreLocatorList />);
        expect(screen.getByText(t('extStoreLocator:storeLocator.list.noResults'))).toBeInTheDocument();
    });

    test('renders geo error message when geoError is true', () => {
        const state = { ...baseState, geoError: true };
        vi.mocked(useStoreLocatorList).mockReturnValueOnce(state as any);

        render(<StoreLocatorList />);
        expect(screen.getByText(t('extStoreLocator:storeLocator.list.geoError'))).toBeInTheDocument();
    });

    test('renders fetch error message when hasError is true', () => {
        const state = { ...baseState, hasError: true };
        vi.mocked(useStoreLocatorList).mockReturnValueOnce(state as any);

        render(<StoreLocatorList />);
        expect(screen.getByText(t('extStoreLocator:storeLocator.list.fetchError'))).toBeInTheDocument();
    });

    test('renders device mode status message', () => {
        const state = { ...baseState, mode: 'device' as const, searchParams: null };
        vi.mocked(useStoreLocatorList).mockReturnValueOnce(state as any);

        render(<StoreLocatorList />);
        expect(screen.getByText(t('extStoreLocator:storeLocator.list.statusLocation'))).toBeInTheDocument();
    });

    test('renders radio group items with disabled state when inventoryId is not present', () => {
        const fullStoresList = [
            ...baseState.stores,
            {
                id: 'd',
                name: 'D',
                address1: '4 Alcatraz St',
                city: 'SF',
                stateCode: 'CA',
                postalCode: '94111',
                inventoryId: null,
            },
        ];
        const state = {
            ...baseState,
            stores: fullStoresList,
            storesPaginated: fullStoresList,
        };
        vi.mocked(useStoreLocatorList).mockReturnValueOnce(state as any);
        render(<StoreLocatorList />);
        const radios = screen.getAllByRole('radio');
        expect(radios.at(0)).not.toBeDisabled();
        expect(radios.at(-1)).toBeDisabled();
    });
});

test('store entry keeps eligible store choices enabled', () => {
    featureConfig.features.storeEntry.enabled = true;
    try {
        const state = {
            ...baseState,
            fulfillmentMode: 'pickup',
            eligibility: { a: { eligible: true }, b: { eligible: true } },
        };
        vi.mocked(useStoreLocatorList).mockReturnValue(state as unknown as ReturnType<typeof useStoreLocatorList>);
        render(<RouterProvider router={createMemoryRouter([{ path: '/', element: <StoreLocatorList /> }])} />);
        expect(screen.getAllByRole('radio')).toHaveLength(2);
        expect(screen.getAllByRole('radio').every((radio) => !radio.hasAttribute('disabled'))).toBe(true);
    } finally {
        featureConfig.features.storeEntry.enabled = false;
    }
});
