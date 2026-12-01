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
 * TieredPromise — a deferred thenable returned by every SCAPI client
 * method call. Two call shapes:
 *
 * ```ts
 * // 1. Default tier — applies the platform's per-operation default:
 * const basket = await clients.shopperBaskets.getBasket({ ... });
 *
 * // 2. Per-call tier override — chain a tier method before awaiting:
 * const basket = await clients.shopperBaskets.getBasket({ ... }).realtime();
 *
 * // 3. Tier + TTL override:
 * const products = await clients.shopperProducts.getProduct({ ... })
 *     .shared({ freshMs: 60 * 60_000, staleMs: 4 * 60 * 60_000 });
 *
 * // 4. Segment — platform-derived personalization group, with an
 * //    optional TTL override. There is no caller-supplied group id;
 * //    cache-key material is exclusively server-resolved:
 * const promos = await clients.shopperPromotions.getPromotions({ ... })
 *     .segment();
 * const promos = await clients.shopperPromotions.getPromotions({ ... })
 *     .segment({ freshMs: 5 * 60_000 });
 * ```
 *
 * Aliases (read more naturally at the call site):
 *
 *   - `.regional(...)` ↔ `.shared(...)`
 *   - `.group(...)` ↔ `.segment(...)`
 *   - `.privateCache(...)` ↔ `.session(...)`
 *   - `.nocache()` ↔ `.realtime()`
 *
 * Key property: the underlying fetch is DEFERRED until either `.then()`
 * (implicit via `await`) or a tier method is called. This avoids the
 * classic `marker(await call())` bug where the request has already
 * left by the time the tier hint is applied.
 *
 * Memoization:
 *
 *   - `.then()` (or `await`) triggers the fetch with the platform
 *     default tier. Calling `.then()` multiple times returns the same
 *     resolved value without re-fetching.
 *   - A tier method triggers the fetch with the requested tier
 *     (and any TTL overrides).
 *   - Only ONE tier can be selected per call. Calling a second tier
 *     method (whether the same or different) after the first throws.
 *     Calling a tier method after awaiting throws for the same reason.
 */

/**
 * SCAPI cache tier — narrowed form passed down to the edge cache.
 * The four buckets the platform supports.
 */
export type ScapiCacheTier = 'shared' | 'segment' | 'session' | 'realtime';

/**
 * Optional overrides that any cached tier accepts. TTL values are in
 * milliseconds.
 *
 * Honored, in both directions, for every API family EXCEPT the
 * shopper-private ones (orders, customers, baskets, context, consents,
 * payments — `isPrivateFamily`) — those ignore any override outright
 * (debug-logged on the platform) because `fetchScapi` never caches PII
 * regardless of what a caller asks for. Also ignored for non-GET calls
 * and for the `realtime`/`session` tiers, which are a cache bypass. A
 * honored override is clamped by the platform rather than rejected
 * outright.
 *
 * `freshMs` alone: `staleMs` defaults to that same (clamped) value — no
 * extra stale-while-revalidate runway is appended on top of it.
 * `freshMs <= 0`: don't cache this call. `staleMs` alone: the
 * platform's own fresh window is left untouched (it's platform-trusted,
 * not subject to the caller cap); `staleMs` is clamped to be at least
 * that fresh window.
 */
export interface TierOverride {
    /** Duration the entry serves without revalidation, in ms. */
    freshMs?: number;
    /** Total entry lifetime in ms, fresh window included — NOT an additional stale-while-revalidate window stacked after `freshMs`. Defaults to `freshMs`. */
    staleMs?: number;
}

/**
 * Promise-shaped thenable with tier-override methods. Each tier method
 * launches the underlying fetch with the chosen tier and resolves to a
 * regular `Promise<T>` — once a tier is chosen there's no further
 * chaining.
 */
export interface TieredPromise<T> extends Promise<T> {
    /** Region-wide cache, any shopper. */
    shared(overrides?: TierOverride): Promise<T>;
    /** Alias for {@link shared}. */
    regional(overrides?: TierOverride): Promise<T>;

    /**
     * Personalization-segmented cache. The platform derives the
     * personalization group from the request context — there is no
     * caller-supplied group id; cache-key material is exclusively
     * server-resolved.
     */
    segment(overrides?: TierOverride): Promise<T>;
    /** Alias for {@link segment}. */
    group(overrides?: TierOverride): Promise<T>;

