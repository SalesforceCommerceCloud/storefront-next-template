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
import userEvent from '@testing-library/user-event';
import type { ShopperStores } from '@/scapi';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import StoreDetails from './details';

const { t } = getTranslation();

const store: ShopperStores.schemas['Store'] & { c_customerServiceEmail?: string } = {
    id: 's1',
    name: 'Downtown Store',
    address1: '1 Market St',
    city: 'San Francisco',
    stateCode: 'CA',
    postalCode: '94105',
    distance: 1.2345,
    phone: '555-1234',
    c_customerServiceEmail: 'help@example.com',
    storeHours: '<div>9-5</div>',
};

describe('StoreDetails', () => {
    test('renders basic info and optional details', async () => {
        render(<StoreDetails store={store} distanceUnit="mi" />);

        expect(screen.getByText('Downtown Store')).toBeInTheDocument();
        expect(screen.getByText('1 Market St')).toBeInTheDocument();
        expect(screen.getByText('San Francisco, CA 94105')).toBeInTheDocument();

        const distanceText = t('extStoreLocator:storeLocator.details.distanceAway', {
            distance: store.distance?.toFixed(2) ?? '0.00',
            unit: 'mi',
        });
        expect(screen.getByText(distanceText)).toBeInTheDocument();

        // Expand accordion to reveal phone, email, and hours content
        const user = userEvent.setup();
        await user.click(
            screen.getByRole('button', { name: t('extStoreLocator:storeLocator.details.storeDetailsTitle') })
        );

        expect(await screen.findByText(t('extStoreLocator:storeLocator.details.phoneLabel'))).toBeInTheDocument();
        expect(screen.getByText('555-1234')).toBeInTheDocument();
        expect(screen.getByText(t('extStoreLocator:storeLocator.details.emailLabel'))).toBeInTheDocument();
        expect(screen.getByText('help@example.com')).toBeInTheDocument();
        expect(screen.getByText(t('extStoreLocator:storeLocator.details.storeHoursTitle'))).toBeInTheDocument();
    });

    test('renders compact address with store name inline', () => {
        render(<StoreDetails store={store} compactAddress={true} />);

        expect(screen.getByText('Downtown Store -')).toBeInTheDocument();
    });

    describe('store map slot', () => {
        const mapStore = {
            ...store,
            image: 'https://example.com/maps/downtown.png',
            latitude: 37.79,
            longitude: -122.4,
        };
        // The image is decorative (alt=""), so it has no `img` role: query the DOM, not roles.
        const mapImage = () => document.querySelector('img');

        test('does not render the map slot unless showMap is set', () => {
            render(<StoreDetails store={mapStore} />);

            expect(mapImage()).toBeNull();
        });

        test('renders the store image as a decorative, lazy-loaded map', () => {
            render(<StoreDetails store={mapStore} showMap />);

            const img = mapImage();
            expect(img).toHaveAttribute('src', 'https://example.com/maps/downtown.png');
            expect(img).toHaveAttribute('alt', '');
            expect(img).toHaveAttribute('loading', 'lazy');
        });

        test.each([
            ['missing', undefined],
            ['empty', ''],
            ['blank', '   '],
        ])('adds nothing to the DOM when the image is %s', (_label, image) => {
            const { container: withoutSlot } = render(<StoreDetails store={{ ...mapStore, image }} />);
            const { container: withSlot } = render(<StoreDetails store={{ ...mapStore, image }} showMap />);

            expect(withoutSlot.querySelector('img')).toBeNull();
            expect(withSlot.querySelector('img')).toBeNull();
            // Compare structure, not markup: Radix generates a different accordion id per render.
            const tags = (root: HTMLElement) => Array.from(root.querySelectorAll('*'), (el) => el.tagName);
            expect(tags(withSlot)).toEqual(tags(withoutSlot));
        });

        test('hides the image when it fails to load', () => {
            render(<StoreDetails store={mapStore} showMap />);

            fireEvent.error(mapImage() as HTMLImageElement);

            expect(mapImage()).toBeNull();
        });
    });
});
