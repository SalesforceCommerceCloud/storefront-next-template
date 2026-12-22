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
/** The types of the SCAPI mapping: the stable error codes and the expansion planning. */
import type { ShopperProducts, ShopperSearch } from '@/scapi';

export type ScapiErrorCode =
    | 'BAD_REQUEST'
    | 'UNAUTHORIZED'
    | 'FORBIDDEN'
    | 'NOT_FOUND'
    | 'CONFLICT'
    | 'UNPROCESSABLE'
    | 'RATE_LIMITED';

export type ProductExpansion = NonNullable<
    ShopperProducts.operations['getProducts']['parameters']['query']['expand']
>[number];
export type SearchExpansion = NonNullable<
    ShopperSearch.operations['productSearch']['parameters']['query']['expand']
>[number];

/** The expansions each field needs, keyed `Type.field`, for a `Product` root and for a search root. */
export interface ExpansionRequirements {
    product: ReadonlyMap<string, readonly ProductExpansion[]>;
    search: ReadonlyMap<string, readonly SearchExpansion[]>;
}

export type Visit = (typeName: string, fieldName: string, deferred: boolean, topField: string) => void;

export interface ProductPlan {
    /** Expansions for the first request: what the initial selection needs plus any explicit `expand`. */
    expand: ProductExpansion[];
    /** Expansions for the follow-up request that serves fields selected only inside `@defer`. */
    deferredExpand: ProductExpansion[];
    /** Product fields selected only inside `@defer` whose data needs expansions the first request lacks. */
    deferredFields: string[];
}
