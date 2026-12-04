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
 * Selection-driven SCAPI expansion planning, shared by every extension that returns products. A resolver asks which SCAPI
 * `expand` values the operation's selection set needs instead of always requesting everything:
 *
 * - {@link planProduct} for fields of the GraphQL `Product` type (root fields `product`, `products`, ...);
 * - {@link walkSelection} plus {@link normalizeExpansions} for other roots (see the catalog's `productSearch`).
 *
 * Fields selected only inside `@defer` stay out of the first request; {@link deferFields} serves them from a second,
 * wider request that is made at most once ({@link once}).
 *
 * To make a new GraphQL field depend on an expansion, annotate it in the SDL that defines it:
 * `price: Float @expand(product: ["prices"], search: ["prices"])` (see {@link expansionRequirements}).
 */
import {
    getDirectiveValues,
    getNamedType,
    isInterfaceType,
    isObjectType,
    Kind,
    type DirectiveNode,
    type FragmentDefinitionNode,
    type GraphQLCompositeType,
    type GraphQLField,
    type GraphQLInterfaceType,
    type GraphQLObjectType,
    type GraphQLResolveInfo,
    type GraphQLSchema,
    type SelectionSetNode,
} from 'graphql';
import type { IResolvers } from '@graphql-tools/utils';
import { mapScapiError } from './errors.server';
import type { ExpansionRequirements, ProductExpansion, ProductPlan, SearchExpansion, Visit } from './types';

/** The keys of `values` that are neither undefined nor null, so SCAPI only sees what the client asked for. */
export function defined<T extends Record<string, unknown>>(values: T): Partial<T> {
    return Object.fromEntries(
        Object.entries(values).filter(([, value]) => value !== undefined && value !== null)
    ) as Partial<T>;
}

/** The `expand` values a product request accepts; `none` stands for an empty set. */
export const PRODUCT_EXPANSIONS = [
    'none',
    'availability',
    'bundled_products',
    'enrichment',
    'images',
    'links',
    'options',
    'page_meta_tags',
    'prices',
    'primary_category',
    'promotions',
    'recommendations',
    'set_products',
    'shipping_methods',
    'slug',
    'variations',
] as const satisfies readonly ProductExpansion[];

/** The `expand` values a search request accepts; `none` stands for an empty set. */
export const SEARCH_EXPANSIONS = [
    'none',
    'availability',
    'custom_properties',
    'images',
    'page_meta_tags',
    'prices',
    'promotions',
    'represented_products',
    'slug',
    'variations',
] as const satisfies readonly SearchExpansion[];

const requirementsBySchema = new WeakMap<GraphQLSchema, ExpansionRequirements>();

/**
 * Reads the `@expand(product, search)` directives of `schema` (declared in `schema/schema.server.ts`). The result is cached
 * per schema object, so pass `info.schema`; field middleware instruments the schema, and each object is read once.
 * An object type's requirement also applies to the same field of each interface it implements, so a selection through
 * the interface asks for what any implementation needs.
 * @throws {Error} Naming the field, when an argument is not a list of names, holds an expansion the SCAPI request does
 * not accept, or sits on an interface field (only object-type fields are read).
 */
export function expansionRequirements(schema: GraphQLSchema): ExpansionRequirements {
    const cached = requirementsBySchema.get(schema);
    if (cached) return cached;
    const product = new Map<string, readonly ProductExpansion[]>();
    const search = new Map<string, readonly SearchExpansion[]>();
    const definition = schema.getDirective('expand');
    if (definition) {
        const roots = [
            { argument: 'product', allowed: PRODUCT_EXPANSIONS as readonly string[], into: product },
            { argument: 'search', allowed: SEARCH_EXPANSIONS as readonly string[], into: search },
        ] as const;
        for (const type of Object.values(schema.getTypeMap())) {
            if (!isObjectType(type) && !isInterfaceType(type)) continue;
            for (const field of Object.values(type.getFields())) {
                const where = `${type.name}.${field.name}`;
                let values: Record<string, unknown> | undefined;
                try {
                    values = field.astNode ? getDirectiveValues(definition, field.astNode) : undefined;
                } catch (error) {
                    throw new Error(`${where}: ${(error as Error).message}`, { cause: error });
                }
                if (!values) continue;
                if (isInterfaceType(type)) {
                    throw new Error(
                        `${where}: @expand has no effect on an interface field; declare it on the object type`
                    );
                }
                for (const { argument, allowed, into } of roots) {
                    const expansions = values[argument] as readonly string[] | undefined;
                    if (!expansions) continue;
                    // `none` stands for an empty set; it is never a requirement.
                    const unknown = expansions.find(
                        (expansion) => expansion === 'none' || !allowed.includes(expansion)
                    );
                    if (unknown !== undefined) {
                        throw new Error(`${where}: @expand ${argument} has unknown expansion "${unknown}"`);
                    }
                    const target = into as Map<string, readonly string[]>;
                    target.set(where, expansions);
                    // A field selected through an interface may resolve to this type, so it needs what this type needs.
                    for (const parent of type.getInterfaces()) {
                        const key = `${parent.name}.${field.name}`;
                        target.set(key, [...new Set([...(target.get(key) ?? []), ...expansions])]);
                    }
                }
            }
        }
    }
    const result = { product, search };
    requirementsBySchema.set(schema, result);
    return result;
}

/**
 * The `allowed` expansions among `expansions`, deduplicated and sorted alphabetically, so equal sets always make the
 * same SCAPI request whatever order the fields were selected in. `none` is dropped next to real expansions and answered
 * for an empty set.
 */
export function normalizeExpansions<T extends string>(allowed: readonly T[], expansions: Iterable<string>): T[] {
    const wanted = new Set(expansions);
    const real = allowed.filter((expansion) => expansion !== 'none' && wanted.has(expansion)).sort();
    return real.length ? real : (['none'] as T[]);
}

/**
 * Walks the selection under a root field, following aliases, fragments, `@skip`/`@include` and `@defer`, and calls
 * `visit` for each field with the field that sits directly under the root.
 */
export function walkSelection(info: GraphQLResolveInfo, rootTypeName: string, visit: Visit): void {
    const variables = info.variableValues.coerced;
    const argument = (directive: DirectiveNode | undefined) => {
        const node = directive?.arguments?.find((entry) => entry.name.value === 'if')?.value;
        if (!node) return undefined;
        return node.kind === Kind.VARIABLE ? variables[node.name.value] : node.kind === Kind.BOOLEAN && node.value;
    };
    const directive = (selection: { directives?: readonly DirectiveNode[] }, name: string) =>
        selection.directives?.find((entry) => entry.name.value === name);
    const isExcluded = (selection: { directives?: readonly DirectiveNode[] }) => {
        const skip = directive(selection, 'skip');
        const include = directive(selection, 'include');
        return (
            (skip !== undefined && argument(skip) === true) || (include !== undefined && argument(include) === false)
        );
    };
    const isDeferred = (selection: { directives?: readonly DirectiveNode[] }) => {
        const defer = directive(selection, 'defer');
        return defer !== undefined && argument(defer) !== false;
    };

    // The document is validated before any resolver runs, so every field, type condition and fragment spread below
    // exists and is composite where it has a selection set; the casts only tell TypeScript what validation guarantees.
    const select = (
        set: SelectionSetNode,
        parent: GraphQLCompositeType,
        deferred: boolean,
        topField?: string
    ): void => {
        for (const selection of set.selections) {
            if (isExcluded(selection)) continue;
            if (selection.kind === Kind.FIELD) {
                const name = selection.name.value;
                // Only `__typename` can be selected on a union, and introspection fields are skipped here.
                if (name.startsWith('__')) continue;
                visit(parent.name, name, deferred, topField ?? name);
                if (selection.selectionSet) {
                    const field = (parent as GraphQLObjectType | GraphQLInterfaceType).getFields()[
                        name
                    ] as GraphQLField<unknown, unknown>;
                    select(
                        selection.selectionSet,
                        getNamedType(field.type) as GraphQLCompositeType,
                        deferred,
                        topField ?? name
                    );
                }
            } else if (selection.kind === Kind.INLINE_FRAGMENT) {
                const condition = selection.typeCondition?.name.value;
                const type = condition ? (info.schema.getType(condition) as GraphQLCompositeType) : parent;
                select(selection.selectionSet, type, deferred || isDeferred(selection), topField);
            } else {
                const fragment = info.fragments[selection.name.value] as FragmentDefinitionNode;
                const type = info.schema.getType(fragment.typeCondition.name.value) as GraphQLCompositeType;
                select(fragment.selectionSet, type, deferred || isDeferred(selection), topField);
            }
        }
    };

    const root = info.schema.getType(rootTypeName) as GraphQLCompositeType;
    for (const node of info.fieldNodes) select(node.selectionSet as SelectionSetNode, root, false);
}

/**
 * Derives the SCAPI `expand` values from the product fields the operation selects. A field selected only inside
 * `@defer` stays out of the first request and is served by a second one; a nested `@defer` inside a field that is
 * also selected up front widens the first request.
 */
export function planProduct(info: GraphQLResolveInfo, explicit: readonly string[] | null | undefined): ProductPlan {
    const initial = new Set<string>(explicit ?? []);
    const synchronousFields = new Set<string>();
    const deferredNeeds = new Map<string, Set<string>>();
    const requirements = expansionRequirements(info.schema).product;
    walkSelection(info, 'Product', (typeName, fieldName, deferred, topField) => {
        if (typeName === 'Product' && fieldName === topField && !deferred) synchronousFields.add(topField);
        const needs = requirements.get(`${typeName}.${fieldName}`);
        if (!needs) return;
        if (!deferred) return needs.forEach((expansion) => initial.add(expansion));
        const field = deferredNeeds.get(topField) ?? new Set<string>();
        needs.forEach((expansion) => field.add(expansion));
        deferredNeeds.set(topField, field);
    });
    const deferredExpand = new Set(initial);
    const deferredFields: string[] = [];
    for (const [field, needs] of deferredNeeds) {
        if (synchronousFields.has(field)) needs.forEach((expansion) => initial.add(expansion));
        else if ([...needs].some((expansion) => !initial.has(expansion))) deferredFields.push(field);
    }
    for (const field of deferredFields) deferredNeeds.get(field)?.forEach((expansion) => deferredExpand.add(expansion));
    return {
        expand: normalizeExpansions(PRODUCT_EXPANSIONS, initial),
        deferredExpand: normalizeExpansions(PRODUCT_EXPANSIONS, deferredExpand),
        deferredFields,
    };
}

const DEFERRED = Symbol('deferred product fields');

interface DeferredFields {
    fields: ReadonlySet<string>;
    load: () => Promise<Record<string, unknown> | undefined>;
}

/**
 * Replaces `fields` of `source` with getters that wait for `load` and read the field from its result. A resolver that
 * computes such a field from other product data runs on the loaded product instead, see {@link withDeferredProduct}.
 */
export function deferFields<T extends Record<string, unknown>>(
    source: T,
    fields: readonly string[],
    load: () => Promise<Record<string, unknown> | undefined>
): T {
    const result: Record<string, unknown> = { ...source };
    for (const field of fields) {
        Object.defineProperty(result, field, {
            enumerable: true,
            get: () =>
                load().then(
                    (full) => full?.[field],
                    (error: unknown) => Promise.reject(mapScapiError(error))
                ),
        });
    }
    Object.defineProperty(result, DEFERRED, { value: { fields: new Set(fields), load } satisfies DeferredFields });
    return result as T;
}

type ProductResolver = (source: unknown, args: unknown, context: unknown, info: GraphQLResolveInfo) => unknown;

/**
 * Wraps the `Product` field resolvers in `resolvers` so a field {@link deferFields} deferred is resolved on the product
 * the second request loaded. Without it a resolver that computes the field (e.g. from `price`) would read the first
 * response, which lacks the data the field's `@expand` names. Other fields, types and scalars are left as they are.
 */
export function withDeferredProduct<TContext>(
    resolvers: IResolvers<unknown, TContext> | undefined
): IResolvers<unknown, TContext> | undefined {
    const product = resolvers?.Product;
    if (!resolvers || !product || Object.getPrototypeOf(product) !== Object.prototype) return resolvers;
    const onLoadedProduct =
        (resolve: ProductResolver): ProductResolver =>
        (source, args, context, info) => {
            const deferred = (source as { [DEFERRED]?: DeferredFields } | null)?.[DEFERRED];
            if (!deferred?.fields.has(info.fieldName)) return resolve(source, args, context, info);
            return deferred.load().then(
                (full) => resolve(full ?? source, args, context, info),
                (error: unknown) => Promise.reject(mapScapiError(error))
            );
        };
    const wrapField = (field: unknown) => {
        if (typeof field === 'function') return onLoadedProduct(field as ProductResolver);
        const resolve = (field as { resolve?: unknown } | null)?.resolve;
        return typeof resolve === 'function'
            ? { ...(field as object), resolve: onLoadedProduct(resolve as ProductResolver) }
            : field;
    };
    return {
        ...resolvers,
        Product: Object.fromEntries(Object.entries(product).map(([name, field]) => [name, wrapField(field)])),
    } as IResolvers<unknown, TContext>;
}

/** Calls `load` at most once, on first use. */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
    let pending: Promise<T> | undefined;
    return () => (pending ??= load());
}
