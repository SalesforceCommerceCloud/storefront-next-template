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
import { buildSchema, experimentalExecuteIncrementally, parse, type GraphQLResolveInfo } from 'graphql';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { ShopperProducts } from '@/scapi';
import {
    deferFields,
    defined,
    expansionRequirements,
    normalizeExpansions,
    once,
    PRODUCT_EXPANSIONS,
    planProduct,
    SEARCH_EXPANSIONS,
    walkSelection,
    withDeferredProduct,
} from './expansions.server';
import type { ProductExpansion, SearchExpansion, Visit } from './types';

const EXPAND_DIRECTIVE = 'directive @expand(product: [String!], search: [String!]) on FIELD_DEFINITION';

const schema = buildSchema(/* GraphQL */ `
    ${EXPAND_DIRECTIVE}
    type Query {
        product(id: String): Product
    }
    type Product {
        id: String
        name: String
        price: Float @expand(product: ["prices"])
        imageGroups: [ImageGroup] @expand(product: ["images"])
        variants: [Variant] @expand(product: ["variations"])
        media: [Media]
        labelled: Labelled
        details: Priced
    }
    union Media = ImageGroup | Variant
    interface Labelled {
        label: String
    }
    type Badge implements Labelled {
        label: String
        variants: [Variant]
    }
    interface Priced {
        price: Float
    }
    type Item implements Priced {
        price: Float @expand(product: ["prices"])
    }
    type Bare implements Priced {
        price: Float
    }
    type ImageGroup {
        viewType: String
    }
    type Variant {
        price: Float @expand(product: ["variations", "prices"])
        orderable: Boolean @expand(product: ["variations", "availability"])
    }
`);

/** The resolve info of `product` for a document, as a resolver receives it. */
async function infoFor(source: string, variables: Record<string, unknown> = {}): Promise<GraphQLResolveInfo> {
    let captured: GraphQLResolveInfo | undefined;
    await experimentalExecuteIncrementally({
        schema,
        document: parse(source),
        variableValues: variables,
        rootValue: {
            product: (_args: unknown, _context: unknown, info: GraphQLResolveInfo) => {
                captured = info;
                return {};
            },
        },
    });
    if (!captured) throw new Error('resolver did not run');
    return captured;
}

describe('defined', () => {
    it('drops undefined and null and keeps falsy values', () => {
        expect(defined({ a: 1, b: undefined, c: null, d: 0, e: '', f: false })).toEqual({
            a: 1,
            d: 0,
            e: '',
            f: false,
        });
    });
});

describe('normalizeExpansions', () => {
    it('sorts alphabetically, whatever the input order, and drops none next to real expansions', () => {
        expect(normalizeExpansions(PRODUCT_EXPANSIONS, ['prices', 'none', 'images'])).toEqual(['images', 'prices']);
        expect(normalizeExpansions(PRODUCT_EXPANSIONS, ['promotions', 'images'])).toEqual(['images', 'promotions']);
        expect(normalizeExpansions(PRODUCT_EXPANSIONS, ['images', 'promotions'])).toEqual(['images', 'promotions']);
    });

    it('deduplicates', () => {
        expect(normalizeExpansions(PRODUCT_EXPANSIONS, ['prices', 'prices'])).toEqual(['prices']);
    });

    it('accepts enrichment', () => {
        expect(normalizeExpansions(PRODUCT_EXPANSIONS, ['enrichment'])).toEqual(['enrichment']);
    });

    it('answers none for an empty set', () => {
        expect(normalizeExpansions(PRODUCT_EXPANSIONS, [])).toEqual(['none']);
    });

    it('ignores values outside the order', () => {
        expect(normalizeExpansions(PRODUCT_EXPANSIONS, ['unknown'])).toEqual(['none']);
    });
});

describe('expansion lists', () => {
    it('hold every expansion the SCAPI product and search requests accept', () => {
        // A value the SDK adds fails the typecheck here until it is added to the list.
        expectTypeOf<Exclude<ProductExpansion, (typeof PRODUCT_EXPANSIONS)[number]>>().toEqualTypeOf<never>();
        expectTypeOf<Exclude<SearchExpansion, (typeof SEARCH_EXPANSIONS)[number]>>().toEqualTypeOf<never>();
        // The single-product operation accepts the same values as the multi-product one.
        expectTypeOf<
            NonNullable<ShopperProducts.operations['getProduct']['parameters']['query']['expand']>[number]
        >().toEqualTypeOf<ProductExpansion>();
    });

    it.each([
        ['product', PRODUCT_EXPANSIONS],
        ['search', SEARCH_EXPANSIONS],
    ])('list each %s expansion once, with none among them', (_root, list) => {
        expect(new Set(list).size).toBe(list.length);
        expect(list).toContain('none');
    });
});

