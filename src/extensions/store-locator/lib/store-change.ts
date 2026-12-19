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
import type { ShopperBasketsV2 } from '@/scapi';
import type { StoreCartAssessment } from '@/lib/cart/store-cart/assessment';
import type { PublicShoppingContext } from '@/extensions/store-locator/lib/public-selection';

/**
 * Internal handoff from the request-local sequential writer to dependent UI.
 * Completion requires matching native calculation and basket/context readback;
 * it does not provide a multi-resource transaction or authorize payment.
 * Revisions are opaque equality tokens, never sortable write-fencing versions.
 */
export type CompletedStoreChange = {
    status: 'completed';
    operationId: string;
    calculation: 'verified';
    /** The shopper explicitly reset a known unsubmitted basket card selection. */
    paymentReset?: true;
    /** Native promotion losses only; purchased merchandise is never removed by this workflow. */
    removedBonusNames?: string[];
    basket: ShopperBasketsV2.schemas['Basket'];
    shoppingContext: PublicShoppingContext;
    /** Current-store item readiness published with the native basket. Null only for an empty basket.
     * Completion verifies the switch, not checkout authorization. Unresolved retained items require
     * provisional-total presentation and fresh server validation before payment or order submission.
     */
    cartAssessment: StoreCartAssessment | null;
};

/** Unverified results deliberately contain no publishable commerce state. */
export type StoreChangeStatus =
    | CompletedStoreChange
    | { status: 'recovering'; operationId: string }
    | { status: 'unsupported'; code: 'STORE_CHANGE_WRITE_PROTECTION_UNAVAILABLE'; canMutate: false }
    | { status: 'not-found'; code: 'STORE_CHANGE_OPERATION_NOT_FOUND' }
    | { status: 'unauthenticated'; code: 'STORE_CONTEXT_AUTH_REQUIRED' };

/** A read-only observation can seed a new explicit choice; the server revalidates it before writing. */
export type StoreChangeChoice = {
    storeId: string;
    fulfillmentMode: 'pickup' | 'delivery';
    expectedRevision: string;
};
export type StoreChangeChoiceOptions = {
    expectedRevision: string;
    stores: { id: string; name: string }[];
    modes: ('pickup' | 'delivery')[];
};
export type StoreChangeInspection = {
    status: 'observed' | 'unverified' | 'unauthenticated';
    code?: string;
    observationId?: string;
    nativeStore?: { id: string; name: string; inventoryId: string } | null;
    nativeStoreState?: 'mapped' | 'missing' | 'unmapped';
    fulfillmentMode?: 'pickup' | 'delivery';
    lineCount?: number;
    assignmentsMatch?: boolean | null;
    shipmentAssignmentsMatch?: boolean | null;
    retainedLineCount?: number;
    paymentSelection?: 'none' | 'present';
    choices?: StoreChangeChoiceOptions | null;
    calculation: 'unverified';
    checkoutReady: false;
    canMutate: false;
};
