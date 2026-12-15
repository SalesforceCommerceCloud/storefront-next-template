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
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { mockConfig } from '@/test-utils/config';
import { assessCurrentStoreCart } from './service.server';
import { loadStoreCartReview } from './load.server';
import { reviewFixture } from '@/extensions/store-locator/components/store-cart-review/review.fixture';
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(),
}));
vi.mock('./service.server', () => ({ assessCurrentStoreCart: vi.fn() }));
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getConfig).mockReturnValue({
        ...mockConfig,
        pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, allowMixedFulfillment: false } },
        features: {
            ...mockConfig.features,
            storeEntry: { ...mockConfig.features.storeEntry, enabled: true },
            localInventory: { enabled: true },
            shopperContext: {
                ...mockConfig.features.shopperContext,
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
});
it('loads the shared native assessment on the server with the request abort signal', async () => {
    const context = new RouterContextProvider(),
        controller = new AbortController();
    const assessment = reviewFixture();
    vi.mocked(assessCurrentStoreCart).mockResolvedValue(assessment);
    expect(await loadStoreCartReview(context, controller.signal)).toEqual({ success: true, assessment });
    expect(assessCurrentStoreCart).toHaveBeenCalledWith(context, controller.signal);
});
it('skips native calls when the shared review/checkout capability is disabled', async () => {
    vi.mocked(getConfig).mockReturnValue(mockConfig);
    expect(await loadStoreCartReview(new RouterContextProvider())).toBeUndefined();
    expect(assessCurrentStoreCart).not.toHaveBeenCalled();
});
it('keeps retained cart items visible with a blocked review on native assessment failure', async () => {
    vi.mocked(assessCurrentStoreCart).mockRejectedValue(new StoreCartError('STORE_CART_STALE', 409));
    expect(await loadStoreCartReview(new RouterContextProvider())).toEqual({
        success: false,
        code: 'STORE_CART_STALE',
    });
    vi.mocked(assessCurrentStoreCart).mockRejectedValue(new Error('private backend detail'));
    expect(await loadStoreCartReview(new RouterContextProvider())).toEqual({
        success: false,
        code: 'STORE_CART_UNVERIFIED',
    });
});
it('preserves auth recovery responses instead of reinterpreting them as unavailable stock', async () => {
    const response = new Response(null, { status: 401 });
    vi.mocked(assessCurrentStoreCart).mockRejectedValue(response);
    await expect(loadStoreCartReview(new RouterContextProvider())).rejects.toBe(response);
});
