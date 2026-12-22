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

import { describe, test, expect, vi, beforeEach } from 'vitest';
import { action } from './action.cart-item-add';
import { getBasket, updateBasketResource } from '@/middlewares/basket.server';
import { createApiClients } from '@/lib/api-clients.server';
import { mockConfig } from '@/test-utils/config';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { selectedStoreContext } from '@/extensions/store-locator/middlewares/selected-store.server';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

vi.mock('@/middlewares/basket.server');

const { createContext: reactCreateContext, actualReactRouter } = vi.hoisted(() => {
    // oxlint-disable-next-line @typescript-eslint/no-require-imports
    const React = require('react');
    // oxlint-disable-next-line @typescript-eslint/no-require-imports
    const reactRouter = require('react-router');
    return { createContext: React.createContext, actualReactRouter: reactRouter };
});

vi.mock('@/lib/api-clients.server');
vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(),
}));
vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: () => ({ t: (key: string) => key }),
}));
// @sfdc-extension-block-start SFDC_EXT_BOPIS
vi.mock('@/extensions/bopis/lib/api/shipment.server', () => ({
    findOrCreatePickupShipment: vi.fn(() => Promise.resolve({ shipmentId: 'pickup-shipment-1' })),
}));
vi.mock('@/extensions/bopis/lib/api/stores.server', () => ({
    getStoreInventoryId: vi.fn((_context: unknown, storeId: string) =>
        Promise.resolve(storeId === 'store-A' ? 'inv-A' : undefined)
    ),
}));
// @sfdc-extension-block-end SFDC_EXT_BOPIS
vi.mock('react-router', () => {
    return {
        ...actualReactRouter,
        createContext: reactCreateContext,
    };
});
vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => ({
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
    })),
}));

import { createFormDataRequest } from '@/test-utils/request-helpers';
import {
    createActionArgs,
    // Both ordinary and BOPIS quantity validation use this assertion.
    expectStatus,
} from '@/lib/test-utils';
import { resourceRoutes } from '@/route-paths';

