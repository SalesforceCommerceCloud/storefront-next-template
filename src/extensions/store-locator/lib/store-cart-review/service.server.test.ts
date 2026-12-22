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
import { beforeEach, it, expect, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { getBasket, basketMetadataContext } from '@/middlewares/basket.server';
import { getAuth } from '@/middlewares/auth.server';
import { createApiClients } from '@/lib/api-clients.server';
import { readVerifiedStoreCartContext } from '@/extensions/store-locator/lib/store-selection.server';
import { assessCurrentStoreCart } from './service.server';
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@/middlewares/basket.server', async (original) => ({
    ...(await original<typeof import('@/middlewares/basket.server')>()),
    getBasket: vi.fn(),
}));
vi.mock('@/extensions/store-locator/lib/store-selection.server', () => ({ readVerifiedStoreCartContext: vi.fn() }));
const basketRead = vi.fn(),
    stockRead = vi.fn();
function context() {
    const value = new RouterContextProvider();
    value.set(basketMetadataContext, { lookupBasketId: undefined } as never);
    return value;
}
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuth).mockReturnValue({ usid: 'session', customerId: 'shopper', userType: 'guest' } as ReturnType<
        typeof getAuth
    >);
    vi.mocked(getBasket).mockResolvedValue({ current: { basketId: 'active' }, snapshot: null } as unknown as Awaited<
        ReturnType<typeof getBasket>
    >);
    vi.mocked(readVerifiedStoreCartContext).mockResolvedValue({
        shoppingContext: {
            siteId: 'site',
            preparingStoreId: 'B',
            inventoryId: 'stock-B',
            fulfillmentMode: 'pickup',
            contextRevision: 'c1',
            selectionOrigin: 'explicit',
            committedAt: 'time',
        },
        store: { id: 'B', inventoryId: 'stock-B' },
        nativeContext: { assignmentQualifiers: { store: 'B' } },
    });
    basketRead.mockResolvedValue({
        data: {
            basketId: 'active',
            currency: 'GBP',
            customerInfo: { customerId: 'shopper', email: 'private@example.test' },
            billingAddress: { address1: 'Private street' },
            productItems: [{ itemId: 'item', productId: 'papaya', quantity: 1, inventoryId: 'stock-A' }],
        },
    });
    stockRead.mockResolvedValue({
        data: { data: [{ id: 'papaya', inventories: [{ id: 'stock-B', stockLevel: 0, ats: 0, orderable: false }] }] },
    });
    vi.mocked(createApiClients).mockReturnValue({
        shopperBasketsV2: { getBasket: basketRead },
        shopperAvailability: { getAvailability: stockRead },
    } as unknown as ReturnType<typeof createApiClients>);
});
it('assesses the existing shopper/basket without hydration, creation, currency writes or exposing private data', async () => {
    const result = await assessCurrentStoreCart(context());
    expect(result.inventoryReady).toBe(false);
    expect(result.lines[0].status).toBe('unavailable');
    expect(getBasket).toHaveBeenCalledWith(expect.anything(), { ensureBasket: false });
    expect(basketRead).toHaveBeenCalledTimes(2);
    expect(vi.mocked(createApiClients).mock.calls.every(([, options]) => options?.readCache === 'bypass')).toBe(true);
    expect(readVerifiedStoreCartContext).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(result)).not.toMatch(/private@example|Private street|customerInfo/);
});
it('does not create a basket when the shopper has none', async () => {
    vi.mocked(getBasket).mockResolvedValue({ current: null, snapshot: null } as unknown as Awaited<
        ReturnType<typeof getBasket>
    >);
    await expect(assessCurrentStoreCart(context())).rejects.toThrow('STORE_CART_NO_BASKET');
    expect(basketRead).not.toHaveBeenCalled();
});
it('rejects retained baskets owned by another identity', async () => {
    basketRead.mockResolvedValue({ data: { basketId: 'active', customerInfo: { customerId: 'someone-else' } } });
    await expect(assessCurrentStoreCart(context())).rejects.toThrow('STORE_CART_UNVERIFIED');
    expect(stockRead).not.toHaveBeenCalled();
});

it.each([false, true])('assesses only the CCT guest owned basket (foreign=%s)', async (foreign) => {
    const usid = '00000000-0000-4000-8000-000000000001';
    vi.mocked(getAuth).mockReturnValue({ authMode: 'client-context-token', usid, userType: 'guest' } as never);
    const value = (await basketRead()).data;
    basketRead.mockResolvedValue({
        data: { ...value, customerInfo: { customerId: foreign ? 'other' : usid.replaceAll('-', '') } },
    });
    vi.mocked(createApiClients).mockReturnValue({
        auth: { normalizeUUID: (id: string) => id.replaceAll('-', '') },
        shopperBasketsV2: { getBasket: basketRead },
        shopperAvailability: { getAvailability: stockRead },
    } as never);
    if (foreign)
        await expect(assessCurrentStoreCart(context())).rejects.toMatchObject({ code: 'STORE_CART_UNVERIFIED' });
    else await expect(assessCurrentStoreCart(context())).resolves.toMatchObject({ inventoryReady: false });
});

it('rejects auth-mode changes even when the basket owner and USID stay the same', async () => {
    const usid = '00000000-0000-4000-8000-000000000001',
        owner = usid.replaceAll('-', '');
    const clients = createApiClients(context());
    vi.mocked(createApiClients).mockReturnValue({
        ...clients,
        auth: { normalizeUUID: (id: string) => id.replaceAll('-', '') },
    } as never);
    vi.mocked(getAuth).mockReturnValue({ authMode: 'client-context-token', usid, userType: 'guest' } as never);
    basketRead.mockResolvedValue({ data: { ...(await basketRead()).data, customerInfo: { customerId: owner } } });
    const response = await stockRead();
    stockRead.mockImplementationOnce(() => {
        vi.mocked(getAuth).mockReturnValue({ customerId: owner, usid, userType: 'guest' } as never);
        return Promise.resolve(response);
    });
    await expect(assessCurrentStoreCart(context())).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
});

it('shares overlapping reads only inside a single request and refreshes later boundaries', async () => {
    const ctx = context();
    const a = assessCurrentStoreCart(ctx);
    const b = assessCurrentStoreCart(ctx);
    expect(a).toBe(b);
    await Promise.all([a, b]);
    expect(stockRead).toHaveBeenCalledOnce();
    await assessCurrentStoreCart(ctx);
    expect(stockRead).toHaveBeenCalledTimes(2);
    await assessCurrentStoreCart(context());
    expect(stockRead).toHaveBeenCalledTimes(3);
});

it('cancels native context, basket and inventory reads with the requesting consumer', async () => {
    const ctx = context();
    const { signal } = new AbortController();
    await assessCurrentStoreCart(ctx, signal);
    expect(readVerifiedStoreCartContext).toHaveBeenCalledWith(ctx, signal);
    expect(basketRead).toHaveBeenCalledWith(expect.objectContaining({ signal }));
    expect(stockRead).toHaveBeenCalledWith(expect.objectContaining({ signal }));
});
