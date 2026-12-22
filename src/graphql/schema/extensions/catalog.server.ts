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
 * Catalog extension: product detail, product lists, recommendations, search and categories. Product lookups go through
 * `context.loaders.product` (batched and cached per request); the SCAPI `expand` values come from the operation's
 * selection set (see `scapi/expansions.server.ts`).
 */
import {
    defined,
    deferFields,
    expansionRequirements,
    normalizeExpansions,
    once,
    planProduct,
    SEARCH_EXPANSIONS,
    walkSelection,
} from '@/graphql/scapi/expansions.server';
import { selectCustomAttributes } from '@/graphql/scapi/custom-attributes.server';
import { ARGUMENT_LIMITS, checkMaxItems, checkMaxLength, checkRange } from '@/graphql/scapi/argument-limits.server';
import { badInput } from '@/graphql/scapi/errors.server';
import type { Resolvers } from '@/graphql/generated/resolver-types';
import type { GraphqlContext } from '@/graphql/context/types';
import type { SchemaExtension, ScapiProduct } from '@/graphql/schema/types';

/** Trims ids, drops blanks and duplicates, and keeps first-seen order. */
function cleanIds(ids: readonly string[]): string[] {
    return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
}

type ProductArgs = {
    inventoryIds?: string[] | null;
    expand?: string[] | null;
    allImages?: boolean | null;
    imgTypes?: string | null;
    perPricebook?: boolean | null;
};

/**
 * Rejects product query parameters over their caps before the selection is planned or a loader is called. The product
 * loader enforces the same bounds for every caller of `context.loaders`; this check fails the request earlier.
 */
function checkProductArgs({ expand, inventoryIds, imgTypes }: ProductArgs): void {
    checkMaxItems('expand', expand, ARGUMENT_LIMITS.expansions);
    checkMaxItems('inventoryIds', inventoryIds, ARGUMENT_LIMITS.inventoryIds);
    checkMaxLength('imgTypes', imgTypes, ARGUMENT_LIMITS.imgTypesLength);
}

/** The SCAPI product query parameters a client may set, each sent only when given, plus the site's currency. */
function productQuery(
    { inventoryIds, allImages, imgTypes, perPricebook }: ProductArgs,
    currency: string,
    expand?: readonly string[]
): Record<string, unknown> {
    return defined({ inventoryIds, expand, allImages, imgTypes, perPricebook, currency });
}

const SINGLE_VALUE_REFINEMENTS = new Set(['cgid', 'cgslug', 'price']);
const SYSTEM_REFINEMENTS = new Set([...SINGLE_VALUE_REFINEMENTS, 'orderable_only']);

/**
 * SCAPI `refine` strings: one `attribute=v1|v2` per attribute, plus `orderable_only=true` when requested.
 * Repeated attribute ids are merged and ids and values are sorted, so equal filters yield equal (cacheable) requests.
 */
function refineParameter(
    refinements: readonly { attributeId: string; values: readonly string[] }[] | null | undefined,
    orderableOnly: boolean | null | undefined
): string[] | undefined {
    const groups = new Map<string, Set<string>>();
    for (const { attributeId: rawId, values: rawValues } of refinements ?? []) {
        const trimmedId = rawId.trim();
        if (!trimmedId) badInput('Refinement attributeId must not be empty');
        if (/[=|]/.test(trimmedId)) badInput('Refinement attributeId must not contain = or |');
        const lowerId = trimmedId.toLowerCase();
        if (lowerId === 'orderable_only') {
            badInput('Use the orderableOnly argument instead of an orderable_only refinement');
        }
        const attributeId = SYSTEM_REFINEMENTS.has(lowerId) ? lowerId : trimmedId;
        if (!rawValues.length) badInput(`${attributeId} must contain at least one value`);
        const values = rawValues.map((value) => value.trim());
        if (values.some((value) => !value)) badInput(`${attributeId} values must not be empty`);
        if (values.some((value) => /[=|]/.test(value))) badInput('Refinement values must not contain = or |');
        const group = groups.get(attributeId) ?? new Set<string>();
        for (const value of values) group.add(value);
        groups.set(attributeId, group);
    }
    if (groups.has('cgid') && groups.has('cgslug')) badInput('cgid and cgslug cannot be combined');
    for (const [attributeId, values] of groups) {
        if (SINGLE_VALUE_REFINEMENTS.has(attributeId) && values.size !== 1) {
            badInput(`${attributeId} accepts exactly one value`);
        }
    }
    const refine = [...groups]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([attributeId, values]) => `${attributeId}=${[...values].sort((a, b) => a.localeCompare(b)).join('|')}`);
    if (orderableOnly === true) refine.push('orderable_only=true');
    if (refine.length > ARGUMENT_LIMITS.refinements) {
        badInput(`refine must produce at most ${ARGUMENT_LIMITS.refinements} refinements`);
    }
    if (refine.some((entry) => entry.length > ARGUMENT_LIMITS.refinementLength)) {
        badInput(`Each refinement must be at most ${ARGUMENT_LIMITS.refinementLength} characters`);
    }
    return refine.length ? refine : undefined;
}

