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
import {
    projectDegradedProduct,
    projectDegradedResourceData,
    projectDegradedSearchResult,
    safeProductExpand,
    safeProductQuery,
    safeSearchQuery,
    stripContextDependentFields,
} from '@/lib/api/degraded-catalog.server';
import { defaultNonPersonalizedResponseClassifier } from '@/lib/scapi/non-personalized-response-policy.server';

describe('safeProductExpand', () => {
    it('drops price, promotion, availability and unreviewed expansions', () => {
        expect(
            safeProductExpand(['prices', 'promotions', 'availability', 'primary_category', 'images', 'variations'])
        ).toEqual(['images', 'variations']);
    });

    it('defaults to the safe set when nothing is requested', () => {
        expect(safeProductExpand(undefined)).toContain('images');
        expect(safeProductExpand(undefined)).not.toContain('availability');
    });

    it('only produces expansions the reviewed classifier accepts', () => {
        const expand = safeProductExpand(undefined);
        const url = `https://x.test/product/shopper-products/v1/organizations/o/products/p?expand=${expand.join(',')}`;
        expect(
            defaultNonPersonalizedResponseClassifier({
                client: 'shopperProducts',
                provenance: 'built-in',
                clientBasePath: '/product/shopper-products/v1',
                schemaPath: '/organizations/{organizationId}/products/{id}',
                method: 'GET',
                destination: 'https://x.test/product/shopper-products/v1',
                request: new Request(url),
                expand,
                path: {},
                query: { expand: expand.join(',') },
            })
        ).toBe(true);
    });
});

describe('safeProductQuery', () => {
    it('removes inventory and price-book inputs', () => {
        const query = safeProductQuery({
            inventoryIds: ['inv'],
            perPricebook: true,
            expand: ['prices', 'images'],
            x: 1,
        });
        expect(query).toEqual({ expand: ['images'], x: 1 });
    });
});

describe('safeSearchQuery', () => {
    it('keeps custom_properties for the visibility check but drops price inputs', () => {
        const query = safeSearchQuery({
            expand: ['prices', 'promotions', 'custom_properties', 'images'],
            refine: ['price=(0..10)', 'orderable_only=true', 'cgid=women'],
            sort: 'price-low-to-high',
            perPricebook: true,
        });
        expect(query.expand).toEqual(['custom_properties', 'images']);
        expect(query.refine).toEqual(['cgid=women']);
        expect(query).not.toHaveProperty('sort');
        expect(query).not.toHaveProperty('perPricebook');
    });

    it('only produces expansions the reviewed classifier accepts', () => {
        const { expand } = safeSearchQuery({});
        expect(
            expand?.every((value) =>
                ['images', 'page_meta_tags', 'represented_products', 'slug', 'variations'].includes(value)
            )
        ).toBe(true);
    });
});

describe('stripContextDependentFields', () => {
    it('removes price, promotion, inventory, orderability and custom fields recursively', () => {
        const product = {
            id: 'p1',
            name: 'Shirt',
            price: 10,
            orderable: true,
            inventory: { ats: 3 },
            c_priceBadge: 'sale',
            customProperties: [{ id: 'c_salePrice', value: '5' }],
            custom_properties: [{ id: 'c_salePrice', value: '5' }],
            variants: [{ productId: 'v1', price: 9, orderable: false, productPromotions: [{ promotionId: 'x' }] }],
        };
        expect(stripContextDependentFields(product)).toEqual({
            id: 'p1',
            name: 'Shirt',
            variants: [{ productId: 'v1' }],
        });
    });
});

describe('projectDegradedProduct', () => {
    it('marks the product and its set and bundle children as degraded', () => {
        const projected = projectDegradedProduct({
            id: 'set',
            price: 10,
            setProducts: [{ id: 'a', inventory: { ats: 0 } }],
            bundledProducts: [{ quantity: 1, product: { id: 'b', orderable: true } }],
        } as never) as unknown as Record<string, any>;

        expect(projected).toMatchObject({ id: 'set', contextDegraded: true });
        expect(projected.price).toBeUndefined();
        expect(projected.setProducts[0]).toEqual({ id: 'a', contextDegraded: true });
        expect(projected.bundledProducts[0].product).toEqual({ id: 'b', contextDegraded: true });
    });

    it('ignores prototype-polluting keys from the response', () => {
        const hostile = JSON.parse('{"id":"x","__proto__":{"polluted":true},"nested":{"constructor":{"a":1}}}');
        const projected = projectDegradedProduct(hostile) as Record<string, any>;

        expect(Object.getPrototypeOf(projected)).toBe(Object.prototype);
        expect(projected.polluted).toBeUndefined();
        expect(Object.keys(projected.nested)).toEqual([]);
    });
});

describe('safeSearchQuery promotion refinements', () => {
    it('drops pmid and pmpt promotion refinements', () => {
        const query = safeSearchQuery({ refine: ['pmid=summer', 'pmpt=product', 'cgid=shoes'] });
        expect(query.refine).toEqual(['cgid=shoes']);
    });
});

describe('projectDegradedSearchResult', () => {
    it('strips hits and removes price facets and sorts, never defaulting a value', () => {
        const result = projectDegradedSearchResult({
            hits: [{ productId: 'p1', price: 5, orderable: true }],
            refinements: [{ attributeId: 'price' }, { attributeId: 'cgid' }, { attributeId: 'promotion' }],
            sortingOptions: [{ id: 'best-matches' }, { id: 'price-low-to-high' }],
        });
        expect(result.hits).toEqual([{ productId: 'p1' }]);
        expect(result.refinements).toEqual([{ attributeId: 'cgid' }]);
        expect(result.sortingOptions).toEqual([{ id: 'best-matches' }]);
    });
});

describe('projectDegradedResourceData', () => {
    it('projects a product search response and leaves unreviewed operations alone', () => {
        const search = { hits: [{ productId: 'p1', price: 5 }], refinements: [{ attributeId: 'price' }] };
        expect(projectDegradedResourceData('shopperSearch', 'productSearch', search)).toEqual({
            hits: [{ productId: 'p1' }],
            refinements: [],
        });
        const category = { id: 'root', c_note: 'kept' };
        expect(projectDegradedResourceData('shopperProducts', 'getCategory', category)).toBe(category);
    });

    it('does not throw on malformed search arrays', () => {
        expect(() =>
            projectDegradedResourceData('shopperSearch', 'productSearch', {
                hits: 'x',
                refinements: null,
                sortingOptions: {},
            })
        ).not.toThrow();
    });
});
