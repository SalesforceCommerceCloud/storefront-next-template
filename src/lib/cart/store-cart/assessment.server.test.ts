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
// @vitest-environment node
import { it, expect, vi } from 'vitest';
import {
    readNativeStoreCartState,
    readStoreCartAssessment,
    createStoreCartAssessmentReader,
    type StoreCartSnapshot,
} from '@/lib/cart/store-cart/assessment.server';
import { type Clients, ApiError } from '@/scapi';
function setup(count = 1) {
    const state: StoreCartSnapshot = {
        basket: {
            basketId: 'basket',
            lastModified: 'v1',
            currency: 'GBP',
            productItems: Array.from({ length: count }, (_, i) => ({
                itemId: `l-${i}`,
                productId: `p-${i}`,
                quantity: 1,
                inventoryId: 'B',
            })),
        },
        selection: {
            siteId: 'site',
            storeId: 'store-B',
            inventoryId: 'B',
            fulfillmentMode: 'pickup',
            contextRevision: 'c1',
        },
        identity: 'server-only-identity',
        nativeContext: { assignmentQualifiers: { store: 'B' } },
    };
    const getAvailability = vi.fn((request: { params: { query: { productIds: string[] } } }) =>
        Promise.resolve({
            data: {
                data: request.params.query.productIds.map((id) => ({
                    id,
                    inventories: [{ id: 'B', stockLevel: 10, ats: 10, orderable: true }],
                })),
            },
        })
    );
    const availability = { getAvailability } as unknown as Clients['shopperAvailability'];
    const readSnapshot = vi.fn(() => Promise.resolve(state));
    return { state, availability, readSnapshot, getAvailability };
}

