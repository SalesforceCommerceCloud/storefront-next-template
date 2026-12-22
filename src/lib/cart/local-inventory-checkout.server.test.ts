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
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { mockConfig } from '@/test-utils/config';
import { beforeEach, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { siteContext, type SiteContext } from '@salesforce/storefront-next-runtime/site-context';
import type { ShopperBasketsV2 } from '@/scapi';
import { getLocalInventoryContext, readLocalInventory } from '@/lib/product/local-inventory.server';
import {
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    assertLocalBasketStock,
} from '@/lib/cart/local-inventory.server';

// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { isVerifiedCurrentStoreCartEdit } from '@/extensions/store-locator/lib/confirmed-store-change.server';
vi.mock('@/extensions/store-locator/lib/confirmed-store-change.server', () => ({
    isVerifiedCurrentStoreCartEdit: vi.fn(() => Promise.resolve(false)),
}));
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
vi.mock('@/lib/product/local-inventory.server', async (original) => ({
    ...(await original<typeof import('@/lib/product/local-inventory.server')>()),
    getLocalInventoryContext: vi.fn(),
    readLocalInventory: vi.fn(),
}));
// Mutable native response double: tests emulate subsequent server versions.
let basket: { -readonly [K in keyof ShopperBasketsV2.schemas['Basket']]: ShopperBasketsV2.schemas['Basket'][K] };
let local = { storeId: 'B', inventoryId: 'inventory-b', contextRevision: 'revision-b' };
function context() {
    const ctx = new RouterContextProvider();
    ctx.set(appConfigContext, {
        ...mockConfig,
        pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, allowMixedFulfillment: false } },
        features: {
            ...mockConfig.features,
            // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
            storeEntry: { enabled: true, fulfillmentModes: ['pickup'] },
            localInventory: { enabled: true },
            shopperContext: {
                enabled: true,
                storeSelectionEnabled: true,
                storeSelection: {
                    qualifierKeys: [],
                    storesBySite: {},
                    cleanup: false,
                    confirmedChanges: {
                        strategy: 'recoverable-sequential',
                        shippingMethodsByCurrency: { GBP: { pickup: 'pickup' } },
                    },
                },
            },
        },
    });
    ctx.set(siteContext, { site: { id: 'GroceryNext' }, locale: { id: 'en-GB' }, currency: 'GBP' } as SiteContext);
    return ctx;
}
beforeEach(() => {
    vi.clearAllMocks();
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    vi.mocked(isVerifiedCurrentStoreCartEdit).mockResolvedValue(false);
    local = { storeId: 'B', inventoryId: 'inventory-b', contextRevision: 'revision-b' };
    basket = {
        basketId: 'active',
        lastModified: 'v1',
        currency: 'GBP',
        customerInfo: { customerId: 'shopper', email: 'shopper@example.test' },
        productItems: [
            { itemId: 'one', productId: 'sku', quantity: 2, inventoryId: 'inventory-b' },
            { itemId: 'two', productId: 'sku', quantity: 3, inventoryId: 'inventory-b' },
        ],
        shipments: [{ shipmentId: 'me' }],
    };
    vi.mocked(getLocalInventoryContext).mockImplementation(() => local);
    vi.mocked(readLocalInventory).mockResolvedValue(
        new Map([['sku', { id: 'inventory-b', stockLevel: 5, ats: 5, orderable: true }]])
    );
});

// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
it('permits an explicit same-SKU reduction while another retained assignment remains unresolved', async () => {
    for (const line of basket.productItems ?? []) line.inventoryId = 'inventory-a';
    const changed = (basket.productItems ?? []).map((line, index) => ({
        ...line,
        quantity: index === 0 ? 1 : line.quantity,
    }));
    await expect(assertLocalBasketStock(context(), basket, changed)).resolves.toBeUndefined();
    expect(readLocalInventory).not.toHaveBeenCalled();
    await expect(assertLocalBasketStock(context(), basket)).rejects.toMatchObject({
        code: 'STORE_CHANGE_CONFIRMATION_REQUIRED',
    });
});
it('allows an available addition after fresh retained-cart verification, while checkout stays blocked', async () => {
    const retained = { itemId: 'retained', productId: 'missing', quantity: 1, inventoryId: 'inventory-a' };
    basket.productItems?.push(retained);
    const proposed = [...(basket.productItems ?? []), { productId: 'new', quantity: 1, inventoryId: 'inventory-b' }];
    vi.mocked(isVerifiedCurrentStoreCartEdit).mockResolvedValue(true);
    vi.mocked(readLocalInventory).mockResolvedValue(
        new Map([['new', { id: 'inventory-b', stockLevel: 1, ats: 1, orderable: true }]])
    );
    const ctx = context();
    await expect(assertLocalBasketStock(ctx, basket, proposed)).resolves.toBeUndefined();
    expect(isVerifiedCurrentStoreCartEdit).toHaveBeenCalledWith(ctx, basket, proposed, local, undefined);
    expect(readLocalInventory).toHaveBeenCalledWith(ctx, ['new'], local, {});
    await expect(assertLocalBasketStock(ctx, basket)).rejects.toMatchObject({
        code: 'STORE_CHANGE_CONFIRMATION_REQUIRED',
    });
});
it('still rejects new demand beyond the aggregate SKU budget with a verified retained cart', async () => {
    basket.productItems?.push({ itemId: 'retained', productId: 'missing', quantity: 1, inventoryId: 'inventory-a' });
    vi.mocked(isVerifiedCurrentStoreCartEdit).mockResolvedValue(true);
    await expect(
        assertLocalBasketStock(context(), basket, [
            ...(basket.productItems ?? []),
            { productId: 'sku', quantity: 1, inventoryId: 'inventory-b' },
        ])
    ).rejects.toMatchObject({ code: 'LOCAL_STOCK_UNAVAILABLE' });
});
it('blocks additions when the retained-cart state cannot be verified', async () => {
    basket.productItems?.push({ itemId: 'retained', productId: 'missing', quantity: 1, inventoryId: 'inventory-a' });
    await expect(
        assertLocalBasketStock(context(), basket, [
            ...(basket.productItems ?? []),
            { productId: 'sku', quantity: 1, inventoryId: 'inventory-b' },
        ])
    ).rejects.toMatchObject({ code: 'STORE_CHANGE_CONFIRMATION_REQUIRED' });
    expect(readLocalInventory).not.toHaveBeenCalled();
});
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
