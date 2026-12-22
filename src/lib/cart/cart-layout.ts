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

/** Optional cart controls preserve storefronts with an existing UI configuration. */
export interface CartLayoutConfig {
    showRecommendations: boolean;
    bulkSelection?: boolean;
    countMode?: 'units' | 'lines';
    departmentOrder?: readonly string[];
    catalogDepartmentGrouping?: boolean;
    fulfillmentPresentation?: 'standard' | 'compact';
}

const NO_DEPARTMENTS: readonly string[] = [];

export function getCartLayout(config: CartLayoutConfig) {
    return {
        bulkSelection: config.bulkSelection === true,
        catalogDepartmentGrouping: config.catalogDepartmentGrouping === true,
        countMode: config.countMode ?? 'units',
        fulfillmentPresentation: config.fulfillmentPresentation ?? 'standard',
        departmentOrder: config.departmentOrder ?? NO_DEPARTMENTS,
    };
}
