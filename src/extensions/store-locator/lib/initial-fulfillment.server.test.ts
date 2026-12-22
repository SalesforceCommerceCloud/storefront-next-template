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
import { beforeEach, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import type { ShopperBasketsV2 } from '@/scapi';
import {
    getCommittedAddFulfillment,
    initializeSelectedFulfillment,
} from '@/extensions/store-locator/lib/initial-fulfillment.server';
import { createApiClients } from '@/lib/api-clients.server';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getAuth } from '@/middlewares/auth.server';
import { readVerifiedStoreCartContext, shoppingContext } from '@/extensions/store-locator/lib/store-selection.server';
import { selectedStoreContext } from '@/extensions/store-locator/middlewares/selected-store.server';
// @sfdc-extension-line SFDC_EXT_BOPIS
import { preparePickupDestination } from '@/extensions/bopis/lib/api/pickup-destination.server';

vi.mock('@/lib/api-clients.server');
vi.mock('@salesforce/storefront-next-runtime/config');
vi.mock('@/middlewares/auth.server');
vi.mock('@/extensions/store-locator/lib/store-selection.server');
// @sfdc-extension-line SFDC_EXT_BOPIS
vi.mock('@/extensions/bopis/lib/api/pickup-destination.server');

const context = new RouterContextProvider();
type Basket = ShopperBasketsV2.schemas['Basket'];
let native: Basket;
const selection = {
    nativeContext: { assignmentQualifiers: { store: 'A' } },
    shoppingContext: {
        preparingStoreId: 'A',
        inventoryId: 'inventory-A',
        fulfillmentMode: 'pickup',
    },
};
const storeAddress = {
    firstName: 'Store',
    lastName: 'Collection',
    address1: '1 Store Street',
    city: 'Town',
    postalCode: '12345',
    countryCode: 'US',
};
const targetGroup = () => {
    const group = native.shipments?.[0];
    if (!group) throw new Error('Missing native shipment fixture');
    return group;
};
const client = {
    getBasket: vi.fn(() => Promise.resolve({ data: structuredClone(native) })),
    getShippingMethodsForShipment: vi.fn(() =>
        Promise.resolve({
            data: {
                applicableShippingMethods: [
                    { id: 'pickup-GBP' },
                    { id: 'delivery-GBP' },
                    { id: 'pickup-USD' },
                    { id: 'delivery-USD' },
                ],
            },
        })
    ),
    updateShippingAddressForShipment: vi.fn(({ body }: { body: Record<string, unknown> }) => {
        targetGroup().shippingAddress = body;
        return Promise.resolve({ data: structuredClone(native) });
    }),
    updateShippingMethodForShipment: vi.fn(({ body }: { body: { id: string } }) => {
        targetGroup().shippingMethod = body;
        return Promise.resolve({ data: structuredClone(native) });
    }),
    updateBasket: vi.fn(() => {
        native.orderTotal = 24.41;
        return Promise.resolve({ data: structuredClone(native) });
    }),
    updateItemsInBasket: vi.fn(),
    createShipmentForBasket: vi.fn(),
};
const config = () => ({
    pages: { cart: { allowMixedFulfillment: false } },
    features: {
        localInventory: { enabled: true },
        storeEntry: { enabled: true },
        shopperContext: {
            enabled: true,
            storeSelectionEnabled: true,
            storeSelection: {
                confirmedChanges: {
                    strategy: 'recoverable-sequential',
                    shippingMethodsByCurrency: {
                        GBP: { pickup: 'pickup-GBP', delivery: 'delivery-GBP' },
                        USD: { pickup: 'pickup-USD', delivery: 'delivery-USD' },
                    },
                },
            },
        },
    },
});
beforeEach(() => {
    vi.clearAllMocks();
    native = {
        basketId: 'owned',
        currency: 'GBP',
        customerInfo: { customerId: 'owner', email: 'qa@example.invalid' },
        shipments: [{ shipmentId: 'target', c_fromStoreId: 'A' }],
        productItems: [
            {
                itemId: 'retained',
                productId: 'native-shortage',
                quantity: 2,
                shipmentId: 'target',
                inventoryId: 'old-inventory',
            },
        ],
    };
    selection.shoppingContext.fulfillmentMode = 'pickup';
    vi.mocked(getConfig).mockReturnValue(config() as never);
    vi.mocked(getAuth).mockReturnValue({ customerId: 'owner' } as never);
    vi.mocked(readVerifiedStoreCartContext).mockResolvedValue(selection as never);
    vi.mocked(createApiClients).mockReturnValue({ shopperBasketsV2: client } as never);
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    vi.mocked(preparePickupDestination).mockImplementation((_context, input) =>
        Promise.resolve({
            shipmentId: input.shipmentId,
            attributes: { c_fromStoreId: input.storeId },
            shippingAddress: storeAddress,
            shippingMethodId: input.shippingMethodId,
        })
    );
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
});

// @sfdc-extension-block-start SFDC_EXT_BOPIS
it.each(['GBP', 'USD'])('configures only pickup target and asks Commerce to calculate %s', async (currency) => {
    native.currency = currency;
    const lines = structuredClone(native.productItems);
    await initializeSelectedFulfillment(context, structuredClone(native), 'target');
    expect(native.shipments?.[0]).toMatchObject({
        shippingAddress: storeAddress,
        shippingMethod: { id: `pickup-${currency}` },
    });
    expect(native.productItems).toEqual(lines);
    expect(client.updateItemsInBasket).not.toHaveBeenCalled();
    expect(client.createShipmentForBasket).not.toHaveBeenCalled();
    expect(client.updateBasket).toHaveBeenCalledWith(expect.objectContaining({ body: { currency } }));
});