describe('action.cart-item-add', () => {
    const emptyBasket = { basketId: 'test-basket-123', productItems: [] };
    const updatedBasket = {
        basketId: 'test-basket-123',
        productItems: [{ itemId: 'item-1', productId: 'p-1', quantity: 1 }],
    };

    const mockClients = {
        shopperProducts: { getProducts: vi.fn() },
        shopperBasketsV2: {
            addItemToBasket: vi.fn(),
        },
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockClients.shopperProducts.getProducts.mockResolvedValue({
            data: { data: [{ id: 'p-1', minOrderQuantity: 1, stepQuantity: 1 }] },
        });
        vi.mocked(getBasket).mockResolvedValue({ current: emptyBasket, snapshot: null } as any);
        vi.mocked(updateBasketResource).mockImplementation(() => {});
        vi.mocked(createApiClients).mockReturnValue(mockClients as any);
        vi.mocked(getConfig).mockReturnValue(mockConfig as any);
    });

    test('adds a regular item to the basket', async () => {
        mockClients.shopperBasketsV2.addItemToBasket.mockResolvedValue({ data: updatedBasket });

        const request = createFormDataRequest(`http://localhost${resourceRoutes.cartItemAdd}`, 'POST', {
            productItem: JSON.stringify({ productId: 'p-1', quantity: 1 }),
        });

        const result = await action(createActionArgs(request, {} as any, { pattern: resourceRoutes.cartItemAdd }));

        expect(result.data.success).toBe(true);
        expect(mockClients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledTimes(1);
    });

    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    test('uses ordinary shipping for committed delivery and ignores browser-submitted pickup metadata', async () => {
        vi.mocked(getConfig).mockReturnValue({
            ...mockConfig,
            features: {
                ...mockConfig.features,
                storeEntry: { enabled: true, policy: 'soft', fulfillmentModes: ['pickup', 'delivery'] },
            },
        });
        mockClients.shopperBasketsV2.addItemToBasket.mockResolvedValue({ data: updatedBasket });
        const context = {
            get: (key: unknown) =>
                key === selectedStoreContext
                    ? { id: 'store-A', inventoryId: 'inv-A', fulfillmentMode: 'delivery' }
                    : null,
        };
        const optionItems = [{ optionId: 'wrap', optionValueId: 'yes' }];
        const request = createFormDataRequest(`http://localhost${resourceRoutes.cartItemAdd}`, 'POST', {
            productItem: JSON.stringify({
                productId: 'variant-red-small',
                quantity: 2,
                optionItems,
                storeId: 'store-B',
                inventoryId: 'inv-B',
            }),
        });
        const result = await action(createActionArgs(request, context as any, { pattern: resourceRoutes.cartItemAdd }));
        expect(result.data.success).toBe(true);
        expect(mockClients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledExactlyOnceWith({
            params: { path: { basketId: 'test-basket-123' } },
            body: [{ productId: 'variant-red-small', quantity: 2, optionItems, shipmentId: 'me' }],
        });
    });
    test('keeps fractional store-entry intent subject to native quantity increments', async () => {
        vi.mocked(getConfig).mockReturnValue({
            ...mockConfig,
            features: {
                ...mockConfig.features,
                storeEntry: { enabled: true, policy: 'soft', fulfillmentModes: ['pickup', 'delivery'] },
            },
        });
        mockClients.shopperProducts.getProducts.mockResolvedValue({
            data: { data: [{ id: 'p-1', unit: 'lb', minOrderQuantity: 0.25, stepQuantity: 0.25 }] },
        });
        mockClients.shopperBasketsV2.addItemToBasket.mockResolvedValue({ data: updatedBasket });
        const context = {
            get: (key: unknown) =>
                key === selectedStoreContext
                    ? { id: 'store-A', inventoryId: 'inv-A', fulfillmentMode: 'delivery' }
                    : null,
        };
        const add = (quantity: number) =>
            action(
                createActionArgs(
                    createFormDataRequest(`http://localhost${resourceRoutes.cartItemAdd}`, 'POST', {
                        productItem: JSON.stringify({ productId: 'p-1', quantity }),
                    }),
                    context as any,
                    { pattern: resourceRoutes.cartItemAdd }
                )
            );
        const valid = await add(0.75);
        expect(valid.data.success).toBe(true);
        expect(mockClients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledWith(
            expect.objectContaining({ body: [expect.objectContaining({ quantity: 0.75 })] })
        );
        mockClients.shopperBasketsV2.addItemToBasket.mockClear();
        const invalid = await add(0.8);
        expectStatus(invalid, 400);
        expect(mockClients.shopperBasketsV2.addItemToBasket).not.toHaveBeenCalled();
    });
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    test('rejects pickup item from a different store than existing pickup items (BOPIS)', async () => {
        const basketWithPickup = {
            basketId: 'test-basket-123',
            productItems: [{ itemId: 'item-existing', productId: 'p-existing', shipmentId: 's-1', quantity: 1 }],
            shipments: [{ shipmentId: 's-1', c_fromStoreId: 'store-A' }],
        };
        vi.mocked(getBasket).mockResolvedValue({ current: basketWithPickup, snapshot: null } as any);

        const request = createFormDataRequest(`http://localhost${resourceRoutes.cartItemAdd}`, 'POST', {
            productItem: JSON.stringify({
                productId: 'p-1',
                quantity: 1,
                storeId: 'store-B',
                inventoryId: 'inv-B',
            }),
        });

        const result = await action(createActionArgs(request, {} as any, { pattern: resourceRoutes.cartItemAdd }));

        expectStatus(result, 409);
        expect(result.data.success).toBe(false);
        expect(result.data.error?.code).toBe('CONFLICT');
        expect(mockClients.shopperBasketsV2.addItemToBasket).not.toHaveBeenCalled();
    });

    test('allows pickup item from the same store as existing pickup items', async () => {
        const basketWithPickup = {
            basketId: 'test-basket-123',
            productItems: [{ itemId: 'item-existing', productId: 'p-existing', shipmentId: 's-1', quantity: 1 }],
            shipments: [{ shipmentId: 's-1', c_fromStoreId: 'store-A' }],
        };
        vi.mocked(getBasket).mockResolvedValue({ current: basketWithPickup, snapshot: null } as any);
        mockClients.shopperBasketsV2.addItemToBasket.mockResolvedValue({ data: updatedBasket });

        const request = createFormDataRequest(`http://localhost${resourceRoutes.cartItemAdd}`, 'POST', {
            productItem: JSON.stringify({
                productId: 'p-1',
                quantity: 1,
                storeId: 'store-A',
                inventoryId: 'inv-A',
            }),
        });

        const result = await action(createActionArgs(request, {} as any, { pattern: resourceRoutes.cartItemAdd }));

        expect(result.data.success).toBe(true);
        expect(mockClients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledTimes(1);
    });
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    test('preserves valid fractional amounts and rejects off-step requests before adding', async () => {
        mockClients.shopperProducts.getProducts.mockResolvedValue({
            data: { data: [{ id: 'p-1', unit: 'kg', minOrderQuantity: 0.1, stepQuantity: 0.1 }] },
        });
        mockClients.shopperBasketsV2.addItemToBasket.mockResolvedValue({ data: updatedBasket });
        const add = (quantity: number) =>
            action(
                createActionArgs(
                    createFormDataRequest(`http://localhost${resourceRoutes.cartItemAdd}`, 'POST', {
                        productItem: JSON.stringify({ productId: 'p-1', quantity }),
                    }),
                    {} as any,
                    { pattern: resourceRoutes.cartItemAdd }
                )
            );
        const valid = await add(0.5);
        expect(valid.data.success).toBe(true);
        expect(mockClients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledWith(
            expect.objectContaining({ body: [expect.objectContaining({ quantity: 0.5 })] })
        );
        mockClients.shopperBasketsV2.addItemToBasket.mockClear();
        const invalid = await add(0.55);
        expectStatus(invalid, 400);
        expect(mockClients.shopperBasketsV2.addItemToBasket).not.toHaveBeenCalled();
    });

    test('fails closed for a fractional request when native product rules cannot be loaded', async () => {
        mockClients.shopperProducts.getProducts.mockRejectedValue(new Error('unavailable'));
        const request = createFormDataRequest(`http://localhost${resourceRoutes.cartItemAdd}`, 'POST', {
            productItem: JSON.stringify({ productId: 'p-1', quantity: 0.5 }),
        });
        const result = await action(createActionArgs(request, {} as any, { pattern: resourceRoutes.cartItemAdd }));
        expectStatus(result, 400);
        expect(mockClients.shopperBasketsV2.addItemToBasket).not.toHaveBeenCalled();
    });
});
