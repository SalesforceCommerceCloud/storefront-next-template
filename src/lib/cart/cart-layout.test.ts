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
import { describe, expect, it } from 'vitest';
import { getCartLayout } from './cart-layout';

describe('cart layout opt-in', () => {
    it('keeps existing storefront configuration behavior', () => {
        expect(getCartLayout({ showRecommendations: false })).toEqual({
            bulkSelection: false,
            catalogDepartmentGrouping: false,
            countMode: 'units',
            fulfillmentPresentation: 'standard',
            departmentOrder: [],
        });
    });
    it('keeps native line counts and grouping when a merchant disables bulk selection', () => {
        const config = {
            showRecommendations: true,
            bulkSelection: false,
            countMode: 'lines' as const,
            departmentOrder: ['dairy'],
        };
        expect(getCartLayout(config)).toEqual({
            bulkSelection: false,
            catalogDepartmentGrouping: false,
            countMode: 'lines',
            fulfillmentPresentation: 'standard',
            departmentOrder: ['dairy'],
        });
    });
});