// @sfdc-extension-block-end SFDC_EXT_BOPIS

it.each(['GBP', 'USD'])('initializes addressless delivery in %s without a pickup/saved address', async (currency) => {
    native.currency = currency;
    delete targetGroup().c_fromStoreId;
    selection.shoppingContext.fulfillmentMode = 'delivery';
    await initializeSelectedFulfillment(context, structuredClone(native), 'target');
    expect(native.shipments?.[0]).toMatchObject({ shippingMethod: { id: `delivery-${currency}` } });
    expect(native.shipments?.[0].shippingAddress).toBeUndefined();
    // @sfdc-extension-line SFDC_EXT_BOPIS
    expect(preparePickupDestination).not.toHaveBeenCalled();
    expect(client.updateShippingAddressForShipment).not.toHaveBeenCalled();
    expect(client.updateItemsInBasket).not.toHaveBeenCalled();
});

it('preserves ordinary BOPIS and other verticals without whole-basket opt-in', async () => {
    vi.mocked(getConfig).mockReturnValue({ features: {} } as never);
    await initializeSelectedFulfillment(context, native, 'target');
    expect(createApiClients).not.toHaveBeenCalled();
    expect(readVerifiedStoreCartContext).not.toHaveBeenCalled();
});

it('does no extra lookups or writes for a configured group holding retained shortages', async () => {
    targetGroup().shippingAddress = storeAddress;
    targetGroup().shippingMethod = { id: 'pickup-GBP' };
    await initializeSelectedFulfillment(context, native, 'target');
    expect(createApiClients).not.toHaveBeenCalled();
    expect(client.updateBasket).not.toHaveBeenCalled();
    expect(client.updateItemsInBasket).not.toHaveBeenCalled();
});

it('rejects an observed context change before configuring a group', async () => {
    vi.mocked(readVerifiedStoreCartContext).mockResolvedValueOnce(structuredClone(selection) as never);
    vi.mocked(readVerifiedStoreCartContext).mockResolvedValue({
        ...selection,
        nativeContext: { assignmentQualifiers: { store: 'B' } },
    } as never);
    await expect(initializeSelectedFulfillment(context, native, 'target')).rejects.toMatchObject({
        code: 'STORE_CART_STALE',
    });
    expect(client.updateShippingAddressForShipment).not.toHaveBeenCalled();
    expect(client.updateShippingMethodForShipment).not.toHaveBeenCalled();
});

it('rejects a foreign basket before configuration', async () => {
    native.customerInfo = { customerId: 'another-shopper', email: 'qa@example.invalid' };
    await expect(initializeSelectedFulfillment(context, native, 'target')).rejects.toMatchObject({
        code: 'STORE_CART_UNVERIFIED',
    });
    expect(client.updateShippingAddressForShipment).not.toHaveBeenCalled();
});

it('inherits pickup from committed middleware state without native lookups', () => {
    context.set(shoppingContext, selection.shoppingContext as never);
    context.set(selectedStoreContext, { id: 'A', inventoryId: 'inventory-A', fulfillmentMode: 'pickup' });
    expect(getCommittedAddFulfillment(context)).toEqual({ storeId: 'A', inventoryId: 'inventory-A' });
    expect(createApiClients).not.toHaveBeenCalled();
});
it('clears per-item pickup choices for committed delivery', () => {
    context.set(shoppingContext, { ...selection.shoppingContext, fulfillmentMode: 'delivery' } as never);
    context.set(selectedStoreContext, { id: 'A', inventoryId: 'inventory-A', fulfillmentMode: 'delivery' });
    expect(getCommittedAddFulfillment(context)).toEqual({ storeId: null, inventoryId: null });
});
it('preserves item-specific choices when the whole-basket policy is absent', () => {
    vi.mocked(getConfig).mockReturnValue({ features: {} } as never);
    expect(getCommittedAddFulfillment(context)).toBeNull();
});
it('rejects a cookie/native selection mismatch instead of routing a cart to another store', () => {
    context.set(shoppingContext, selection.shoppingContext as never);
    context.set(selectedStoreContext, { id: 'B', inventoryId: 'inventory-B', fulfillmentMode: 'pickup' });
    expect(() => getCommittedAddFulfillment(context)).toThrow('STORE_CART_UNVERIFIED');
});

// @sfdc-extension-block-start SFDC_EXT_BOPIS
it('initializes the authenticated CCT guest destination', async () => {
    const usid = '00000000-0000-4000-8000-000000000001';
    native.customerInfo = { customerId: usid.replaceAll('-', ''), email: 'shopper@example.test' };
    vi.mocked(getAuth).mockReturnValue({ authMode: 'client-context-token', usid, userType: 'guest' } as never);
    vi.mocked(createApiClients).mockReturnValue({
        auth: { normalizeUUID: (id: string) => id.replaceAll('-', '') },
        shopperBasketsV2: client,
    } as never);
    await initializeSelectedFulfillment(context, structuredClone(native), 'target');
    expect(native.shipments?.[0]?.shippingMethod?.id).toBe('pickup-GBP');
});
// @sfdc-extension-block-end SFDC_EXT_BOPIS

it('leaves EUR adds on the ordinary cart path when no native methods are configured', async () => {
    native.currency = 'EUR';
    expect(getCommittedAddFulfillment(context, native)).toBeNull();
    await initializeSelectedFulfillment(context, native, native.shipments?.[0]?.shipmentId ?? 'me');
    expect(createApiClients).not.toHaveBeenCalled();
    expect(readVerifiedStoreCartContext).not.toHaveBeenCalled();
    expect(client.updateBasket).not.toHaveBeenCalled();
});
