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

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { loggerContext } from '@/lib/logger.server';
import { applyFulfillmentAssignments } from './fulfillment-change.server';
import { applyBasketAssignments, reconcileBasketBonusAssignments } from '@/lib/cart/store-cart/assignments.server';
import { createApiClients } from '@/lib/api-clients.server';
import { getAuth } from '@/middlewares/auth.server';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { assertAssignedBasketStock } from '@/lib/cart/assigned-inventory.server';
import { assertLocalBasketStock } from '@/lib/cart/local-inventory.server';
vi.mock('@/lib/cart/store-cart/assignments.server', () => ({
    applyBasketAssignments: vi.fn(),
    reconcileBasketBonusAssignments: vi.fn(),
    assertBasketAssignmentPlan: vi.fn(),
}));
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<object>()),
    getConfig: vi.fn(),
}));
vi.mock('@/lib/cart/assigned-inventory.server', () => ({ assertAssignedBasketStock: vi.fn() }));
vi.mock('@/lib/cart/local-inventory.server', () => ({ assertLocalBasketStock: vi.fn() }));
const read = vi.fn();
const basket = {
    basketId: 'own',
    customerInfo: { customerId: 'shopper', email: 'qa@example.test' },
    shipments: [{ shipmentId: 'me' }, { shipmentId: 'pickup', c_fromStoreId: 'A' }],
    productItems: [{ itemId: 'one', productId: 'sku', quantity: 2, shipmentId: 'pickup', inventoryId: 'stock-A' }],
};
const input = () => ({
    basket: structuredClone(basket),
    destinations: [{ shipmentId: 'me' }],
    assignments: [{ itemId: 'one', productId: 'sku', quantity: 2, shipmentId: 'me' }],
});
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuth).mockReturnValue({ customerId: 'shopper', usid: 'session', userType: 'guest' } as never);
    vi.mocked(getConfig).mockReturnValue({
        features: { localInventory: { enabled: true } },
        pages: { cart: { allowMixedFulfillment: true } },
    } as never);
    vi.mocked(createApiClients).mockReturnValue({
        shopperBasketsV2: { getBasket: read },
        shopperProducts: {
            getProducts: vi.fn().mockResolvedValue({ data: { data: [{ id: 'sku', inventory: { id: 'site' } }] } }),
        },
    } as never);
    read.mockResolvedValue({ data: basket });
});
describe('shared template fulfillment boundary', () => {
    it('resolves native site inventory in stock projection and uses native execution', async () => {
        const context = new RouterContextProvider();
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        context.set(loggerContext, logger);
        await applyFulfillmentAssignments(context, input());
        expect(applyBasketAssignments).toHaveBeenCalledWith(expect.objectContaining({ logger }));
        expect(assertLocalBasketStock).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            [expect.objectContaining({ inventoryId: 'site', shipmentId: 'me' })],
            { readCache: 'bypass' },
            expect.objectContaining({ shipments: basket.shipments })
        );
        expect(applyBasketAssignments).toHaveBeenCalledOnce();
    });
    it('checks aggregate assigned stock when local inventory is disabled', async () => {
        vi.mocked(getConfig).mockReturnValue({
            features: { localInventory: { enabled: false } },
            pages: { cart: { allowMixedFulfillment: true } },
        } as never);
        vi.mocked(assertAssignedBasketStock).mockRejectedValueOnce(new Error('insufficient-aggregate-stock'));
        await expect(applyFulfillmentAssignments(new RouterContextProvider(), input())).rejects.toThrow(
            'insufficient-aggregate-stock'
        );
        expect(assertAssignedBasketStock).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            undefined,
            [expect.objectContaining({ inventoryId: 'site' })],
            { readCache: 'bypass' },
            expect.objectContaining({ shipments: basket.shipments })
        );
        expect(applyBasketAssignments).not.toHaveBeenCalled();
    });
    it.each(['shopper', 'foreign'])('uses the authenticated CCT identity for basket owner %s', async (owner) => {
        vi.mocked(getAuth).mockReturnValue({
            authMode: 'client-context-token',
            usid: 'signed-session',
            userType: 'guest',
        } as never);
        const normalizeUUID = vi.fn(() => 'shopper');
        const configured = createApiClients(new RouterContextProvider());
        vi.mocked(createApiClients).mockReturnValue({ ...configured, auth: { normalizeUUID } } as never);
        const value = input();
        value.basket.customerInfo.customerId = owner;
        if (owner === 'foreign') {
            await expect(applyFulfillmentAssignments(new RouterContextProvider(), value)).rejects.toThrow();
            expect(applyBasketAssignments).not.toHaveBeenCalled();
            expect(assertLocalBasketStock).not.toHaveBeenCalled();
        } else {
            await applyFulfillmentAssignments(new RouterContextProvider(), value);
            const executor = vi.mocked(applyBasketAssignments).mock.calls[0][0];
            await expect(executor.readBasket()).resolves.toMatchObject({ customerInfo: { customerId: 'shopper' } });
            vi.mocked(getAuth).mockReturnValue({
                authMode: 'client-context-token',
                usid: 'other-session',
                userType: 'guest',
            } as never);
            await expect(executor.readBasket()).rejects.toThrow();
        }
        expect(normalizeUUID).toHaveBeenCalledWith('signed-session');
    });
    it('rejects a foreign basket before stock or native writes', async () => {
        const value = input();
        value.basket.customerInfo.customerId = 'foreign';
        await expect(applyFulfillmentAssignments(new RouterContextProvider(), value)).rejects.toThrow();
        expect(applyBasketAssignments).not.toHaveBeenCalled();
        expect(assertLocalBasketStock).not.toHaveBeenCalled();
    });
    it('calls the qualification guard on every executor read and rejects identity drift', async () => {
        const verifyState = vi.fn().mockResolvedValue(structuredClone(basket));
        await applyFulfillmentAssignments(new RouterContextProvider(), { ...input(), readVerifiedBasket: verifyState });
        const args = vi.mocked(applyBasketAssignments).mock.calls[0][0];
        await args.readBasket();
        expect(verifyState).toHaveBeenCalledOnce();
        vi.mocked(getAuth).mockReturnValue({ customerId: 'other', usid: 'session', userType: 'registered' } as never);
        await expect(args.readBasket()).rejects.toThrow();
    });
    it('rejects a newly introduced mix before creating target groups', async () => {
        vi.mocked(getConfig).mockReturnValue({ pages: { cart: { allowMixedFulfillment: false } } } as never);
        const value = input();
        value.basket.productItems.push({
            itemId: 'two',
            productId: 'sku2',
            quantity: 1,
            shipmentId: 'pickup',
            inventoryId: 'stock-A',
        });
        await expect(applyFulfillmentAssignments(new RouterContextProvider(), value)).rejects.toBeInstanceOf(Response);
        expect(applyBasketAssignments).not.toHaveBeenCalled();
    });
});

