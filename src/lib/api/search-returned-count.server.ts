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
import type { ShopperSearch } from '@/scapi';

type ProductSearchResult = ShopperSearch.schemas['ProductSearchResult'];

const returnedCounts = new WeakMap<ProductSearchResult, number>();

/** Records how many hits the search returned before any were filtered out of `result.hits`. */
export function recordReturnedHitCount(result: ProductSearchResult, count: number): ProductSearchResult {
    returnedCounts.set(result, count);
    return result;
}

/**
 * How many result positions a search consumed: the hits it returned before filtering, or `result.hits.length` when no
 * count was recorded. Use this, not `hits.length`, to compute the offset of the next window, so filtered hits neither
 * leave a gap nor repeat a position.
 */
export function getReturnedHitCount(result: ProductSearchResult): number {
    return returnedCounts.get(result) ?? result.hits?.length ?? 0;
}
