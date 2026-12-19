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
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import type { ShopperStores } from '@/scapi';
import { StoreMapProvider, useStoreMap } from '@/extensions/store-locator/context/store-map';
import StoreMapImage from '../store-map-image';

const MAP_IMAGE =
    "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='640' height='360'><rect width='640' height='360' fill='%23dbe4ee'/><circle cx='320' cy='180' r='14' fill='%23c0392b'/></svg>";

const store: ShopperStores.schemas['Store'] = {
    id: 'store-1',
    name: 'Downtown Store',
    address1: '123 Main Street',
    city: 'San Francisco',
    stateCode: 'CA',
    postalCode: '94102',
    countryCode: 'US',
    latitude: 37.78,
    longitude: -122.41,
    image: MAP_IMAGE,
};

const meta: Meta<typeof StoreMapImage> = {
    title: 'Extensions/Store Locator/Store Map Image',
    component: StoreMapImage,
    tags: ['autodocs'],
    parameters: {
        layout: 'padded',
        docs: {
            description: {
                component:
                    'Default content of the `sfcc.storeLocator.store.map` UI target. Shows the store `image` URL as a static map and renders nothing when there is none.',
            },
        },
    },
    decorators: [
        (Story, { parameters }) => (
            <StoreMapProvider store={parameters.store ?? store}>
                <Story />
            </StoreMapProvider>
        ),
    ],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
    play: async ({ canvasElement }) => {
        // Decorative (alt=""), so it has no `img` role: query the DOM.
        const image = canvasElement.querySelector('img');
        await expect(image).toBeVisible();
        await expect(image).toHaveAttribute('alt', '');
    },
};

export const NoImage: Story = {
    parameters: { store: { ...store, image: undefined } },
    play: async ({ canvasElement }) => {
        await expect(canvasElement.querySelector('img')).toBeNull();
    },
};

function MerchantMapLink() {
    const current = useStoreMap();
    if (!current) return null;
    return (
        <a href={`https://maps.example.com/?q=${current.latitude},${current.longitude}`}>Open {current.name} in maps</a>
    );
}

/** A merchant component on the target reads the same per-store context, including coordinates. */
export const MerchantOverride: Story = {
    render: () => <MerchantMapLink />,
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByRole('link', { name: 'Open Downtown Store in maps' })).toHaveAttribute(
            'href',
            'https://maps.example.com/?q=37.78,-122.41'
        );
    },
};