    /**
     * Bypass cache entirely, same as {@link realtime} — the platform
     * has no backing store for a `session`-scoped SCAPI cache (no TTL
     * knobs apply).
     */
    session(overrides?: TierOverride): Promise<T>;
    /** Alias for {@link session} — reads as "private to this shopper". */
    privateCache(overrides?: TierOverride): Promise<T>;

    /** Bypass cache entirely. No TTL knobs apply. */
    realtime(): Promise<T>;
    /** Alias for {@link realtime} — reads as "skip cache". */
    nocache(): Promise<T>;
}

/**
 * Launcher callback: given an optional tier and optional overrides,
 * perform the underlying fetch and return the result promise.
 *
 * `tier === undefined` means "caller did not override — let the SDK
 * apply the platform's per-operation default."
 */
export type TieredLauncher<T> = (tier: ScapiCacheTier | undefined, overrides?: TierOverride) => Promise<T>;

/**
 * Build a TieredPromise around a launcher. The returned object is both
 * awaitable (behaves like `Promise<T>`) and has tier-selector methods.
 *
 *   - First access to `.then`/`.catch`/`.finally` launches with no
 *     explicit tier (platform default applies).
 *   - First tier-method call launches with that tier (and any
 *     overrides).
 *   - Once launched, further tier-method calls throw.
 *   - `.then()` after launch re-uses the stored promise (no double
 *     fetch).
 */
export function createTieredPromise<T>(launcher: TieredLauncher<T>): TieredPromise<T> {
    let launched = false;
    let resolved: Promise<T> | null = null;
    let chosenTier: ScapiCacheTier | undefined;

    function launch(tier: ScapiCacheTier | undefined, overrides?: TierOverride): Promise<T> {
        if (launched) {
            throw new Error(
                `TieredPromise: tier already set to "${chosenTier ?? '(default)'}". ` +
                    `Cannot change to "${tier ?? '(default)'}" after the request has been dispatched. ` +
                    `Call at most one of .shared/.segment/.session/.realtime (or aliases) per operation, ` +
                    `and do so before awaiting the result.`
            );
        }
        launched = true;
        chosenTier = tier;
        resolved = launcher(tier, overrides);
        return resolved;
    }

    function ensureLaunchedForAwait(): Promise<T> {
        if (!launched) {
            launched = true;
            chosenTier = undefined;
            resolved = launcher(undefined);
        }
        return resolved as Promise<T>;
    }

    const sharedFn = (overrides?: TierOverride): Promise<T> => launch('shared', overrides);
    const sessionFn = (overrides?: TierOverride): Promise<T> => launch('session', overrides);
    const realtimeFn = (): Promise<T> => launch('realtime');
    const segmentFn = (overrides?: TierOverride): Promise<T> => launch('segment', overrides);

    const obj: TieredPromise<T> = {
        // Promise surface — delegate to the (lazily resolved) underlying promise.
        then<TResult1 = T, TResult2 = never>(
            onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
            onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
        ): Promise<TResult1 | TResult2> {
            return ensureLaunchedForAwait().then(onfulfilled, onrejected);
        },
        catch<TResult = never>(
            onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null
        ): Promise<T | TResult> {
            return ensureLaunchedForAwait().catch(onrejected);
        },
        finally(onfinally?: (() => void) | null): Promise<T> {
            return ensureLaunchedForAwait().finally(onfinally);
        },

        // Canonical tier names.
        shared: sharedFn,
        segment: segmentFn,
        session: sessionFn,
        realtime: realtimeFn,

        // Aliases — same launcher, different name at the call site.
        regional: sharedFn,
        group: segmentFn,
        privateCache: sessionFn,
        nocache: realtimeFn,

        get [Symbol.toStringTag]() {
            return 'Promise';
        },
    };

    return obj;
}

/**
 * Type transformer — maps any `(...args) => Promise<U>` method to
 * `(...args) => TieredPromise<U>`. Leaves non-method properties
 * unchanged. Applied at the client-wrap site so autocomplete shows
 * `.shared()` / `.realtime()` / aliases on every SCAPI method's return.
 */
export type Tiered<T> = {
    [K in keyof T]: T[K] extends (...args: infer A) => Promise<infer U> ? (...args: A) => TieredPromise<U> : T[K];
};
