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

/** @sfdc-extension-file SFDC_EXT_BOPIS */
import { beforeEach, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { createApiClients } from '@/lib/api-clients.server';
import { preparePickupDestination } from './pickup-destination.server';
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@/extensions/bopis/lib/store-utils', () => ({ orderAddressFromStoreAddress: (store: object) => store }));
const getStores = vi.fn();
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createApiClients).mockReturnValue({ shopperStores: { getStores } } as never);
});
it('leaves native pickup-address validation to Commerce for countries without postcodes', async () => {
    getStores.mockResolvedValue({
        data: { data: [{ id: 'hk', address1: '1 Store Road', city: 'Hong Kong', countryCode: 'HK' }] },
    });
    const signal = new AbortController().signal;
    const destination = await preparePickupDestination(new RouterContextProvider(), {
        basket: { basketId: 'owned', shipments: [{ shipmentId: 'me' }] },
        storeId: 'hk',
        shipmentId: 'me',
        shippingMethodId: 'pickup',
        signal,
    });
    expect(destination.shippingAddress).toMatchObject({ countryCode: 'HK' });
    expect(getStores).toHaveBeenCalledWith(expect.objectContaining({ signal }));
});
it('still rejects a browser-supplied inventory that disagrees with the native store', async () => {
    getStores.mockResolvedValue({ data: { data: [{ id: 'store', inventoryId: 'actual' }] } });
    await expect(
        preparePickupDestination(new RouterContextProvider(), {
            basket: { basketId: 'owned', shipments: [{ shipmentId: 'me' }] },
            storeId: 'store',
            inventoryId: 'foreign',
            shipmentId: 'me',
            shippingMethodId: 'pickup',
        })
    ).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
});
