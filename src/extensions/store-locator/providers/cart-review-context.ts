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
import { createContext, useContext } from 'react';
import type { StoreCartAssessment } from '@/lib/cart/store-cart/assessment';
import type { StoreCartSuggestions } from '@/extensions/store-locator/lib/store-cart-review/suggestions.server';

export type CartReviewResponse =
    | { success: true; assessment: StoreCartAssessment }
    | { success: true; suggestions: StoreCartSuggestions }
    | { success: false; code: string };

export type CartReviewState = {
    storeName: string;
    assessment?: StoreCartAssessment;
    loading: boolean;
    error?: 'unverified' | 'stale';
    inventoryBlocked: boolean;
    suggestions?: StoreCartSuggestions;
    loadingSuggestionsFor?: string;
    suggestionErrorFor?: string;
    mutationPending: boolean;
    retry: () => void;
    keepItem?: (itemId: string) => void;
    findReplacements: (itemId: string) => void;
};
export const CartReviewContext = createContext<CartReviewState | null>(null);
export const useCartReview = () => useContext(CartReviewContext);
