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
import type { StoreCartAssessment } from '@/lib/cart/store-cart/assessment';
import type { StoreCartSuggestions } from '@/extensions/store-locator/lib/store-cart-review/suggestions.server';
/** Presentation double. Native evidence is separate; no prices or stock are calculated by this fixture. */
export function reviewFixture(count = 3): StoreCartAssessment {
    return {
        selection: {
            siteId: 'site',
            storeId: 'B',
            inventoryId: 'stock-B',
            fulfillmentMode: 'pickup',
            contextRevision: 'context-B',
        },
        basketId: 'cart',
        assessmentId: 'assessment-B',
        observedAt: 100,
        status: 'needs-attention',
        inventoryReady: false,
        lines: Array.from({ length: count }, (_, index) => ({
            itemId: `line-${index}`,
            productId: `sku-${index}`,
            name: `Product ${index + 1}`,
            quantity: index === 1 ? 2 : 1,
            skuQuantity: index === 1 ? 2 : 1,
            availableQuantity: index === 1 ? 1 : 0,
            inventoryMatches: index === 1,
            status: index === 0 ? 'unavailable' : index === 1 ? 'insufficient-quantity' : 'needs-inventory-update',
            options: index === 0 ? [{ optionId: 'size', value: 'large' }] : [],
        })),
    };
}
export function suggestionsFixture(assessment: StoreCartAssessment, currency = 'GBP'): StoreCartSuggestions {
    return {
        assessmentId: assessment.assessmentId,
        basketId: assessment.basketId,
        contextRevision: assessment.selection.contextRevision,
        itemId: 'line-0',
        source: 'category',
        products: [{ productId: 'replacement-variant', name: 'Fresh pears', unitPrice: 3.75, currency }],
    };
}

/** A native recipe family presentation double; every ingredient quantity is already extended. */
export function recipeReviewFixture(): StoreCartAssessment {
    const assessment = reviewFixture(1);
    assessment.lines[0] = {
        ...assessment.lines[0],
        productId: 'recipe',
        name: 'Avocado toast',
        quantity: 2,
        skuQuantity: 2,
        options: [],
        status: 'insufficient-quantity',
        components: [
            {
                itemId: 'ingredient',
                productId: 'avocado',
                name: 'Avocados',
                quantity: 4,
                skuQuantity: 5,
                availableQuantity: 4,
                inventoryMatches: false,
                status: 'insufficient-quantity',
                options: [],
            },
        ],
    };
    return assessment;
}
