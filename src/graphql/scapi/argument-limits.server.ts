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
 * Caps on the values of catalog query arguments that a resolver forwards to SCAPI. The validation rules bound the
 * shape of a document (depth, aliases, fields) but not its values, and a client chooses those: a `limit` of 200
 * hits or a list of 5,000 ids is a small document that makes SCAPI do a lot of work. A value over its cap is a
 * `BAD_USER_INPUT` error and no SCAPI call is made, so a client sees the mistake instead of a clamped result.
 *
 * Edit {@link ARGUMENT_LIMITS} to change a cap. The id, length, `inventoryIds`, `q`, `sort` and refinement caps equal
 * the maximum SCAPI documents for the parameter, so raising one past that only moves the rejection from the BFF to
 * SCAPI. `productIds` and `expansions` are caps of the BFF itself: the product loader splits ids into SCAPI requests
 * of 24, so raising `productIds` costs more upstream calls per query. `searchLimit.max` is below SCAPI's own bound and
 * is the one to tune for your catalog; keep it at or above the storefront's page size (`search.products.hits.limit`
 * in `config.server.ts`, 24 by default). `searchOffset` has no maximum, so clients can page to any result.
 *
 * SCAPI's bounds come from the OpenAPI specs of the public API references:
 * - Shopper Products: https://developer.salesforce.com/docs/commerce/commerce-api/references/shopper-products
 * - Shopper Search: https://developer.salesforce.com/docs/commerce/commerce-api/references/shopper-search
 */
import { badInput } from './errors.server';

export const ARGUMENT_LIMITS = {
    /** `products(ids)`: one query's product ids; the loader sends them to SCAPI's `getProducts` 24 at a time. */
    productIds: 24,
    /** A product id: SCAPI's `ProductId`. */
    productIdLength: 100,
    /** `categories(ids)`: SCAPI's `getCategories` takes at most 50 ids. */
    categoryIds: 50,
    /** A category id or slug: SCAPI's `CategoryId`. */
    categoryIdLength: 256,
    /** `inventoryIds` on product queries: SCAPI allows at most 5 inventory lists. */
    inventoryIds: 5,
    /** `expand` values on product and search queries; a bound of the BFF, SCAPI defines fewer than 20 values. */
    expansions: 20,
    /** `imgTypes` on product queries: SCAPI's limit. */
    imgTypesLength: 50,
    /** `productSearch(q)`: SCAPI's limit. SCAPI runs lexical search on the first 50 characters only. */
    searchText: 500,
    /** `productSearch(sort)`: SCAPI's limit. */
    sortLength: 256,
    /** `productSearch(limit)`: SCAPI allows 1 to 200 per request; the storefront asks for 24. */
    searchLimit: { min: 1, max: 48 },
    /** `productSearch(offset)`: no maximum, so a client can page to any result; SCAPI documents none either. */
    searchOffset: { min: 0 },
    /** `productSearch(refine)`: SCAPI accepts at most 9 refinements, `orderable_only` included. */
    refinements: 9,
    /** One serialized refinement, `attribute=v1|v2`: SCAPI's limit. */
    refinementLength: 4000,
} as const;

/**
 * @throws a `BAD_USER_INPUT` GraphQL error when `items` holds more than `max` entries or, when `maxItemLength` is
 * given, an entry longer than that. The count is checked first, so the walk over the entries is bounded by `max`
 * and happens once.
 */
export function checkMaxItems(
    name: string,
    items: readonly string[] | null | undefined,
    max: number,
    maxItemLength?: number
): void {
    if (!items) return;
    if (items.length > max) badInput(`${name} must contain at most ${max} items`);
    if (maxItemLength !== undefined && items.some((item) => item.length > maxItemLength)) {
        badInput(`${name} must be at most ${maxItemLength} characters each`);
    }
}

/** @throws a `BAD_USER_INPUT` GraphQL error when `value` is longer than `max` characters. */
export function checkMaxLength(name: string, value: string | null | undefined, max: number): void {
    if (value && value.length > max) badInput(`${name} must be at most ${max} characters`);
}

/** @throws a `BAD_USER_INPUT` GraphQL error when `value` is below `min` or, if `max` is given, above it. */
export function checkRange(
    name: string,
    value: number | null | undefined,
    { min, max }: { readonly min: number; readonly max?: number }
): void {
    if (value == null) return;
    if (max === undefined) {
        if (value < min) badInput(`${name} must be at least ${min}`);
    } else if (value < min || value > max) {
        badInput(`${name} must be between ${min} and ${max}`);
    }
}
