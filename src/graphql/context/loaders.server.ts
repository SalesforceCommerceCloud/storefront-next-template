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
 * Per-request batching. `createLoaders` is called once per request (see `createContextFactory`) and the result is
 * available to every resolver as `context.loaders`, so lookups issued by different fields, aliases or extensions in one
 * operation share one cache and one SCAPI round trip.
 *
 * `loaders.product` batches product lookups: lookups made in the same tick with the same query parameters
 * (`expand`, `currency`, ...) become one `getProducts` call per 24 ids (SCAPI's limit); a lone lookup stays a
 * `getProduct` call. A product SCAPI does not know resolves to `null`. Other SCAPI failures reject only the lookups
 * of the failed call, as the mapped GraphQL error (see `scapi/errors.server.ts`). A lookup already in flight or settled in
 * the same request is never fetched again.
 *
 * Query parameters are allowlisted and normalised before use (see {@link normalizeProductQuery}); anything else is
 * dropped and an invalid value is a `BAD_USER_INPUT` error. Capping the calls of a request is the job of
 * `createUpstreamCallLimit` (see `middleware/limits.server.ts`), which covers these calls like every other.
 */
import DataLoader from 'dataloader';
import type { AppClients } from '@/scapi';
import { ARGUMENT_LIMITS } from '@/graphql/scapi/argument-limits.server';
import { badInput, isScapiClientError, mapScapiError, scapiErrorCode } from '@/graphql/scapi/errors.server';
import type { ScapiProduct } from '@/graphql/schema/types';
import type { GraphqlLoaders, ProductLookup } from './types';

/** SCAPI's `shopperProducts.getProducts` accepts at most 24 `ids` per request. */
const PRODUCTS_PER_REQUEST = 24;
const MAX_ID_LENGTH = ARGUMENT_LIMITS.productIdLength;
const MAX_EXPANSIONS = ARGUMENT_LIMITS.expansions;
const MAX_INVENTORY_IDS = ARGUMENT_LIMITS.inventoryIds;
const EXPANSION = /^[A-Za-z_]{1,32}$/;
const INVENTORY_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const IMAGE_TYPES = new RegExp(`^[A-Za-z0-9_,-]{1,${ARGUMENT_LIMITS.imgTypesLength}}$`);

const sortedUnique = (values: readonly string[]) => [...new Set(values)].sort();

function stringList(name: string, value: unknown, pattern: RegExp, max: number): string[] {
    if (!Array.isArray(value) || value.length > max || !value.every((v) => typeof v === 'string' && pattern.test(v))) {
        badInput(`${name} must be a list of at most ${max} well-formed values`);
    }
    return sortedUnique(value);
}

/**
 * The SCAPI product query parameters a lookup may carry, validated and canonical: `expand` and `inventoryIds` sorted
 * and deduplicated, `currency` upper-cased. Parameters that are not listed here, and null or undefined values, are
 * dropped.
 * @throws a `BAD_USER_INPUT` GraphQL error for a malformed value
 */
export function normalizeProductQuery(query: ProductLookup['query']): Record<string, unknown> {
    const given = query ?? {};
    const normalized: Record<string, unknown> = {};
    const has = (name: string) => given[name] !== undefined && given[name] !== null;
    if (has('allImages')) {
        if (typeof given.allImages !== 'boolean') badInput('allImages must be a boolean');
        normalized.allImages = given.allImages;
    }
    if (has('currency')) {
        if (typeof given.currency !== 'string' || !/^[A-Za-z]{3}$/.test(given.currency)) {
            badInput('currency must be a three letter ISO 4217 code');
        }
        normalized.currency = given.currency.toUpperCase();
    }
    if (has('expand')) normalized.expand = stringList('expand', given.expand, EXPANSION, MAX_EXPANSIONS);
    if (has('imgTypes')) {
        if (typeof given.imgTypes !== 'string' || !IMAGE_TYPES.test(given.imgTypes)) badInput('imgTypes is malformed');
        normalized.imgTypes = given.imgTypes;
    }
    if (has('inventoryIds')) {
        normalized.inventoryIds = stringList('inventoryIds', given.inventoryIds, INVENTORY_ID, MAX_INVENTORY_IDS);
    }
    if (has('perPricebook')) {
        if (typeof given.perPricebook !== 'boolean') badInput('perPricebook must be a boolean');
        normalized.perPricebook = given.perPricebook;
    }
    return normalized;
}

function normalizeLookup({ id, query }: ProductLookup): { id: string; query: Record<string, unknown> } {
    if (typeof id !== 'string' || !id.trim() || id.length > MAX_ID_LENGTH) {
        badInput(`Product id must be between 1 and ${MAX_ID_LENGTH} characters`);
    }
    return { id: id.trim(), query: normalizeProductQuery(query) };
}

type NormalizedLookup = ReturnType<typeof normalizeLookup>;

const querySignature = (query: NormalizedLookup['query']) =>
    JSON.stringify(Object.entries(query).sort(([a], [b]) => a.localeCompare(b)));

const lookupKey = ({ id, query }: NormalizedLookup) => `${id}|${querySignature(query)}`;

function asError(error: unknown): Error {
    const mapped = mapScapiError(error);
    return mapped instanceof Error ? mapped : new Error(String(mapped), { cause: mapped });
}

/** Loads one group of ids that share query parameters. */
async function fetchGroup(
    scapi: AppClients,
    ids: readonly string[],
    query: NormalizedLookup['query']
): Promise<Map<string, ScapiProduct | Error | null>> {
    const results = new Map<string, ScapiProduct | Error | null>();
    const single = async (id: string) => {
        try {
            const { data } = await scapi.shopperProducts.getProduct({
                params: { path: { id }, query },
            });
            results.set(id, data ?? null);
        } catch (error) {
            const notFound = isScapiClientError(error) && scapiErrorCode(error.status) === 'NOT_FOUND';
            results.set(id, notFound ? null : asError(error));
        }
    };
    if (ids.length === 1) {
        await single(ids[0] as string);
        return results;
    }
    const chunks: string[][] = [];
    for (let index = 0; index < ids.length; index += PRODUCTS_PER_REQUEST) {
        chunks.push(ids.slice(index, index + PRODUCTS_PER_REQUEST));
    }
    await Promise.all(
        chunks.map(async (chunk) => {
            try {
                const { data } = await scapi.shopperProducts.getProducts({
                    params: { query: { ids: chunk, ...query } },
                });
                for (const product of data?.data ?? []) results.set(product.id, product);
                for (const id of chunk) if (!results.has(id)) results.set(id, null);
            } catch (error) {
                for (const id of chunk) results.set(id, asError(error));
            }
        })
    );
    return results;
}

/** Creates the loaders for one request over its SCAPI clients. */
export function createLoaders(scapi: AppClients): GraphqlLoaders {
    const loader = new DataLoader<NormalizedLookup, ScapiProduct | null, string>(
        async (lookups) => {
            const groups = new Map<string, { query: NormalizedLookup['query']; ids: Set<string> }>();
            for (const { id, query } of lookups) {
                const signature = querySignature(query);
                const group = groups.get(signature) ?? { query, ids: new Set<string>() };
                group.ids.add(id);
                groups.set(signature, group);
            }
            const fetched = new Map<string, Map<string, ScapiProduct | Error | null>>();
            await Promise.all(
                [...groups].map(async ([signature, { ids, query }]) => {
                    fetched.set(signature, await fetchGroup(scapi, [...ids].sort(), query));
                })
            );
            return lookups.map(
                ({ id, query }) => fetched.get(querySignature(query))?.get(id) ?? (null as ScapiProduct | null)
            );
        },
        { cacheKeyFn: lookupKey, maxBatchSize: PRODUCTS_PER_REQUEST * 4 }
    );
    return {
        product: {
            load: async (lookup) => await loader.load(normalizeLookup(lookup)),
            loadMany: async (lookups) => {
                const products = await loader.loadMany(lookups.map(normalizeLookup));
                const failure = products.find((entry): entry is Error => entry instanceof Error);
                if (failure) throw failure;
                return products as (ScapiProduct | null)[];
            },
        },
    };
}
