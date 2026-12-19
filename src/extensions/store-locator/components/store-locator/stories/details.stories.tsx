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
import StoreDetails from '../details';
import type { ShopperStores } from '@/scapi';
import { Button } from '@/components/ui/button';
import { expect, waitFor } from 'storybook/test';

const createMockStore = (
    storeId: string,
    inventoryId: string,
    overrides: Partial<ShopperStores.schemas['Store']> = {}
): ShopperStores.schemas['Store'] => ({
    id: storeId,
    inventoryId,
    name: 'Test Store',
    address1: '123 Main St',
    city: 'San Francisco',
    stateCode: 'CA',
    postalCode: '94102',
    countryCode: 'US',
    ...overrides,
});

const mockStore: ShopperStores.schemas['Store'] & { c_customerServiceEmail?: string } = createMockStore(
    'store-1',
    'inventory-1',
    {
        name: 'Downtown Store',
        address1: '123 Main Street',
        address2: 'Suite 100',
        city: 'San Francisco',
        stateCode: 'CA',
        postalCode: '94102',
        countryCode: 'US',
        phone: '415-555-1234',
        c_customerServiceEmail: 'downtown@example.com',
        distance: 2.5,
        storeHours: '<p>Mon-Fri: 9am-9pm<br/>Sat-Sun: 10am-8pm</p>',
    } as Partial<ShopperStores.schemas['Store']> & { c_customerServiceEmail?: string }
);

const mockStoreNoDistance: ShopperStores.schemas['Store'] = createMockStore('store-2', 'inventory-2', {
    name: 'Uptown Store',
    address1: '456 Oak Avenue',
    city: 'San Francisco',
    stateCode: 'CA',
    postalCode: '94103',
    countryCode: 'US',
});

// Inline SVG keeps the story offline; the invalid PNG payload reliably fires the image `error` event.
const MAP_IMAGE =
    "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='640' height='360'><rect width='640' height='360' fill='%23dbe4ee'/><path d='M0 240 L640 120' stroke='%23fff' stroke-width='14'/><circle cx='320' cy='180' r='14' fill='%23c0392b'/></svg>";
const BROKEN_MAP_IMAGE = 'data:image/png;base64,AAAA';

const mockStoreWithMap = { ...mockStore, image: MAP_IMAGE, latitude: 37.78, longitude: -122.41 };

const meta: Meta<typeof StoreDetails> = {
    title: 'Extensions/Store Locator/Store Details',
    component: StoreDetails,
    tags: ['autodocs'],
    parameters: {
        layout: 'padded',
        docs: {
            description: {
                component: `
The StoreDetails component displays store information including name, address, optional distance, phone and email.

## Features

- **Store Information**: Shows name, address, distance, phone, and email
- **Store Hours**: Presented in an accordion to keep the card compact
- **Distance Display**: Shows distance when available
- **Flexible Layout**: Supports mobile and desktop layouts
- **Primary Action Slot**: Optional action button in reserved area

## Usage

This component is used in the store locator list to display individual store information.
                `,
            },
        },
    },
    argTypes: {
        store: {
            description: 'Store object containing store information',
            control: 'object',
        },
        showDistance: {
            description: 'Whether to show distance information',
            control: 'boolean',
        },
        distanceUnit: {
            description: 'Distance unit to display ("km" | "mi")',
            control: 'select',
            options: ['km', 'mi'],
        },
        showStoreHours: {
            description: 'Whether to show store hours in an accordion',
            control: 'boolean',
        },
        showPhone: {
            description: 'Whether to show the phone number',
            control: 'boolean',
        },
        showEmail: {
            description: 'Whether to show the email address',
            control: 'boolean',
        },
        showMap: {
            description: 'Render the store map slot (sfcc.storeLocator.store.map UI target)',
            control: 'boolean',
        },
        compactAddress: {
            description: 'Use compact address format with store name inline',
            control: 'boolean',
        },
        id: {
            description: 'ID for accessibility',
            control: 'text',
        },
        mobileLayout: {
            description: 'Use mobile layout regardless of screen size',
            control: 'boolean',
        },
        primaryAction: {
            table: { disable: true },
        },
    },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
    args: {
        store: mockStore,
        showDistance: true,
        distanceUnit: 'km',
        showStoreHours: true,
        showPhone: true,
        showEmail: true,
        compactAddress: false,
    },
    parameters: {
        docs: {
            description: {
                story: `
Default store details display showing:
- Store name
- Full address
- Distance information
- Expandable accordion with phone, email, and store hours

This is the default state with all information displayed.
                `,
            },
        },
    },
};

