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
import { assessStoreCartItems } from '@/lib/cart/store-cart/assessment';
import type { CompletedStoreChange } from '@/extensions/store-locator/lib/completed-change';
import type { SelectionResult } from '@/extensions/store-locator/stores/selection-coordinator';

/** Explicit completed-change test double. Does not prove native calculation or recovery. */
export function completedChangeFixture(
    store = 'B',
    total = 20
): SelectionResult & { storeChange: CompletedStoreChange } {
    return {
        success: true,
        selectedStoreInfo: { id: store, name: `Store ${store}`, inventoryId: `I${store}`, fulfillmentMode: 'pickup' },
        effects: { storeSelection: 'committed', nativeContext: 'committed' },
        storeChange: {
            status: 'completed',
            operationId: 'completed-fixture-operation',
            calculation: 'verified',
            shoppingContext: {
                siteId: 'site',
                preparingStoreId: store,
                inventoryId: `I${store}`,
                fulfillmentMode: 'pickup',
                contextRevision: `opaque-${store}`,
                selectionOrigin: 'explicit',
                committedAt: '2026-12-01T12:00:00Z',
            },
            cartAssessment: {
                ...assessStoreCartItems(
                    [{ itemId: 'line-1', productId: 'milk', quantity: 1, inventoryId: `I${store}` }],
                    `I${store}`,
                    new Map([['milk', { id: `I${store}`, stockLevel: 10, ats: 10, orderable: true }]])
                ),
                selection: {
                    siteId: 'site',
                    storeId: store,
                    inventoryId: `I${store}`,
                    fulfillmentMode: 'pickup',
                    contextRevision: `opaque-${store}`,
                },
                basketId: 'completed-cart',
                assessmentId: `fixture-assessment-${store}`,
                observedAt: 1796126400000,
            },
            basket: {
                basketId: 'completed-cart',
                orderTotal: total,
                currency: 'GBP',
                lastModified: '2026-12-01T12:00:01Z',
                productItems: [{ itemId: 'line-1', productId: 'milk', quantity: 1, inventoryId: `I${store}` }],
            },
        },
    };
}