it('checks the complete whole-basket destination including gifts before collection-to-delivery writes', async () => {
    vi.mocked(getConfig).mockReturnValue({
        features: { localInventory: { enabled: true } },
        pages: { cart: { allowMixedFulfillment: false } },
    } as never);
    const original = {
        ...structuredClone(basket),
        productItems: [
            ...structuredClone(basket.productItems),
            {
                itemId: 'gift',
                productId: 'bonus',
                quantity: 1,
                inventoryId: 'stock-A',
                shipmentId: 'pickup',
                bonusProductLineItem: true,
            },
        ],
    };
    const calculated = {
        ...structuredClone(original),
        productItems: original.productItems.map((item) => ({ ...item, shipmentId: 'me' })),
    };
    vi.mocked(applyBasketAssignments).mockResolvedValue({ basket: calculated, calculation: 'verified' });
    vi.mocked(reconcileBasketBonusAssignments).mockResolvedValue({ basket: calculated, calculation: 'verified' });
    const context = new RouterContextProvider();
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    context.set(loggerContext, logger);
    await expect(
        applyFulfillmentAssignments(context, {
            basket: original,
            destinations: [{ shipmentId: 'me' }],
            assignments: [{ itemId: 'one', productId: 'sku', quantity: 2, shipmentId: 'me', inventoryId: 'stock-B' }],
            allowUnavailable: true,
            bonusDestination: { shipmentId: 'me', inventoryId: 'stock-B' },
        })
    ).resolves.toMatchObject({ calculation: 'verified' });
    expect(reconcileBasketBonusAssignments).toHaveBeenCalledWith(
        expect.objectContaining({ destination: { shipmentId: 'me', inventoryId: 'stock-B' }, logger })
    );
});

it('reuses a freshly verified basket without a second native read and still rejects foreign state', async () => {
    const verified = vi.fn().mockResolvedValue(structuredClone(basket));
    vi.mocked(applyBasketAssignments).mockImplementationOnce(async (options) => {
        await options.readBasket();
        return { basket: structuredClone(basket) } as never;
    });
    await applyFulfillmentAssignments(new RouterContextProvider(), { ...input(), readVerifiedBasket: verified });
    expect(verified).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    verified.mockResolvedValue({ ...basket, customerInfo: { customerId: 'foreign' } });
    vi.mocked(applyBasketAssignments).mockImplementationOnce(async (options) => {
        await options.readBasket();
        return { basket: structuredClone(basket) } as never;
    });
    await expect(
        applyFulfillmentAssignments(new RouterContextProvider(), {
            ...input(),
            readVerifiedBasket: verified,
        })
    ).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
});

it('passes cancellation to assigned-inventory preflight before native writes', async () => {
    const signal = new AbortController().signal;
    vi.mocked(getConfig).mockReturnValue({
        features: { localInventory: { enabled: false } },
        pages: { cart: { allowMixedFulfillment: true } },
    } as never);
    await applyFulfillmentAssignments(new RouterContextProvider(), { ...input(), signal });
    expect(assertAssignedBasketStock).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        undefined,
        expect.anything(),
        { readCache: 'bypass', signal },
        expect.anything()
    );
});
