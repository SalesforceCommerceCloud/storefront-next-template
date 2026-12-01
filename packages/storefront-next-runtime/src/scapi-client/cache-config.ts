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
 * Per-family + per-operation cache configuration.
 *
 * Templates declare these in `config.server.ts` under `commerce.api.scapiCache`.
 * The SDK applies them via {@link setCacheOverrides}.
 *
 * Resolution order at SCAPI call time (last wins):
 *   1. Family default in `cache-key.ts → FAMILY_DEFAULTS`
 *   2. Customer family override (`familyDefaults[family]`)
 *   3. Customer operation override (`operationDefaults['family.op']`)
 *   4. Per-call chainable (`.shared({ freshMs: ... })` etc.)
 *
 * Private families (shopper-baskets, shopper-customers, shopper-orders,
 * shopper-context, shopper-payments, shopper-consents) are unreachable
 * through the closed `BuiltinApiFamily` union. Custom APIs (declared
 * via the template's `customClients` registry) are accepted as
 * arbitrary string keys.
 */

import type { ScapiCacheTier } from '../scapi-client/tiered-promise';

/**
 * Closed list of built-in SCAPI families a customer can override.
 * Excludes private families. Custom APIs (e.g. `loyalty`, `inventory`)
 * are accepted via the open string side of {@link ApiFamily}.
 */
export type BuiltinApiFamily =
    | 'shopper-products'
    | 'shopper-search'
    | 'shopper-promotions'
    | 'shopper-stores'
    | 'shopper-experience'
    | 'shopper-seo'
    | 'shopper-discovery';

/**
 * Cache-config family key. Built-in families autocomplete; custom API
 * names (`'loyalty'`, etc.) are accepted as arbitrary strings via the
 * `(string & {})` literal-preservation trick.
 */
export type ApiFamily = BuiltinApiFamily | (string & {});

/**
 * Override knobs at the family level. Tier is intentionally NOT here —
 * a family-level tier override would let customers turn catalog data
 * (region-shareable) into per-shopper data, which is almost always a
 * mistake. Use per-operation or per-call overrides for tier control.
 */
export interface CacheFamilyOverride {
    /** Duration the entry serves without revalidation (ms). */
    freshMs?: number;
    /** Duration the entry serves while revalidating (ms). */
    staleMs?: number;
    /** When `false`, force the family off the cache. */
    cacheable?: boolean;
}

/**
 * Override knobs at the operation level. Strict superset of family
 * overrides — adds `tier`, which is meaningful at op scope but not
 * family scope.
 */
export interface CacheOperationOverride extends CacheFamilyOverride {
    /**
     * Cache tier override for this specific operation. Sets the
     * default tier whenever the operation is called without an
     * explicit chainable. Per-call `.shared()` / `.realtime()` etc.
     * still win over this default.
     */
    tier?: ScapiCacheTier;
}

/**
 * Operation key — qualified `family.op` form so collisions between
 * families (`shopperBaskets.getBasket` vs custom `loyalty.getBasket`)
 * stay distinct.
 */
export type OperationKey = `${ApiFamily}.${string}`;

/**
 * Top-level cache config block. Lives at `commerce.api.scapiCache` in
 * the template's resolved `AppConfig`.
 *
 * @example
 * ```typescript
 * // config.server.ts → commerce.api
 * scapiCache: {
 *   familyDefaults: {
 *     'shopper-products': { freshMs: 60 * 60_000 },
 *     'shopper-experience': { cacheable: false },
 *     loyalty: { freshMs: 5 * 60_000 },           // custom API
 *   },
 *   operationDefaults: {
 *     'shopper-products.getProduct': { freshMs: 4 * 60 * 60_000 },
 *     'shopper-search.productSearch': { tier: 'segment' },
 *     'loyalty.getPoints': { freshMs: 30_000 },
 *   },
 * }
 * ```
 */
export interface CacheConfig {
    /** Per-family TTL / cacheable overrides. */
    familyDefaults?: Partial<Record<ApiFamily, CacheFamilyOverride>>;
    /**
     * Per-operation overrides — finer-grained than family. Keys take
     * the qualified `family.op` form (e.g. `'shopper-products.getProduct'`).
     */
    operationDefaults?: Partial<Record<OperationKey, CacheOperationOverride>>;
}

// ── Global slots for active overrides ──
//
// Populated once per request via `setCacheOverrides()` (called from
// `LocalCloudflarePlatformContext.fromFetch` in dev, the platform's edge
// wrapper in prod). Read at request time by `resolveCachePolicy()` in
// `cache-key.ts` and the SDK auto-wire path. Held on a global key rather
// than in module variables: the `scapi` and `edge` entries are built
// separately, so each bundle carries its own copy of this module and must
// still read the same overrides.

interface CacheOverrideState {
    family: Partial<Record<string, CacheFamilyOverride>>;
    operation: Partial<Record<string, CacheOperationOverride>>;
}

const STATE_KEY = Symbol.for('@salesforce/storefront-next-runtime/cache-config');
const globalSlots = globalThis as typeof globalThis & { [STATE_KEY]?: CacheOverrideState };
const state: CacheOverrideState = (globalSlots[STATE_KEY] ??= { family: {}, operation: {} });

/**
 * Replace the active overrides. Idempotent — call as many times as
 * needed at init; later calls overwrite earlier ones. Pass empty
 * objects (or omit) to clear.
 */
export function setCacheOverrides(overrides: {
    familyDefaults?: Partial<Record<string, CacheFamilyOverride>>;
    operationDefaults?: Partial<Record<string, CacheOperationOverride>>;
}): void {
    state.family = { ...(overrides.familyDefaults ?? {}) };
    state.operation = { ...(overrides.operationDefaults ?? {}) };
}

/** Read the family-level override for a family, or `undefined`. */
export function getCacheFamilyOverride(family: string): CacheFamilyOverride | undefined {
    return state.family[family];
}

/** Read the operation-level override for a qualified `family.op` key, or `undefined`. */
export function getCacheOperationOverride(operationKey: string): CacheOperationOverride | undefined {
    return state.operation[operationKey];
}

/**
 * Backwards-compat wrapper for callers (LocalCloudflarePlatformContext init,
 * platform edge wrapper) that previously called
 * `setCacheFamilyOverrides`. Forwards into the unified
 * {@link setCacheOverrides} with only the family map populated.
 *
 * @deprecated Use {@link setCacheOverrides} directly.
 */
export function setCacheFamilyOverrides(overrides: Partial<Record<string, CacheFamilyOverride>>): void {
    setCacheOverrides({ familyDefaults: overrides });
}
