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
import { isStoreCartFulfillmentMode } from '@/lib/shopper-context/store-change-policy';
import { isStoreCartAssessmentForBasket } from '@/lib/cart/store-cart/assessment';
import type { CompletedStoreChange, StoreChangeStatus } from '@/extensions/store-locator/lib/store-change';
import type { SelectedStoreInfo } from '@/extensions/store-locator/stores/store-locator-store';
export type { CompletedStoreChange } from '@/extensions/store-locator/lib/store-change';

/** Shared verified store-change handoff. */
export type StoreChangePublication = StoreChangeStatus;

/** Validate association, not calculation: the server operation owns calculation verification. */
export function isMatchingCompletedChange(
    change: StoreChangePublication,
    selection: SelectedStoreInfo | null | undefined
): change is CompletedStoreChange {
    if (change.status !== 'completed') return false;
    const assessment = change.cartAssessment;
    const items = change.basket?.productItems ?? [];
    const scope = change.shoppingContext;
    const assessmentMatches =
        assessment && isStoreCartFulfillmentMode(scope?.fulfillmentMode)
            ? isStoreCartAssessmentForBasket(assessment, change.basket, {
                  siteId: scope.siteId,
                  storeId: scope.preparingStoreId ?? '',
                  inventoryId: scope.inventoryId ?? '',
                  fulfillmentMode: scope.fulfillmentMode,
                  contextRevision: scope.contextRevision,
              })
            : assessment === null && items.length === 0;
    return (
        assessmentMatches &&
        change.status === 'completed' &&
        change.calculation === 'verified' &&
        !!change.operationId &&
        !!change.basket?.basketId &&
        !!change.shoppingContext?.contextRevision &&
        change.shoppingContext.preparingStoreId === (selection?.id ?? null) &&
        change.shoppingContext.inventoryId === selection?.inventoryId &&
        change.shoppingContext.fulfillmentMode === selection?.fulfillmentMode
    );
}
