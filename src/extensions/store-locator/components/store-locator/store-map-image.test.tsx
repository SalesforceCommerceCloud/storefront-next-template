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
import { describe, test, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ShopperStores } from '@/scapi';
import { StoreLocatorLayoutProvider } from '@/extensions/store-locator/context/layout';
import { StoreMapProvider, useStoreMap } from '@/extensions/store-locator/context/store-map';
import StoreMapImage from './store-map-image';

const store: ShopperStores.schemas['Store'] = {
    id: 's1',
    name: 'Downtown Store',
    address1: '1 Market St',
    city: 'San Francisco',
    stateCode: 'CA',
    postalCode: '94105',
    countryCode: 'US',
    latitude: 37.79,
    longitude: -122.4,
    image: 'https://example.com/maps/downtown.png',
    phone: '555-1234',
};

describe('StoreMapImage', () => {
    test('renders nothing outside a StoreMapProvider', () => {
        const { container } = render(<StoreMapImage />);

        expect(container).toBeEmptyDOMElement();
    });

    test('renders the image for the provided store', () => {
        const { container } = render(
            <StoreMapProvider store={store}>
                <StoreMapImage />
            </StoreMapProvider>
        );

        // Decorative (alt=""), so it has no `img` role: query the DOM.
        const img = container.querySelector('img');
        expect(img).toHaveAttribute('src', 'https://example.com/maps/downtown.png');
        expect(img).toHaveAttribute('alt', '');
    });
});

describe('StoreMapImage behaviour', () => {
    test('shows a new image after the previous one failed to load', () => {
        const { container, rerender } = render(
            <StoreMapProvider store={store}>
                <StoreMapImage />
            </StoreMapProvider>
        );

        fireEvent.error(container.querySelector('img') as HTMLImageElement);
        expect(container.querySelector('img')).toBeNull();

        rerender(
            <StoreMapProvider store={{ ...store, image: 'https://example.com/maps/other.png' }}>
                <StoreMapImage />
            </StoreMapProvider>
        );

        expect(container.querySelector('img')).toHaveAttribute('src', 'https://example.com/maps/other.png');
    });

    test('aligns with the address column on desktop, and spans the grid when the mobile layout is forced', () => {
        const { container } = render(
            <StoreMapProvider store={store}>
                <StoreMapImage />
            </StoreMapProvider>
        );
        expect(container.querySelector('img')).toHaveClass('md:col-span-2', 'md:col-start-2');

        const { container: forced } = render(
            <StoreLocatorLayoutProvider forceMobile selectionFeedbackVisible={false}>
                <StoreMapProvider store={store}>
                    <StoreMapImage />
                </StoreMapProvider>
            </StoreLocatorLayoutProvider>
        );
        const img = forced.querySelector('img');
        expect(img).toHaveClass('col-span-2');
        expect(img).not.toHaveClass('md:col-start-2');
    });
});

describe('StoreMapProvider', () => {
    // Stands in for a merchant component registered on `sfcc.storeLocator.store.map`.
    function MerchantMap() {
        const s = useStoreMap();
        if (!s) return null;
        return <a href={`https://maps.example.com/?q=${s.latitude},${s.longitude}`}>{s.name}</a>;
    }

    test('exposes per-store data, including coordinates, to a replacement component', () => {
        render(
            <StoreMapProvider store={store}>
                <MerchantMap />
            </StoreMapProvider>
        );

        expect(screen.getByRole('link', { name: 'Downtown Store' })).toHaveAttribute(
            'href',
            'https://maps.example.com/?q=37.79,-122.4'
        );
    });

    test('returns null outside a provider', () => {
        function Probe() {
            return <span>{useStoreMap() ? 'store' : 'none'}</span>;
        }
        render(<Probe />);

        expect(screen.getByText('none')).toBeInTheDocument();
    });
});
