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
import { describe, expect, it } from 'vitest';
import { completedChangeFixture } from '@/extensions/store-locator/tests/fixtures/completed-store-change';
import {
    isMatchingCompletedChange,
    type StoreChangePublication,
} from '@/extensions/store-locator/lib/completed-change';

describe('committed switch cart assessment publication', () => {
    it('does not publish a current-state readback as completed even when assignments match', () => {
        const result = completedChangeFixture();
        const observed = {
            status: 'observed',
            nativeStore: result.selectedStoreInfo,
            assignmentsMatch: true,
            calculation: 'unverified',
            checkoutReady: false,
        };
        expect(isMatchingCompletedChange(observed as unknown as StoreChangePublication, result.selectedStoreInfo)).toBe(
            false
        );
    });
    it('accepts a completed switch with unresolved retained items without declaring checkout ready', () => {
        const result = completedChangeFixture();
        const assessment = result.storeChange.cartAssessment;
        const item = result.storeChange.basket.productItems?.[0];
        if (!assessment || !item) throw new Error('Incomplete fixture');
        assessment.inventoryReady = false;
        assessment.status = 'needs-attention';
        assessment.lines[0].status = 'unavailable';
        assessment.lines[0].inventoryMatches = false;
        item.inventoryId = 'IA';
        expect(isMatchingCompletedChange(result.storeChange, result.selectedStoreInfo)).toBe(true);
        expect(assessment.inventoryReady).toBe(false);
    });
    it.each([
        'basket',
        'context',
        'store',
        'inventory',
        'site',
        'quantity',
        'options',
        'assignment',
    ])('rejects a mismatched %s assessment', (change) => {
        const result = completedChangeFixture();
        const assessment = result.storeChange.cartAssessment;
        const item = result.storeChange.basket.productItems?.[0];
        if (!assessment || !item) throw new Error('Incomplete fixture');
        if (change === 'basket') assessment.basketId = 'another';
        if (change === 'context') assessment.selection.contextRevision = 'another';
        if (change === 'store') assessment.selection.storeId = 'another';
        if (change === 'inventory') assessment.selection.inventoryId = 'another';
        if (change === 'site') assessment.selection.siteId = 'another';
        if (change === 'quantity') assessment.lines[0].quantity = 7;
        if (change === 'options') item.optionItems = [{ optionId: 'pack', optionValueId: 'large' }];
        if (change === 'assignment') item.inventoryId = 'IA';
        expect(isMatchingCompletedChange(result.storeChange, result.selectedStoreInfo)).toBe(false);
    });
    it('does not accept a nonempty native basket without its assessment', () => {
        const result = completedChangeFixture();
        result.storeChange.cartAssessment = null;
        expect(isMatchingCompletedChange(result.storeChange, result.selectedStoreInfo)).toBe(false);
    });
});
