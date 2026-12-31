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

type ProductSearchHit = ShopperSearch.schemas['ProductSearchHit'];

/**
 * True when a search hit can only be added after the shopper picks something (variation, set/bundle
 * members, option). Decided from the hit alone so the tile opens the options dialog without a product
 * read. Hits that look choice-free still need their quantity rules, which hits do not carry.
 */
export function requiresSelectionFromHit(hit: Pick<ProductSearchHit, 'productType' | 'variationAttributes'>): boolean {
    const type = hit.productType;
    return Boolean(
        type?.master ||
            type?.variant ||
            type?.set ||
            type?.bundle ||
            type?.option ||
            (hit.variationAttributes?.length ?? 0) > 0
    );
}