export const WithoutDistance: Story = {
    args: {
        store: mockStoreNoDistance,
        showDistance: true,
        distanceUnit: 'km',
        showStoreHours: false,
        showPhone: false,
        showEmail: false,
        compactAddress: false,
    },
    parameters: {
        docs: {
            description: {
                story: `
Store details without distance information. Shows:
- Store name and address
- No distance displayed when not available

This state appears when distance information is not provided.
                `,
            },
        },
    },
};

export const WithPrimaryAction: Story = {
    args: {
        store: mockStore,
        showDistance: true,
        distanceUnit: 'km',
        showStoreHours: true,
        showPhone: true,
        showEmail: true,
        compactAddress: false,
        primaryAction: <Button size="sm">Select Store</Button>,
    },
    parameters: {
        docs: {
            description: {
                story: `
Store details with a primary action button. Shows:
- Store information
- Action button in the reserved area (top-right on mobile, third column on desktop)

This is useful for store selection flows.
                `,
            },
        },
    },
};

export const CompactAddress: Story = {
    args: {
        store: mockStore,
        showDistance: true,
        distanceUnit: 'km',
        showStoreHours: true,
        showPhone: true,
        showEmail: true,
        compactAddress: true,
    },
    parameters: {
        docs: {
            description: {
                story: `
Store details with compact address format. Shows:
- Store name inline with address ("Store Name - Address")
- More compact layout
- Useful for checkout/BOPIS flows

This format saves vertical space while maintaining readability.
                `,
            },
        },
    },
};

export const MobileLayout: Story = {
    args: {
        store: mockStore,
        showDistance: true,
        distanceUnit: 'km',
        showStoreHours: true,
        showPhone: true,
        showEmail: true,
        compactAddress: false,
        mobileLayout: true,
    },
    parameters: {
        docs: {
            description: {
                story: `
Store details optimized for mobile devices. Shows:
- Stacked layout for better mobile viewing
- Touch-friendly accordion
- Mobile-optimized spacing

The component automatically adapts for mobile screens.
                `,
            },
        },
    },
    globals: {
        viewport: 'mobile2',
    },
};

export const WithMapImage: Story = {
    args: {
        store: mockStoreWithMap,
        showMap: true,
        showStoreHours: true,
        showPhone: true,
        showEmail: true,
    },
    parameters: {
        docs: {
            description: {
                story: `
Store details with the map slot enabled and a store that provides an \`image\` URL.
The default content of the \`sfcc.storeLocator.store.map\` target renders it as a lazy-loaded static map.
                `,
            },
        },
    },
    play: async ({ canvasElement }) => {
        // Decorative (alt=""), so it has no `img` role: query the DOM.
        const image = canvasElement.querySelector('img');
        await expect(image).toHaveAttribute('src', MAP_IMAGE);
        await expect(image).toHaveAttribute('alt', '');
        await expect(image).toHaveAttribute('loading', 'lazy');
    },
};

export const WithoutMapImage: Story = {
    args: {
        store: mockStore,
        showMap: true,
        showStoreHours: true,
        showPhone: true,
        showEmail: true,
    },
    parameters: {
        docs: {
            description: {
                story: `
Map slot enabled but the store has no \`image\`: no image, no placeholder and no reserved space.
                `,
            },
        },
    },
    play: async ({ canvasElement }) => {
        await expect(canvasElement.querySelector('img')).toBeNull();
    },
};

export const MapImageLoadError: Story = {
    args: {
        store: { ...mockStore, image: BROKEN_MAP_IMAGE },
        showMap: true,
    },
    parameters: {
        docs: {
            description: {
                story: `
The \`image\` URL fails to load, so the image is removed instead of leaving a broken-image icon.
                `,
            },
        },
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('img')).toBeNull());
    },
};