function readbackFixture() {
    const identity = { siteId: 'site', customerId: 'customer', usid: 'session', userType: 'registered' };
    const state = {
        nativeContext: { assignmentQualifiers: { store: 'B' }, customerGroupIds: ['private-group'] },
        basket: {
            basketId: 'active',
            customerInfo: { customerId: 'customer' },
            lastModified: 'v1',
            productItems: [{ itemId: 'line', productId: 'sku', quantity: 1, inventoryId: 'inventory-a' }],
        },
    };
    const getShopperContext = vi.fn(() => Promise.resolve({ data: state.nativeContext }));
    const getCustomerBaskets = vi.fn(() => Promise.resolve({ data: { baskets: [{ basketId: 'active' }] } }));
    const getBasket = vi.fn(() => Promise.resolve({ data: state.basket }));
    const clients = {
        shopperContext: { getShopperContext },
        shopperCustomers: { getCustomerBaskets },
        shopperBasketsV2: { getBasket },
    } as unknown as Clients;
    return {
        state,
        identity,
        clients,
        getShopperContext,
        getCustomerBaskets,
        getBasket,
        basketId: 'active' as string | undefined,
        readIdentity: () => identity,
        logger: { info: vi.fn(), warn: vi.fn() },
    };
}
it('reads the actual mixed context/basket state without manufacturing switch completion', async () => {
    const f = readbackFixture();
    const result = await readNativeStoreCartState(f);
    expect(result.nativeContext?.assignmentQualifiers?.store).toBe('B');
    expect(result.basket?.productItems?.[0].inventoryId).toBe('inventory-a');
    expect(result.version).toMatch(/^[a-f0-9]{64}$/);
    expect(result).not.toHaveProperty('status', 'completed');
    expect(result).not.toHaveProperty('calculation', 'verified');
    expect(f.getShopperContext).toHaveBeenCalledOnce();
    expect(f.getBasket).toHaveBeenCalledOnce();
});
it('rejects identity changes during the observation', async () => {
    const f = readbackFixture();
    f.getBasket.mockImplementation(() => {
        f.identity.usid = 'other-session';
        return Promise.resolve({ data: f.state.basket });
    });
    await expect(readNativeStoreCartState(f)).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
});
it('recognizes only the native missing-context problem across separately built SDK entries', async () => {
    const f = readbackFixture();
    const problem = Object.assign(new Error('Native context missing'), {
        name: 'ApiError',
        status: 404,
        body: {
            type: 'https://api.commercecloud.salesforce.com/documentation/error/v1/errors/shopper-context-not-found',
        },
    });
    expect(problem).not.toBeInstanceOf(ApiError);
    f.getShopperContext.mockRejectedValue(problem);
    await expect(readNativeStoreCartState(f)).resolves.toMatchObject({ nativeContext: null });
    f.getShopperContext.mockRejectedValue(Object.assign(new Error('Unknown 404'), { name: 'ApiError', status: 404 }));
    await expect(readNativeStoreCartState(f)).rejects.toThrow('Unknown 404');
});
it('reports missing native context without creating it or creating a basket', async () => {
    const f = readbackFixture();
    f.getShopperContext.mockRejectedValue(
        new ApiError({
            status: 404,
            statusText: 'Not Found',
            headers: new Headers(),
            body: {
                type: 'https://api.commercecloud.salesforce.com/documentation/error/v1/errors/shopper-context-not-found',
                title: 'Missing context',
                detail: 'No context exists',
            },
            rawBody: '',
            url: 'https://api.example.test/context',
            method: 'GET',
        })
    );
    f.getCustomerBaskets.mockResolvedValue({ data: { baskets: [] } });
    f.basketId = undefined;
    const result = await readNativeStoreCartState(f);
    expect(result.nativeContext).toBeNull();
    expect(result.basket).toBeNull();
    expect(f.getBasket).not.toHaveBeenCalled();
});
it('does not interpret configuration404 as missing shopper context', async () => {
    const f = readbackFixture();
    f.getShopperContext.mockRejectedValue(
        new ApiError({
            status: 404,
            statusText: 'Not Found',
            headers: new Headers(),
            body: {
                type: 'https://api.example.test/organization-not-found',
                title: 'Missing organization',
                detail: 'Invalid organization',
            },
            rawBody: '',
            url: 'https://api.example.test/context',
            method: 'GET',
        })
    );
    await expect(readNativeStoreCartState(f)).rejects.toMatchObject({ status: 404 });
    expect(f.getCustomerBaskets).toHaveBeenCalledOnce();
    expect(f.getBasket).not.toHaveBeenCalled();
});
it('reads the session-selected owned basket even when other regular baskets exist', async () => {
    const f = readbackFixture();
    f.getCustomerBaskets.mockResolvedValue({ data: { baskets: [{ basketId: 'other' }, { basketId: 'active' }] } });
    await expect(readNativeStoreCartState(f)).resolves.toMatchObject({ basket: { basketId: 'active' } });
    expect(f.getBasket).toHaveBeenCalledExactlyOnceWith({
        params: { path: { basketId: 'active' } },
        signal: undefined,
    });
});
it.each(['foreign', undefined])('does not read an unowned or implicitly selected basket: %s', async (basketId) => {
    const f = readbackFixture();
    await expect(readNativeStoreCartState({ ...f, basketId })).rejects.toMatchObject({
        code: 'STORE_CART_STALE',
        status: 409,
    });
    expect(f.getBasket).not.toHaveBeenCalled();
});
it('rejects foreign basket ownership after readback', async () => {
    const f = readbackFixture();
    f.state.basket.customerInfo.customerId = 'another-customer';
    await expect(readNativeStoreCartState(f)).rejects.toMatchObject({ code: 'STORE_CART_UNVERIFIED', status: 422 });
});
it('forwards cancellation to every native read', async () => {
    const f = readbackFixture();
    const { signal } = new AbortController();
    await readNativeStoreCartState({ ...f, signal });
    for (const read of [f.getShopperContext, f.getCustomerBaskets, f.getBasket])
        expect(read).toHaveBeenCalledWith(expect.objectContaining({ signal }));
});
it('requires a complete server identity and respects cancellation before native reads', async () => {
    const f = readbackFixture();
    const abort = new AbortController();
    abort.abort();
    await expect(readNativeStoreCartState({ ...f, signal: abort.signal })).rejects.toBeDefined();
    f.identity.siteId = '';
    await expect(readNativeStoreCartState(f)).rejects.toMatchObject({ code: 'STORE_CART_UNVERIFIED' });
    expect(f.getShopperContext).not.toHaveBeenCalled();
});
it.each([30, 80])('uses native bounded batches for %i lines without any basket/context write client', async (count) => {
    const f = setup(count);
    const result = await readStoreCartAssessment({ ...f, clock: () => 100 });
    expect(result.inventoryReady).toBe(true);
    expect(result.observedAt).toBe(100);
    expect(result.assessmentId).toMatch(/^[a-f0-9]{64}$/);
    expect(f.getAvailability.mock.calls.every(([request]) => request.params.query.productIds.length <= 24)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('server-only-identity');
    expect(f.readSnapshot).toHaveBeenCalledTimes(2);
});
it.each([
    'basket',
    'store',
    'identity',
    'native-context',
])('rejects %s changes during stock reads even when a provider mutates its original object', async (change) => {
    const f = setup();
    f.readSnapshot.mockImplementation(() => {
        if (f.readSnapshot.mock.calls.length === 2) {
            if (change === 'basket') Object.assign(f.state.basket, { lastModified: 'v2' });
            if (change === 'store') f.state.selection.contextRevision = 'c2';
            if (change === 'identity') f.state.identity = 'another-shopper';
            if (change === 'native-context') f.state.nativeContext = { sourceCode: 'changed' };
        }
        return Promise.resolve(f.state);
    });
    await expect(readStoreCartAssessment(f)).rejects.toThrow('STORE_CART_STALE');
});
it('propagates inventory failure without converting it into sold-out data', async () => {
    const f = setup();
    f.getAvailability.mockRejectedValue(new Error('upstream unavailable'));
    await expect(readStoreCartAssessment(f)).rejects.toThrow('upstream unavailable');
});
it('aborts without publishing data after a cancelled availability request', async () => {
    const f = setup();
    const controller = new AbortController();
    f.getAvailability.mockImplementation(() => {
        controller.abort();
        return Promise.resolve({ data: { data: [] } });
    });
    await expect(readStoreCartAssessment({ ...f, signal: controller.signal })).rejects.toThrow();
});
it('never accepts a temporary basket as the active cart', async () => {
    const f = setup();
    f.state.basket.temporaryBasket = true;
    await expect(readStoreCartAssessment(f)).rejects.toThrow('STORE_CART_UNVERIFIED');
    expect(f.getAvailability).not.toHaveBeenCalled();
});

it('changes the assessment identity when observed stock changes without a basket/context edit', async () => {
    const f = setup();
    const before = await readStoreCartAssessment(f);
    f.getAvailability.mockResolvedValue({
        data: { data: [{ id: 'p-0', inventories: [{ id: 'B', stockLevel: 9, ats: 9, orderable: true }] }] },
    });
    const after = await readStoreCartAssessment(f);
    expect(after.assessmentId).not.toBe(before.assessmentId);
    expect(after.lines[0].availableQuantity).toBe(9);
});

it.each([1, 30, 80])('requests ingredient stock in batches and retains review identity for %i roots', async (count) => {
    const f = setup(count);
    const items = f.state.basket.productItems ?? [];
    items[0] = {
        ...items[0],
        bundledProductItems: [{ itemId: 'child', productId: 'ingredient', quantity: 2 }],
    };
    f.state.basket.productItems = items;
    const result = await readStoreCartAssessment(f);
    const requested = f.getAvailability.mock.calls.flatMap(([request]) => request.params.query.productIds);
    expect(requested.sort()).toEqual(
        [...Array.from({ length: count }, (_, index) => `p-${index}`), 'ingredient'].sort()
    );
    expect(f.getAvailability.mock.calls.every(([request]) => request.params.query.productIds.length <= 24)).toBe(true);
    expect(result.lines).toHaveLength(count);
    expect(result.lines[0].components?.[0].quantity).toBe(2);
});

it('starts customer-basket discovery while the independent context read is pending', async () => {
    const f = readbackFixture();
    let release!: () => void;
    const contextReady = new Promise<void>((resolve) => {
        release = resolve;
    });
    f.getShopperContext.mockImplementation(async () => {
        await contextReady;
        return { data: f.state.nativeContext };
    });
    const pending = readNativeStoreCartState(f);
    expect(f.getCustomerBaskets).toHaveBeenCalledOnce();
    expect(f.getBasket).not.toHaveBeenCalled();
    release();
    await expect(pending).resolves.toMatchObject({ basket: { basketId: 'active' } });
    expect(f.getShopperContext).toHaveBeenCalledOnce();
    expect(f.getBasket).toHaveBeenCalledOnce();
});

it('coalesces overlapping request-phase reads but never reuses a settled assessment at a later boundary', async () => {
    const f = setup();
    const reader = createStoreCartAssessmentReader(f);
    const first = reader();
    const overlapping = reader();
    expect(overlapping).toBe(first);
    await Promise.all([first, overlapping]);
    expect(f.getAvailability).toHaveBeenCalledTimes(1);
    const line = f.state.basket.productItems?.[0];
    if (!line) throw new Error('Missing assessment line');
    // A write starts only after the previous read phase settled; the next call must read again.
    line.quantity = 2;
    const next = await reader();
    expect(next.lines[0].quantity).toBe(2);
    expect(f.getAvailability).toHaveBeenCalledTimes(2);
});
it('keeps independent cancellation scopes separate and discards failed reads', async () => {
    const f = setup();
    const reader = createStoreCartAssessmentReader(f);
    const cancelled = new AbortController();
    const active = new AbortController();
    const a = reader(cancelled.signal);
    const b = reader(active.signal);
    expect(a).not.toBe(b);
    cancelled.abort();
    await expect(a).rejects.toMatchObject({ name: 'AbortError' });
    await expect(b).resolves.toMatchObject({ basketId: 'basket' });
    await expect(reader(active.signal)).resolves.toMatchObject({ basketId: 'basket' });
    expect(f.getAvailability).toHaveBeenCalledTimes(2);
});

it('canonical fingerprints ignore object key order but preserve object and array identity', async () => {
    const f = setup();
    f.state.nativeContext = { z: { b: 2, a: 1 }, a: [1, 2] };
    const before = await readStoreCartAssessment(f);
    f.state.nativeContext = { a: [1, 2], z: { a: 1, b: 2 } };
    const reordered = await readStoreCartAssessment(f);
    expect(reordered.assessmentId).toBe(before.assessmentId);
    f.state.nativeContext = {
        a: [1, 2],
        z: [
            ['a', 1],
            ['b', 2],
        ],
    };
    expect((await readStoreCartAssessment(f)).assessmentId).not.toBe(before.assessmentId);
});
it('passes the cancellation signal to snapshot and inventory requests', async () => {
    const f = setup();
    const { signal } = new AbortController();
    await readStoreCartAssessment({ ...f, signal });
    expect(f.readSnapshot).toHaveBeenNthCalledWith(1, signal);
    expect(f.readSnapshot).toHaveBeenNthCalledWith(2, signal);
    expect(f.getAvailability).toHaveBeenCalledWith(expect.objectContaining({ signal }));
});
it('reports malformed basket content as non-retryable bad data before inventory reads', async () => {
    const f = setup();
    const line = f.state.basket.productItems?.[0];
    if (!line) throw new Error('Missing assessment line');
    line.quantity = 0;
    await expect(readStoreCartAssessment(f)).rejects.toMatchObject({ status: 422 });
    expect(f.getAvailability).not.toHaveBeenCalled();
});
it('checks bonus stock even though native gifts are excluded from purchased-content fingerprints', async () => {
    const f = setup();
    const line = f.state.basket.productItems?.[0];
    if (!line) throw new Error('Missing assessment line');
    line.bonusProductLineItem = true;
    f.getAvailability.mockResolvedValue({ data: { data: [] } });
    await expect(readStoreCartAssessment(f)).resolves.toMatchObject({
        inventoryReady: false,
        lines: [{ status: 'unavailable' }],
    });
});

it('rejects an already-aborted reader as a Promise without starting native reads', async () => {
    const f = setup();
    const reader = createStoreCartAssessmentReader(f);
    const controller = new AbortController();
    const reason = new Error('request cancelled');
    controller.abort(reason);
    let result: ReturnType<typeof reader> | undefined;
    expect(() => {
        result = reader(controller.signal);
    }).not.toThrow();
    await expect(result).rejects.toBe(reason);
    expect(f.readSnapshot).not.toHaveBeenCalled();
    expect(f.getAvailability).not.toHaveBeenCalled();
});

it('audits read outcomes without exposing basket contents or raw shopper identifiers', async () => {
    const f = readbackFixture();
    await readNativeStoreCartState(f);
    expect(f.logger.info).toHaveBeenCalledWith(
        'Store cart read',
        expect.objectContaining({
            action: 'store-cart.read',
            actor: expect.stringMatching(/^[a-f0-9]{64}$/),
            target: expect.stringMatching(/^[a-f0-9]{64}$/),
            outcome: 'success',
            timestamp: expect.any(String),
        })
    );
    const logged = JSON.stringify(f.logger.info.mock.calls);
    for (const secret of ['private-group', 'customerId', 'productItems', 'nativeContext'])
        expect(logged).not.toContain(secret);
    f.getCustomerBaskets.mockResolvedValue({ data: { baskets: [] } });
    await expect(readNativeStoreCartState(f)).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
    expect(f.logger.warn).toHaveBeenCalledWith(
        'Store cart read',
        expect.objectContaining({ outcome: 'failure', code: 'STORE_CART_STALE' })
    );
});