describe('expansionRequirements', () => {
    const entries = (map: ReadonlyMap<string, readonly string[]>) => Object.fromEntries(map);
    const withDirective = (body: string) => buildSchema(`${EXPAND_DIRECTIVE}\n${body}`);

    it('reads the directive per root and keeps a field that names both', () => {
        const requirements = expansionRequirements(
            withDirective(`
                type Query { a: A }
                type A {
                    both: Float @expand(product: ["prices"], search: ["prices", "variations"])
                    productOnly: Float @expand(product: ["images"])
                    searchOnly: Float @expand(search: ["promotions"])
                    plain: ID
                }
            `)
        );

        expect(entries(requirements.product)).toEqual({ 'A.both': ['prices'], 'A.productOnly': ['images'] });
        expect(entries(requirements.search)).toEqual({
            'A.both': ['prices', 'variations'],
            'A.searchOnly': ['promotions'],
        });
    });

    it('merges what two implementations of one interface need into the interface field', () => {
        const requirements = expansionRequirements(
            withDirective(`
                type Query { node: Node }
                interface Node { cost: Float }
                type A implements Node { cost: Float @expand(product: ["prices", "images"]) }
                type B implements Node { cost: Float @expand(product: ["images", "variations"]) }
            `)
        );

        expect(entries(requirements.product)['Node.cost']).toEqual(['prices', 'images', 'variations']);
    });

    it('caches the result per schema object', () => {
        const built = withDirective('type Query { a: Float @expand(product: ["prices"]) }');

        expect(expansionRequirements(built)).toBe(expansionRequirements(built));
    });

    it('treats a schema without the directive as having no requirements', () => {
        const requirements = expansionRequirements(buildSchema('type Query { a: Int }'));

        expect([requirements.product.size, requirements.search.size]).toEqual([0, 0]);
    });

    it.each([
        [
            'a product expansion SCAPI does not know',
            'product: ["promotion"]',
            /Query\.a: @expand product has unknown expansion "promotion"/,
        ],
        [
            'a search expansion SCAPI does not know',
            'search: ["primary_category"]',
            /Query\.a: @expand search has unknown expansion "primary_category"/,
        ],
        [
            '"none", which stands for an empty set',
            'product: ["none"]',
            /Query\.a: @expand product has unknown expansion "none"/,
        ],
        [
            'an argument that is not a list of names, which the schema builder accepts',
            'product: 3',
            /^Query\.a: Argument "@expand\(product:\)" has invalid value/,
        ],
    ])('rejects %s', (_, argument, message) => {
        const broken = withDirective(`type Query { a: Float @expand(${argument}) }`);

        expect(() => expansionRequirements(broken)).toThrow(message);
    });

    it('rejects @expand on an interface field, where it would have no effect', () => {
        const broken = withDirective(`
            type Query { a: Priced }
            interface Priced { price: Float @expand(product: ["prices"]) }
            type Item implements Priced { price: Float }
        `);

        expect(() => expansionRequirements(broken)).toThrow(
            /^Priced\.price: @expand has no effect on an interface field/
        );
    });

    it('reads the directive on the object type that implements an interface', () => {
        const requirements = expansionRequirements(
            withDirective(`
                type Query { a: Priced }
                interface Priced { price: Float }
                type Item implements Priced { price: Float @expand(product: ["prices"]) }
            `)
        );

        expect(entries(requirements.product)).toEqual({ 'Item.price': ['prices'], 'Priced.price': ['prices'] });
    });

    it('merges what several implementing types declare under the interface field', () => {
        const requirements = expansionRequirements(
            withDirective(`
                type Query { a: Priced }
                interface Priced { price: Float }
                type Item implements Priced { price: Float @expand(product: ["prices"], search: ["prices"]) }
                type Bundle implements Priced { price: Float @expand(product: ["bundled_products", "prices"]) }
            `)
        );

        expect(entries(requirements.product)['Priced.price']).toEqual(['prices', 'bundled_products']);
        expect(entries(requirements.search)['Priced.price']).toEqual(['prices']);
    });

    it('keeps the original error as the cause when a directive argument is invalid', () => {
        const broken = withDirective('type Query { a: Float @expand(product: 3) }');

        expect(() => expansionRequirements(broken)).toThrow(expect.objectContaining({ cause: expect.any(Error) }));
    });
});