function checkLevels(levels: number | null | undefined): 0 | 1 | 2 {
    if (levels !== 0 && levels !== 1 && levels !== 2 && levels != null) badInput('Category levels must be 0, 1 or 2');
    return (levels ?? 0) as 0 | 1 | 2;
}

/**
 * `ProductHit` fields whose availability a second request supplies when they are selected only inside `@defer`. The
 * same list selects the fields the walk postpones and the fields that get a deferred getter, so the two cannot drift.
 */
const DEFERRED_HIT_FIELDS = ['orderable'] as const;

/** A list field that is empty when absent and may still be loading for an `@defer` selection. */
const list =
    <Item>(field: string) =>
    async (parent: Record<string, unknown>): Promise<Item[]> =>
        ((await parent[field]) as Item[] | undefined) ?? [];

const variationValues = ({ variationValues: values }: { variationValues?: Record<string, string> }) =>
    Object.entries(values ?? {}).map(([name, value]) => ({ name, value }));

const customAttributes = (parent: Record<string, unknown>, { keys }: { keys?: string[] | null }) =>
    selectCustomAttributes(parent, keys);

const resolvers: Resolvers<GraphqlContext> = {
    Query: {
        product: async (_root, args, { loaders, siteContext }, info) => {
            checkProductArgs(args);
            const id = args.id.trim();
            if (!id) badInput('Product id must not be blank');
            const plan = planProduct(info, args.expand);
            const fetchProduct = (expand: readonly string[]) =>
                loaders.product.load({ id, query: productQuery(args, siteContext.currency, expand) });
            const data = (await fetchProduct(plan.expand)) as ScapiProduct | null;
            if (!data || !plan.deferredFields.length) return data;
            const full = once(async () => (await fetchProduct(plan.deferredExpand)) as ScapiProduct | null);
            return deferFields(data, plan.deferredFields, async () => (await full()) ?? undefined);
        },
        products: async (_root, args, { loaders, siteContext }, info) => {
            checkMaxItems('ids', args.ids, ARGUMENT_LIMITS.productIds);
            checkProductArgs(args);
            const ids = cleanIds(args.ids);
            if (!ids.length) badInput('Product ids must include at least one non-blank id');
            const plan = planProduct(info, args.expand);
            // The loader batches the ids into getProducts calls and shares its cache with the other fields.
            const fetchProducts = async (expand: readonly string[]) => {
                const query = productQuery(args, siteContext.currency, expand);
                const loaded = await loaders.product.loadMany(ids.map((id) => ({ id, query })));
                return loaded.filter((product) => product !== null) as ScapiProduct[];
            };
            const products = await fetchProducts(plan.expand);
            if (!plan.deferredFields.length) return products;
            const full = once(async () => new Map((await fetchProducts(plan.deferredExpand)).map((p) => [p.id, p])));
            return products.map((product) =>
                deferFields(product, plan.deferredFields, async () => (await full()).get(product.id))
            );
        },
        productRecommendations: async (_root, args, { scapi, siteContext }) => {
            checkMaxLength('id', args.id, ARGUMENT_LIMITS.productIdLength);
            const id = args.id.trim();
            if (!id) badInput('Product id must not be blank');
            const { data } = await scapi.shopperProducts.getProduct({
                params: {
                    path: { id },
                    query: { expand: ['recommendations'], ...productQuery({}, siteContext.currency) } as never,
                },
            });
            return data?.recommendations ?? [];
        },
        productSearch: async (_root, args, { scapi, siteContext }, info) => {
            const { q, refine, orderableOnly, expand, ...rest } = args;
            checkMaxLength('q', q, ARGUMENT_LIMITS.searchText);
            checkMaxLength('sort', rest.sort, ARGUMENT_LIMITS.sortLength);
            checkMaxLength('imgTypes', rest.imgTypes, ARGUMENT_LIMITS.imgTypesLength);
            checkMaxItems('expand', expand, ARGUMENT_LIMITS.expansions);
            checkRange('limit', rest.limit, ARGUMENT_LIMITS.searchLimit);
            checkRange('offset', rest.offset, ARGUMENT_LIMITS.searchOffset);
            // Built once, before any SCAPI call, so a malformed or over-cap filter is rejected up front.
            const refineQuery = refineParameter(refine, orderableOnly);
            const needs = new Set<string>(expand ?? []);
            let deferredAvailability = false;
            const requirements = expansionRequirements(info.schema).search;
            walkSelection(info, 'ProductSearchResult', (typeName, fieldName, deferred) => {
                // Availability needed by any other field goes into the first request, even when that field is
                // selected only inside `@defer`, because only DEFERRED_HIT_FIELDS get a getter below.
                const servedLater =
                    deferred &&
                    typeName === 'ProductHit' &&
                    (DEFERRED_HIT_FIELDS as readonly string[]).includes(fieldName);
                for (const expansion of requirements.get(`${typeName}.${fieldName}`) ?? []) {
                    if (expansion === 'availability' && servedLater) deferredAvailability = true;
                    else needs.add(expansion);
                }
            });
            const search = async (expansions: readonly string[]) => {
                const { data } = await scapi.shopperSearch.productSearch({
                    params: {
                        query: {
                            q: q ?? undefined,
                            ...defined({
                                ...rest,
                                currency: siteContext.currency,
                                expand: expansions,
                                refine: refineQuery,
                            }),
                        } as never,
                    },
                });
                return data;
            };
            const data = await search(normalizeExpansions(SEARCH_EXPANSIONS, needs));
            const result = { ...data, total: data?.total ?? 0, hits: data?.hits ?? [] };
            // Availability selected only inside @defer is fetched by a second request and joined by product id.
            if (!deferredAvailability || needs.has('availability') || !result.hits.length) return result;
            const withAvailability = once(async () => {
                const full = await search(normalizeExpansions(SEARCH_EXPANSIONS, [...needs, 'availability']));
                return new Map((full?.hits ?? []).map((hit) => [hit.productId, hit]));
            });
            return {
                ...result,
                hits: result.hits.map((hit) =>
                    deferFields(hit, DEFERRED_HIT_FIELDS, async () => (await withAvailability()).get(hit.productId))
                ),
            };
        },
        category: async (_root, args, { scapi }) => {
            checkMaxLength('id', args.id, ARGUMENT_LIMITS.categoryIdLength);
            const levels = checkLevels(args.levels);
            const id = args.id.trim();
            if (!id) badInput('Category id must not be blank');
            const { data } = await scapi.shopperProducts.getCategory({ params: { path: { id }, query: { levels } } });
            return data?.id?.trim() ? data : null;
        },
        categories: async (_root, args, { scapi }) => {
            checkMaxItems('ids', args.ids, ARGUMENT_LIMITS.categoryIds, ARGUMENT_LIMITS.categoryIdLength);
            const levels = checkLevels(args.levels);
            const ids = cleanIds(args.ids);
            if (!ids.length) badInput('Category ids must include at least one non-blank id');
            const { data } = await scapi.shopperProducts.getCategories({ params: { query: { ids, levels } } });
            // Each id may be a category id or a slug.
            const byKey = new Map(
                (data?.data ?? []).flatMap((category) =>
                    [category.id, category.slug].flatMap((key) => (key ? [[key, category] as const] : []))
                )
            );
            return ids.flatMap((id) => byKey.get(id) ?? []);
        },
    },
    Product: {
        imageGroups: list('imageGroups'),
        variationAttributes: list('variationAttributes'),
        variants: list('variants'),
        inventories: list('inventories'),
        pageMetaTags: list('pageMetaTags'),
        priceRanges: list('priceRanges'),
        productPromotions: list('productPromotions'),
        tieredPrices: list('tieredPrices'),
        variationValues,
        customAttributes,
    },
    Variant: {
        variationValues,
        productPromotions: list('productPromotions'),
        tieredPrices: list('tieredPrices'),
    },
    ProductHit: {
        imageGroups: list('imageGroups'),
        variationAttributes: list('variationAttributes'),
        variants: list('variants'),
        representedProducts: list('representedProducts'),
        priceRanges: list('priceRanges'),
        productPromotions: list('productPromotions'),
        tieredPrices: list('tieredPrices'),
        customAttributes,
    },
    ImageGroup: { images: list('images'), variationAttributes: list('variationAttributes') },
    ProductSearchResult: {
        refinements: (result) => result.refinements ?? [],
        sortingOptions: (result) => result.sortingOptions ?? [],
    },
    ProductSearchRefinement: { values: (refinement) => refinement.values ?? [] },
    Category: { categories: list('categories'), parentCategoryTree: list('parentCategoryTree') },
    ProductCategory: { parentCategoryTree: list('parentCategoryTree') },
};

