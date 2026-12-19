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
import { describe, expect, test } from 'vitest';
import type { ShopperProducts, ShopperSearch } from '@/scapi';
import { getPriceData } from '@/components/product-price/utils';
import { generateCategorySchema } from '@/utils/category-schema';
import searchResults from '@/components/__mocks__/search-results';

/**
 * Regression coverage for the default listing search payload: `fetchSearchProducts` no longer sends
 * `perPricebook=true` or `expand=page_meta_tags`. The mock was captured with both, so stripping the
 * fields they add must leave tile prices and the category JSON-LD unchanged. This documents that those
 * consumers don't depend on the fields; the request shape itself is pinned in search.server.test.ts.
 */
type Hit = ShopperSearch.schemas['ProductSearchHit'];
type Result = ShopperSearch.schemas['ProductSearchResult'];

const withPerPricebook = searchResults as unknown as Result;

const stripHit = (hit: Hit): Hit => {
    const copy = { ...hit } as Record<string, unknown>;
    delete copy.tieredPrices;
    delete copy.priceRanges;
    if (hit.variants) {
        copy.variants = hit.variants.map((variant) => {
            const variantCopy = { ...variant } as Record<string, unknown>;
            delete variantCopy.tieredPrices;
            return variantCopy;
        });
    }
    return copy as Hit;
};

const projected: Result = {
    ...withPerPricebook,
    hits: withPerPricebook.hits?.map(stripHit),
};
delete (projected as { pageMetaTags?: unknown }).pageMetaTags;

describe('listing search payload without per-price-book data', () => {
    test('fixture actually exercises per-price-book fields', () => {
        const hasPerPricebookData = withPerPricebook.hits?.some(
            (hit) =>
                'tieredPrices' in hit ||
                'priceRanges' in hit ||
                hit.variants?.some((variant) => 'tieredPrices' in variant)
        );
        expect(hasPerPricebookData).toBe(true);
        expect(JSON.stringify(projected)).not.toMatch(/"(tieredPrices|priceRanges|pageMetaTags)"/);
    });

    test('tile price data is identical for every hit', () => {
        const hits = withPerPricebook.hits ?? [];
        expect(hits.length).toBeGreaterThan(0);
        hits.forEach((hit, index) => {
            const projectedHit = projected.hits?.[index] as Hit;
            expect(
                getPriceData(projectedHit as unknown as ShopperProducts.schemas['Product'], { currency: 'USD' })
            ).toEqual(getPriceData(hit as unknown as ShopperProducts.schemas['Product'], { currency: 'USD' }));
        });
    });

    test('category JSON-LD is identical', () => {
        const args = {
            category: { id: 'womens', name: 'Womens' } as ShopperProducts.schemas['Category'],
            pageUrl: 'https://example.com/category/womens',
            defaultCurrency: 'USD',
        };
        expect(generateCategorySchema({ ...args, searchResult: projected })).toEqual(
            generateCategorySchema({ ...args, searchResult: withPerPricebook })
        );
    });
});