describe('walkSelection', () => {
    async function visited(source: string, variables?: Record<string, unknown>) {
        const calls: Array<[string, string, boolean, string]> = [];
        const visit: Visit = (...call) => calls.push(call);
        walkSelection(await infoFor(source, variables), 'Product', visit);
        return calls;
    }

    it('reports nested fields with their top-level field', async () => {
        expect(await visited('{ product(id: "1") { name variants { price } } }')).toEqual([
            ['Product', 'name', false, 'name'],
            ['Product', 'variants', false, 'variants'],
            ['Variant', 'price', false, 'variants'],
        ]);
    });

    it('follows inline and named fragments and marks deferred ones', async () => {
        const calls = await visited(`
            query { product(id: "1") { ... on Product @defer { price } ...Images } }
            fragment Images on Product { imageGroups { viewType } }
        `);
        expect(calls).toContainEqual(['Product', 'price', true, 'price']);
        expect(calls).toContainEqual(['ImageGroup', 'viewType', false, 'imageGroups']);
    });

    it('descends into a union and an interface through their type conditions', async () => {
        const calls = await visited(`
            query { product(id: "1") { media { __typename ... on Variant { price } ...Groups } labelled { label ... on Badge { variants { orderable } } } } }
            fragment Groups on ImageGroup { viewType }
        `);
        expect(calls).toEqual([
            ['Product', 'media', false, 'media'],
            ['Variant', 'price', false, 'media'],
            ['ImageGroup', 'viewType', false, 'media'],
            ['Product', 'labelled', false, 'labelled'],
            ['Labelled', 'label', false, 'labelled'],
            ['Badge', 'variants', false, 'labelled'],
            ['Variant', 'orderable', false, 'labelled'],
        ]);
    });

    it('skips introspection fields', async () => {
        const calls = await visited('{ product(id: "1") { __typename name } }');
        expect(calls).toEqual([['Product', 'name', false, 'name']]);
    });

    it.each([
        ['@skip(if: true)', false],
        ['@skip(if: false)', true],
        ['@include(if: false)', false],
        ['@include(if: true)', true],
    ])('honours %s', async (directive, expected) => {
        const calls = await visited(`{ product(id: "1") { name price ${directive} } }`);
        expect(calls.some(([, field]) => field === 'price')).toBe(expected);
    });

    it('reads directive arguments from variables', async () => {
        const source =
            'query ($skip: Boolean!, $defer: Boolean!) { product(id: "1") { price @skip(if: $skip) ... @defer(if: $defer) { name } } }';
        expect(await visited(source, { skip: true, defer: false })).toEqual([['Product', 'name', false, 'name']]);
        expect(await visited(source, { skip: false, defer: true })).toEqual([
            ['Product', 'price', false, 'price'],
            ['Product', 'name', true, 'name'],
        ]);
    });
});

describe('planProduct', () => {
    it('asks for no expansion when only unexpanded fields are selected', async () => {
        expect(planProduct(await infoFor('{ product(id: "1") { id name } }'), null)).toEqual({
            expand: ['none'],
            deferredExpand: ['none'],
            deferredFields: [],
        });
    });

    it('derives expansions from the selected fields and adds explicit ones', async () => {
        const plan = planProduct(await infoFor('{ product(id: "1") { price variants { orderable } } }'), ['links']);
        expect(plan.expand).toEqual(['availability', 'links', 'prices', 'variations']);
        expect(plan.deferredFields).toEqual([]);
    });

    it('moves a field selected only inside @defer to the second request', async () => {
        const plan = planProduct(
            await infoFor('{ product(id: "1") { name ... @defer { imageGroups { viewType } } } }'),
            null
        );
        expect(plan.expand).toEqual(['none']);
        expect(plan.deferredFields).toEqual(['imageGroups']);
        expect(plan.deferredExpand).toEqual(['images']);
    });

    it('widens the first request when the field is also selected up front', async () => {
        const plan = planProduct(
            await infoFor(
                '{ product(id: "1") { price ... @defer { price imageGroups { viewType } } imageGroups { viewType } } }'
            ),
            null
        );
        expect(plan.expand).toEqual(['images', 'prices']);
        expect(plan.deferredFields).toEqual([]);
    });

    it('applies what an implementing type declares to the same field selected through its interface', async () => {
        const plan = planProduct(await infoFor('{ product(id: "1") { details { price } } }'), null);
        expect(plan.expand).toEqual(['prices']);
    });

    it('does not widen the request for an interface field no implementing type declares', async () => {
        const plan = planProduct(await infoFor('{ product(id: "1") { labelled { label } } }'), null);
        expect(plan.expand).toEqual(['none']);
    });

    it('does not defer a field whose expansions the first request already has', async () => {
        const plan = planProduct(
            await infoFor('{ product(id: "1") { variants { price } ... @defer { price } } }'),
            null
        );
        expect(plan.deferredFields).toEqual([]);
    });
});