export const catalogExtension: SchemaExtension = {
    name: 'catalog',
    typeDefs: /* GraphQL */ `
        extend type Query {
            product(
                id: ID!
                inventoryIds: [String!]
                expand: [String!]
                allImages: Boolean
                imgTypes: String
                perPricebook: Boolean
            ): Product
            products(
                ids: [String!]!
                inventoryIds: [String!]
                expand: [String!]
                allImages: Boolean
                imgTypes: String
                perPricebook: Boolean
            ): [Product!]!
            productRecommendations(id: ID!): [Recommendation!]!
            "Search by \`q\`. \`orderableOnly\` adds SCAPI's orderable_only refinement."
            productSearch(
                q: String
                refine: [ProductSearchRefinementInput!]
                orderableOnly: Boolean
                sort: String
                expand: [String!]
                allImages: Boolean
                imgTypes: String
                perPricebook: Boolean
                limit: Int = 10
                offset: Int = 0
            ): ProductSearchResult!
            category(id: ID!, levels: Int = 0): Category
            categories(ids: [String!]!, levels: Int = 0): [Category!]!
        }
        type Product {
            id: ID!
            name: String
            shortDescription: String
            longDescription: String
            brand: String
            type: ProductType
            price: Float @expand(product: ["prices"])
            currency: String @expand(product: ["prices"])
            minOrderQuantity: Float
            stepQuantity: Float
            primaryCategoryId: String
            primaryCategory: ProductCategory @expand(product: ["primary_category"])
            imageGroups: [ImageGroup!]! @expand(product: ["images"])
            variationAttributes: [VariationAttribute!]! @expand(product: ["variations"])
            variationValues: [VariationValue!]!
            variants: [Variant!]! @expand(product: ["variations"])
            inventory: Inventory @expand(product: ["availability"])
            "Site default plus the stores named by \`inventoryIds\`."
            inventories: [Inventory!]! @expand(product: ["availability"])
            pageDescription: String
            pageMetaTags: [PageMetaTag!]! @expand(product: ["page_meta_tags"])
            slug: String @expand(product: ["slug"])
            ean: String
            manufacturerName: String
            manufacturerSku: String
            priceMax: Float @expand(product: ["prices"])
            pricePerUnit: Float
            priceRanges: [PriceRange!]! @expand(product: ["prices"])
            tieredPrices: [TieredPrice!]! @expand(product: ["prices"])
            productPromotions: [ProductPromotion!]! @expand(product: ["promotions"])
            "The \`c_\` custom attributes named by \`keys\` (all of them without \`keys\`); null when none exist."
            customAttributes(keys: [String!]): JSON
        }
        type ProductCategory {
            id: ID
            name: String
            slug: String
            parentCategoryTree: [CategoryPathEntry!]!
        }
        type CategoryPathEntry {
            id: ID
            name: String
            slug: String
        }
        type PageMetaTag {
            id: String
            type: String
            value: String
        }
        type PriceRange {
            pricebook: String
            minPrice: Float
            maxPrice: Float
        }
        type TieredPrice {
            pricebook: String
            price: Float
            quantity: Float
        }
        type ProductPromotion {
            promotionId: String
            calloutMsg: String
            promotionalPrice: Float
        }
        type ProductType {
            item: Boolean
            master: Boolean
            variant: Boolean
            variationGroup: Boolean
            set: Boolean
            bundle: Boolean
            option: Boolean
        }
        type Image {
            link: String
            disBaseLink: String
            alt: String
            title: String
        }
        type ImageGroup {
            viewType: String
            images: [Image!]!
            "The variation values this group shows, e.g. the color. Empty for the generic group."
            variationAttributes: [VariationAttribute!]! @expand(product: ["images"], search: ["images"])
        }
        type VariationValue {
            name: String!
            value: String
        }
        type VariationAttributeValue {
            name: String
            value: String!
            description: String
            orderable: Boolean @expand(product: ["variations", "availability"], search: ["variations", "availability"])
        }
        type VariationAttribute {
            id: ID!
            name: String
            values: [VariationAttributeValue!]!
        }
        type Variant {
            productId: ID!
            orderable: Boolean @expand(product: ["variations", "availability"], search: ["variations", "availability"])
            price: Float @expand(product: ["variations", "prices"], search: ["variations", "prices"])
            variationValues: [VariationValue!]!
            tieredPrices: [TieredPrice!]! @expand(product: ["variations", "prices"], search: ["variations", "prices"])
            productPromotions: [ProductPromotion!]! @expand(search: ["variations", "promotions"])
        }
        type Inventory {
            id: String
            orderable: Boolean
            ats: Float
            stockLevel: Float
            backorderable: Boolean
            preorderable: Boolean
            inStockDate: String
        }
        type RecommendationType {
            value: Int
            displayValue: String
        }
        type Recommendation {
            name: String
            shortDescription: String
            longDescription: String
            recommendedItemId: String
            recommendationType: RecommendationType
            callToActionText: String
            callToActionUrl: String
        }
        input ProductSearchRefinementInput {
            attributeId: String!
            values: [String!]!
        }
        type ProductSearchResult {
            total: Int!
            limit: Int
            offset: Int
            query: String
            hits: [ProductHit!]!
            refinements: [ProductSearchRefinement!]!
            sortingOptions: [SortingOption!]!
        }
        type ProductHit {
            productId: ID!
            productName: String
            price: Float @expand(search: ["prices"])
            currency: String @expand(search: ["prices"])
            orderable: Boolean @expand(search: ["availability"])
            image: Image @expand(search: ["images"])
            hitType: String
            productType: ProductType
            representedProduct: ProductRef
            representedProducts: [ProductRef!]! @expand(search: ["represented_products"])
            imageGroups: [ImageGroup!]! @expand(search: ["images"])
            variationAttributes: [VariationAttribute!]! @expand(search: ["variations"])
            variants: [Variant!]! @expand(search: ["variations"])
            slug: String @expand(search: ["slug"])
            priceMax: Float @expand(search: ["prices"])
            priceRanges: [PriceRange!]! @expand(search: ["prices"])
            tieredPrices: [TieredPrice!]! @expand(search: ["prices"])
            productPromotions: [ProductPromotion!]! @expand(search: ["promotions"])
            "The \`c_\` custom attributes named by \`keys\` (all of them without \`keys\`); null when none exist."
            customAttributes(keys: [String!]): JSON @expand(search: ["custom_properties"])
        }
        type ProductRef {
            id: ID
        }
        type ProductSearchRefinement {
            attributeId: String!
            label: String
            values: [ProductSearchRefinementValue!]!
        }
        type ProductSearchRefinementValue {
            value: String!
            label: String
            hitCount: Int
            presentationId: String
            values: [ProductSearchRefinementValue!]
        }
        type SortingOption {
            id: String!
            label: String
        }
        type Category {
            id: ID!
            name: String
            pageTitle: String
            pageDescription: String
            description: String
            slug: String
            onlineSubCategoriesCount: Int
            parentCategoryId: String
            parentCategoryTree: [CategoryPathEntry!]!
            image: String
            thumbnail: String
            categories: [Category!]!
        }
    `,
    resolvers,
};
