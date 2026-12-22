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
/**
 * SCAPI's `shopperProducts.getProducts` caps the `ids` query parameter at 24 IDs. Requests with
 * more are rejected with `'ids' violates the value constraint. The expected value is between '(0..24)'`.
 * Larger ID lists (e.g. a cart with 25+ distinct products) must be split into chunks of this size.
 */
export const SCAPI_GET_PRODUCTS_MAX_IDS = 24;

export function getProductIdBatches(ids: string[]): string[][] {
    const batches: string[][] = [];
    for (let offset = 0; offset < ids.length; offset += SCAPI_GET_PRODUCTS_MAX_IDS) {
        batches.push(ids.slice(offset, offset + SCAPI_GET_PRODUCTS_MAX_IDS));
    }
    return batches;
}