describe('deferFields', () => {
    it('serves the listed fields from the loaded result and leaves the rest', async () => {
        const load = vi.fn().mockResolvedValue({ price: 5 });
        const result = deferFields({ id: 'a', price: undefined as number | undefined }, ['price'], load);
        expect(result.id).toBe('a');
        expect(load).not.toHaveBeenCalled();
        await expect(result.price).resolves.toBe(5);
    });

    it('answers undefined when the loader yields nothing', async () => {
        const result = deferFields({ price: 1 }, ['price'], () => Promise.resolve(undefined));
        await expect(result.price).resolves.toBeUndefined();
    });

    it('maps a loader failure to a GraphQL error', async () => {
        const result = deferFields({ price: 1 }, ['price'], () => Promise.reject(new Error('boom')));
        await expect(result.price).rejects.toBeDefined();
    });
});

describe('withDeferredProduct', () => {
    const info = (fieldName: string) => ({ fieldName }) as GraphQLResolveInfo;
    const points = ({ price }: { price?: number }) => Math.floor(price ?? 0);
    const wrapped = () =>
        withDeferredProduct({
            Product: { points, pointsViaMember: { resolve: points }, other: points },
            Query: { product: points },
        } as never) as Record<string, Record<string, any>>;

    it('runs the resolver of a deferred field on the product the follow-up loaded', async () => {
        const load = vi.fn().mockResolvedValue({ price: 19.5 });
        const source = deferFields({ id: 'p1' } as { id: string; price?: number }, ['points'], load);
        expect(load).not.toHaveBeenCalled();
        await expect(wrapped().Product.points(source, {}, {}, info('points'))).resolves.toBe(19);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('does the same for a resolver given as a resolve member', async () => {
        const source = deferFields({ id: 'p1' }, ['pointsViaMember'], () => Promise.resolve({ price: 7.9 }));
        await expect(wrapped().Product.pointsViaMember.resolve(source, {}, {}, info('pointsViaMember'))).resolves.toBe(
            7
        );
    });

    it('leaves a field that is not deferred on the first product, without loading', () => {
        const load = vi.fn();
        const source = deferFields({ price: 5 }, ['points'], load);
        expect(wrapped().Product.other(source, {}, {}, info('other'))).toBe(5);
        expect(load).not.toHaveBeenCalled();
    });

    it('leaves a product that has no deferred fields alone', () => {
        expect(wrapped().Product.points({ price: 5 }, {}, {}, info('points'))).toBe(5);
    });

    it('falls back to the first product when the follow-up yields nothing', async () => {
        const source = deferFields({ price: 5 }, ['points'], () => Promise.resolve(undefined));
        await expect(wrapped().Product.points(source, {}, {}, info('points'))).resolves.toBe(5);
    });

    it('maps a failing follow-up like a deferred getter does', async () => {
        const source = deferFields({ price: 5 }, ['points'], () => Promise.reject(new Error('boom')));
        await expect(wrapped().Product.points(source, {}, {}, info('points'))).rejects.toBeDefined();
    });

    it('keeps a Product entry that is neither a function nor a resolver member', () => {
        const result = withDeferredProduct({ Product: { nothing: null } } as never) as Record<string, any>;

        expect(result.Product.nothing).toBeNull();
    });

    it('does not touch other types, scalars or an absent map', () => {
        const scalar = new (class Scalar {})();
        const resolvers = { Query: { product: points }, JSON: scalar };
        const result = withDeferredProduct(resolvers as never) as Record<string, any>;
        expect(result.Query.product).toBe(points);
        expect(result.JSON).toBe(scalar);
        expect(withDeferredProduct(undefined)).toBeUndefined();
    });
});

describe('once', () => {
    it('loads at most once and shares the promise', async () => {
        const load = vi.fn().mockResolvedValue(1);
        const get = once(load);
        await expect(Promise.all([get(), get()])).resolves.toEqual([1, 1]);
        expect(load).toHaveBeenCalledTimes(1);
    });
});
