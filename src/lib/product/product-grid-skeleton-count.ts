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
 * Upper bound on placeholder tiles reserved for streaming results. Keeps SSR markup and hydration cost
 * flat when a merchant sets a very large `search.products.hits.limit` (each placeholder is ~13 DOM nodes).
 * The default limit of 24 is well below it, so the full first page is reserved out of the box.
 */
export const MAX_RESERVED_SKELETONS = 48;

/** Number of tiles a paginated product grid's first page renders: the page limit, bounded by what is left after `offset`. */
export function getFirstPageCount(limit: number, total: number | undefined, offset: number | undefined): number {
    return Math.min(limit, Math.max(0, (total ?? 0) - (offset ?? 0)));
}

/**
 * Placeholders to render in a product grid for products that stream in after the critical hits, so the grid has its final
 * height at first paint. Never negative. The critical count itself is unchanged: it is the blocking-fetch
 * size (a latency tradeoff), not the placeholder count.
 */
export function getNonCriticalSkeletonCount(firstPageCount: number, criticalCount: number): number {
    return Math.min(MAX_RESERVED_SKELETONS, Math.max(0, firstPageCount - criticalCount));
}
