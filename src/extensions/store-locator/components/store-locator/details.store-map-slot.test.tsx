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
import { describe, test, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ShopperStores } from '@/scapi';
import { useStoreMap } from '@/extensions/store-locator/context/store-map';
import StoreDetails from './details';

// Stands in for a merchant component registered on `sfcc.storeLocator.store.map`: it replaces the
// default child of the real `UITarget` inside `StoreDetails`, so the context path is the real one.
vi.mock('./store-map-image', () => ({
    default: function MerchantMap() {
        const store = useStoreMap();
        if (!store) return null;
        return <a href={`https://maps.example.com/?q=${store.latitude},${store.longitude}`}>{store.name} map</a>;
    },
}));

const store: ShopperStores.schemas['Store'] = {
    id: 's1',
    name: 'Downtown Store',
    address1: '1 Market St',
    city: 'San Francisco',
    stateCode: 'CA',
    postalCode: '94105',
    latitude: 37.79,
    longitude: -122.4,
};

describe('StoreDetails store map slot', () => {
    test('a replacement component on the target can read the store with useStoreMap()', () => {
        render(<StoreDetails store={store} showMap />);

        expect(screen.getByRole('link', { name: 'Downtown Store map' })).toHaveAttribute(
            'href',
            'https://maps.example.com/?q=37.79,-122.4'
        );
    });
});
