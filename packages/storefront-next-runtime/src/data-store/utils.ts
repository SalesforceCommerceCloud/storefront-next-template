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

import { type MiddlewareFunction, type RouterContextProvider, createContext } from 'react-router';
import { type Span, SpanStatusCode, type Tracer } from '@opentelemetry/api';
import {
    DataStore,
    DataStoreNotFoundError,
    DataStoreServiceError,
    DataStoreUnavailableError,
} from '@salesforce/mrt-utilities/data-store';
import { siteContext } from '../site-context';
import { supportsDataStore } from '../runtime/capabilities';
import { type DataStoreLogger, getDataStoreLogger } from './logger-context';
import { getDataStoreTracer } from './tracer-context';
import { readDataStoreCache, writeDataStoreCache } from './entry-cache';

/**
 * Span name for a single data-store entry resolution through {@link loadDataStoreEntry}.
 *
 * Static and low-cardinality (in the `sfnext.*` operation namespace shared by the other
 * platform spans) so traces aggregate by operation. The span wraps the whole funnel — the
 * L1 cache check plus the underlying fetch — so its duration is the end-to-end cost a caller
 * pays to resolve an entry, and a cache hit is visible as a fast span with `data_store.cached`.
 *
 * The span deliberately carries NO storage-backend detail (no DynamoDB, table name, operation,
 * or raw error): traces may be customer-visible, and the underlying `DataStore.getEntry` already
 * collapses backend failures into a generic {@link DataStoreServiceError} before they reach here.
 * Only backend-neutral outcome signals (`cached` / `resolved`) and a generic error status are set.
 */
const LOAD_ENTRY_SPAN_NAME = 'sfnext.data_store.load';

export type DataStoreContextKey<T> = ReturnType<typeof createContext<T | null>>;

export type DataStoreEntryKey = string | ((context: Readonly<RouterContextProvider>) => string);

export type DataStoreEntry<TValue = unknown> = {
    value?: TValue;
};

/**
 * Options for {@link createDataStoreMiddleware} and {@link createLazyDataStoreMiddleware}.
 *
 * @typeParam T - The shape stored in `context` after the entry is fetched and transformed.
 */
export type DataStoreMiddlewareOptions<T> = {
    /**
     * The data store entry key, or a function that derives it from request context (used
     * for site-scoped keys — see {@link prefixWithSiteId}).
     */
    entryKey: DataStoreEntryKey;
    /**
     * The React Router context the resolved value is written to. Create one with
     * {@link createDataStoreContext}.
     */
    context: DataStoreContextKey<T>;
    /**
     * Optional projection from the raw entry value to the typed shape stored in context.
     * Defaults to the identity function (the raw value cast to `T`). Throws from this
     * function propagate to the caller; do not use it as a place to handle data-store
     * errors.
     */
    transform?: (value: Record<string, unknown>) => T;
    /**
     * How the middleware reacts when the data store cannot serve the entry
     * (`DataStoreUnavailableError` or `DataStoreServiceError`). `DataStoreNotFoundError`
     * is always handled gracefully and ignores this setting.
     *
     * - `'throw'` *(factory default)*: rethrow with a stable error message. Use when the
     *   entry is required and a failure should surface as a 5xx.
     * - `'fallback'`: warn and resolve to {@link DataStoreMiddlewareOptions.fallbackValue}
     *   (or the missing state if no fallback is configured). Use for optional preferences
     *   where graceful degradation is preferred.
     *
     * The four built-in middlewares (`customSitePreferencesMiddleware`, etc.) override
     * this default to `'fallback'` so the storefront stays up during transient outages,
     * and expose `SFNEXT_DATA_STORE_UNAVAILABLE_MODE=throw` as an opt-in escape hatch.
     */
    onUnavailable?: 'throw' | 'fallback';
    /**
     * Value to populate the context with when `onUnavailable === 'fallback'` and the data
     * store fetch fails. Either a constant or a function that derives the value from the
     * router context and the failure reason (useful for fallbacks that need request-scoped
     * information). When omitted, the middleware leaves the context unset on failure
     * (downstream consumers see the context's default value, typically `null`).
     *
     * A function may be async and may read an alternate source, for example when the data store is `'unavailable'`
     * because the app is not hosted on Managed Runtime. Wrap a value from an alternate source in
     * {@link AlternateSourceValue} to use it as the entry's value without the fallback warning. A function that
     * throws resolves to the missing state.
     *
     * On runtimes without Data Store access (see `supportsDataStore`), the Data Store is not called and the fallback
     * resolves with reason `'unavailable'` regardless of `onUnavailable`, without the fallback warning.
     */
    fallbackValue?: DataStoreFallbackValue<T>;
};

/**
 * Why the data store could not serve an entry: `'unavailable'` when the data store is not configured
 * (`DataStoreUnavailableError`, for example off Managed Runtime), `'service-error'` when a configured data store
 * request fails (`DataStoreServiceError`).
 */
export type DataStoreFailureReason = 'unavailable' | 'service-error';

export type DataStoreFallbackValue<T> = T | DataStoreFallbackFunction<T>;

type DataStoreFallbackFunction<T> = (
    context: Readonly<RouterContextProvider>,
    reason: DataStoreFailureReason
) => T | AlternateSourceValue<T> | Promise<T | AlternateSourceValue<T>>;

/**
 * Marks a {@link DataStoreMiddlewareOptions.fallbackValue} result that came from an alternate source rather than a
 * static default. The value is used as the entry's value, and no fallback warning is logged.
 */
export class AlternateSourceValue<T> {
    constructor(readonly value: T) {}
}

/**
 * Creates a typed React Router context for data store entries.
 *
 * Initializes the context with `null` so middleware can populate it during requests.
 *
 * @returns React Router context key for data store values
 */
export function createDataStoreContext<T>(): DataStoreContextKey<T> {
    return createContext<T | null>(null);
}

/**
 * Creates a React Router middleware that fetches a single MRT data store entry on every
 * request and stores the resulting value in the supplied router context.
 *
 * Failure handling is controlled by `options.onUnavailable`:
 * - `'throw'` (default for the factory): rethrow `DataStoreUnavailableError` and
 *   `DataStoreServiceError` with a stable error message. Fail-fast — the request errors out.
 * - `'fallback'`: log a warning and resolve to `options.fallbackValue` when configured, or
 *   to the missing state (context not populated) when no `fallbackValue` is provided. The
 *   request continues without crashing the middleware chain.
 *
 * `DataStoreNotFoundError` is always treated as "missing" (warn, do not populate context),
 * regardless of `onUnavailable` — a not-found entry is an expected steady-state for
 * features that haven't been published yet, not a service failure.
 *
 * Errors thrown from `options.transform` propagate to the caller — they indicate a
 * programmer error in the middleware definition, not data-store unavailability.
 *
 * @param options - See {@link DataStoreMiddlewareOptions}.
 * @returns React Router middleware for server requests.
 *
 * @env AWS_REGION (required): AWS region for the data store table (e.g., `us-east-1`).
 * @env MOBIFY_PROPERTY_ID (required): MRT property identifier.
 * @env DEPLOY_TARGET (required): MRT deploy target (e.g., `production`).
 */
export function createDataStoreMiddleware<T>(options: DataStoreMiddlewareOptions<T>): MiddlewareFunction<Response> {
    const { entryKey, context: contextKey, onUnavailable = 'throw', fallbackValue } = options;
    const transform = options.transform ?? ((value: Record<string, unknown>) => value as T);

    const dataStoreMiddleware: MiddlewareFunction<Response> = async ({ context }, next) => {
        // The MRT data store is an MRT-only AWS-backed service. On runtimes without AWS access
        // (Cloudflare, Vercel) and no `fallbackValue`, fall through and let downstream SCAPI calls
        // handle whatever the data-store entry would have shaped. With a `fallbackValue`,
        // `loadDataStoreEntry` skips the Data Store and resolves the fallback instead.
        if (!supportsDataStore() && typeof fallbackValue === 'undefined') {
            return next();
        }
        const resolvedEntryKey = typeof entryKey === 'function' ? entryKey(context) : entryKey;
        const result = await loadDataStoreEntry({
            entryKey: resolvedEntryKey,
            context,
            transform,
            onUnavailable,
            fallbackValue,
        });

        if (result.state === 'value' || result.state === 'fallback') {
            context.set(contextKey, result.value);
        }

        return next();
    };

    return dataStoreMiddleware;
}

/**
 * Lazy variant of {@link createDataStoreMiddleware}. Instead of fetching the
 * entry up-front during middleware execution, this stores a memoized loader
 * in the router context. Consumers call {@link readLazyDataStoreEntry} to
 * trigger the fetch on demand — pages that never read the value never pay
 * for the data-store call.
 *
 * Repeated reads within the same request share the in-flight promise so
 * the entry is fetched at most once per request.
 *
 * Failure handling matches the eager variant: `onUnavailable` and
 * `fallbackValue` are honored when the underlying fetch fails. The fallback
 * value (or `null` for the missing state) surfaces through
 * {@link readLazyDataStoreEntry}.
 *
 * Use this for entries that only a subset of routes consume (e.g. config
 * read by a single feature) rather than entries needed on every request.
 */
export function createLazyDataStoreMiddleware<T>(options: DataStoreMiddlewareOptions<T>): MiddlewareFunction<Response> {
    const { entryKey, context: contextKey, onUnavailable = 'throw', fallbackValue } = options;
    const transform = options.transform ?? ((value: Record<string, unknown>) => value as T);

    const lazyMiddleware: MiddlewareFunction<Response> = async ({ context }, next) => {
        // The MRT data store is an MRT-only AWS-backed service; the Cloudflare runtime has no AWS
        // access. Mirror the eager factory's supportsDataStore() short-circuit — but register a no-op loader
        // that resolves to null rather than skipping registration, so readLazyDataStoreEntry hands
        // callers the missing state (they fall back to static config) without attempting an
        // unreachable DataStore fetch, and without tripping the "no loader wired" warning that
        // flags a genuine misconfiguration. With a `fallbackValue`, register the regular loader:
        // `loadDataStoreEntry` skips the Data Store and resolves the fallback instead.
        if (!supportsDataStore() && typeof fallbackValue === 'undefined') {
            const noopLoader: LazyDataStoreLoader<T> = () => Promise.resolve(null);
            context.set(contextKey as unknown as DataStoreContextKey<LazyDataStoreLoader<T>>, noopLoader);
            return next();
        }

        let pending: Promise<T | null> | undefined;

        const loader: LazyDataStoreLoader<T> = () => {
            if (!pending) {
                const resolvedEntryKey = typeof entryKey === 'function' ? entryKey(context) : entryKey;
                pending = loadDataStoreEntry({
                    entryKey: resolvedEntryKey,
                    context,
                    transform,
                    onUnavailable,
                    fallbackValue,
                }).then((result) => (result.state === 'missing' ? null : result.value));
            }
            return pending;
        };

        context.set(contextKey as unknown as DataStoreContextKey<LazyDataStoreLoader<T>>, loader);

        return next();
    };

    return lazyMiddleware;
}

/**
 * Reads a value populated by {@link createLazyDataStoreMiddleware}. Triggers
 * the underlying data-store fetch on first call and reuses the cached
 * promise on subsequent calls within the same request.
 *
 * Returns `null` when the entry is missing/invalid, or when no loader is in
 * context — which only happens if the matching lazy middleware was never wired
 * into the chain (or runs after this read). That is a wiring bug, not a data
 * state: the missing loader is indistinguishable from a genuine miss to the
 * caller, so it's logged at `warn` to keep the misconfiguration debuggable
 * rather than silently degrading the feature to a permanent no-op.
 */
export async function readLazyDataStoreEntry<T>(
    context: Readonly<RouterContextProvider>,
    contextKey: DataStoreContextKey<T>
): Promise<T | null> {
    const loader = context.get(contextKey as unknown as DataStoreContextKey<LazyDataStoreLoader<T>>);
    if (typeof loader !== 'function') {
        getDataStoreLogger(context).warn(
            'Lazy data-store read found no registered loader. The matching lazy middleware must run before this read.'
        );
        return null;
    }
    return loader();
}

type LazyDataStoreLoader<T> = () => Promise<T | null>;

type LoadResult<T> = { state: 'value'; value: T } | { state: 'fallback'; value: T } | { state: 'missing' };

/**
 * Internal helper shared by the eager and lazy middleware factories.
 * Performs the fetch + transform pipeline and resolves all three error
 * paths (unavailable / not-found / service-error) consistently. Returns a
 * tagged result so callers can decide whether to populate the context
 * synchronously (eager middleware) or hand the value back to a lazy reader.
 *
 * This is the single funnel every eager and lazy data-store middleware read passes through, so the cross-request L1
 * cache (see {@link readDataStoreCache}) is consulted here. A fresh cached entry is served without touching
 * DynamoDB; only successful reads (a present, object-shaped `value`) are cached, so a missing entry or a thrown error
 * (not-found, unavailable, service error) is never stored and transient failures don't persist for the TTL.
 */
async function loadDataStoreEntry<T>(args: {
    entryKey: string;
    context: Readonly<RouterContextProvider>;
    transform: (value: Record<string, unknown>) => T;
    onUnavailable: 'throw' | 'fallback';
    fallbackValue: DataStoreFallbackValue<T> | undefined;
}): Promise<LoadResult<T>> {
    // Runtimes without Data Store access (for example, Vercel) skip the call entirely and go straight to the fallback.
    if (!supportsDataStore()) {
        return resolveUnsupportedRuntimeFallback(args);
    }

    const tracer = getDataStoreTracer(args.context);

    // No tracer injected (local scripts, tests, hosts without OTel wired): run untraced with
    // zero overhead. Mirrors the `traced()` disabled path in the dev layer's instrumentation.
    if (!tracer) {
        return resolveDataStoreEntry(args);
    }

    return traceDataStoreLoad(tracer, (span) => resolveDataStoreEntry(args, span));
}

/**
 * Wrap {@link resolveDataStoreEntry} in an OpenTelemetry span. The span records only
 * backend-neutral outcome signals and a generic error status (see {@link LOAD_ENTRY_SPAN_NAME}).
 * Tracing must never change the funnel's behavior: the underlying result (or thrown error) is
 * always propagated unchanged, and any tracing failure is swallowed.
 */
async function traceDataStoreLoad<T>(
    tracer: Tracer,
    run: (span: Span) => Promise<LoadResult<T>>
): Promise<LoadResult<T>> {
    return await tracer.startActiveSpan(LOAD_ENTRY_SPAN_NAME, async (span) => {
        try {
            const result = await run(span);
            annotateLoadOutcome(span, result);
            return result;
        } catch (error) {
            // The funnel only throws on genuine failures — a miss returns { state: 'missing' }
            // without throwing. Mark the span failed with a generic message only: no backend
            // detail and no raw error recorded, since traces may be customer-visible (the
            // specifics stay in the internal error log emitted by mrt-utilities).
            span.setStatus({ code: SpanStatusCode.ERROR, message: 'Data store request failed.' });
            throw error;
        } finally {
            span.end();
        }
    });
}

/**
 * Stamp backend-neutral outcome attributes for a resolved load. `data_store.resolved` reflects
 * whether an entry was served (a real value or a configured fallback); `data_store.cached`
 * distinguishes an L1 cache hit from a fetch.
 * These aid local debugging — on Managed Runtime the log→trace bridge's attribute allow-list
 * drops non-standard keys, so the durable signal there is the span itself (name, duration,
 * status). Wrapped defensively so instrumentation never breaks the request.
 */
function annotateLoadOutcome(span: Span, result: LoadResult<unknown>): void {
    try {
        span.setAttribute('data_store.resolved', result.state === 'value' || result.state === 'fallback');
    } catch {
        // Instrumentation must never break the request pipeline.
    }
}

/**
 * The fetch + transform pipeline, extracted from {@link loadDataStoreEntry} so it can run with
 * or without a surrounding span. This is the body that consults the L1 cache and resolves the
 * three error paths (unavailable / not-found / service-error).
 */
async function resolveDataStoreEntry<T>(
    args: {
        entryKey: string;
        context: Readonly<RouterContextProvider>;
        transform: (value: Record<string, unknown>) => T;
        onUnavailable: 'throw' | 'fallback';
        fallbackValue: DataStoreFallbackValue<T> | undefined;
    },
    span?: Span
): Promise<LoadResult<T>> {
    const { entryKey, context, transform, onUnavailable, fallbackValue } = args;
    const logger = getDataStoreLogger(context);

    try {
        const cached = readDataStoreCache(entryKey, logger);
        // Whether this resolution was served from the L1 cache vs. an underlying fetch. Set
        // before the value/miss branch so the attribute is present even when the entry is
        // absent. See annotateLoadOutcome for why attributes are best-effort on MRT.
        try {
            span?.setAttribute('data_store.cached', Boolean(cached));
        } catch {
            // Instrumentation must never break the request pipeline.
        }
        const entry = cached ?? (await getDataStoreEntry(entryKey));

        if (!entry?.value || typeof entry.value !== 'object') {
            logger.debug(`Data store entry '${entryKey}' not found or invalid.`, { entryKey });
            return { state: 'missing' };
        }

        // Transform before caching: a throwing transform must not poison the cache. If we wrote first, a corrected
        // DynamoDB value could not clear an eventual throw until expiry.
        const value = transform(entry.value as Record<string, unknown>);

        if (!cached) {
            // Cache the raw entry, never the transformed `value`. `transform` re-runs on every read (hit or miss), so
            // two middlewares that share an entryKey but apply different transforms each project the shared raw value
            // through their own transform — a hit never hands back another registration's transformed result. The
            // entry is frozen on write (see writeDataStoreCache), so a transform cannot mutate the shared reference.
            writeDataStoreCache(entryKey, entry);
        }

        return { state: 'value', value };
    } catch (error) {
        if (error instanceof DataStoreNotFoundError) {
            logger.debug(`Data store entry '${entryKey}' not found.`, { entryKey });
            return { state: 'missing' };
        }
        if (error instanceof DataStoreUnavailableError || error instanceof DataStoreServiceError) {
            return await resolveDataStoreFallback({
                entryKey,
                context,
                error,
                onUnavailable,
                fallbackValue,
                logger,
            });
        }
        throw error;
    }
}

/**
 * Resolves an entry on a runtime without Data Store access. The absence is expected rather than a failure, so
 * `fallbackValue` applies with reason `'unavailable'` regardless of `onUnavailable`, and nothing is logged above
 * `debug`. A fallback function can still read an alternate source (for example, Shopper Configurations).
 */
async function resolveUnsupportedRuntimeFallback<T>(args: {
    entryKey: string;
    context: Readonly<RouterContextProvider>;
    fallbackValue: DataStoreFallbackValue<T> | undefined;
}): Promise<LoadResult<T>> {
    const { entryKey, context, fallbackValue } = args;
    if (typeof fallbackValue === 'undefined') {
        return { state: 'missing' };
    }
    const logger = getDataStoreLogger(context);
    try {
        const resolved =
            typeof fallbackValue === 'function'
                ? await (fallbackValue as DataStoreFallbackFunction<T>)(context, 'unavailable')
                : fallbackValue;
        if (resolved instanceof AlternateSourceValue) {
            return { state: 'value', value: resolved.value };
        }
        return { state: 'fallback', value: resolved };
    } catch (error) {
        logger.debug(`Data store fallback for '${entryKey}' failed on this runtime; treating entry as missing.`, {
            entryKey,
            error,
        });
        return { state: 'missing' };
    }
}

async function resolveDataStoreFallback<T>(args: {
    entryKey: string;
    context: Readonly<RouterContextProvider>;
    error: DataStoreUnavailableError | DataStoreServiceError;
    onUnavailable: 'throw' | 'fallback';
    fallbackValue: DataStoreFallbackValue<T> | undefined;
    logger: DataStoreLogger;
}): Promise<LoadResult<T>> {
    const { entryKey, context, error, onUnavailable, fallbackValue, logger } = args;
    const failureReason: DataStoreFailureReason =
        error instanceof DataStoreServiceError ? 'service-error' : 'unavailable';
    const reason = failureReason === 'service-error' ? 'service error' : 'unavailable';

    if (onUnavailable === 'fallback') {
        if (typeof fallbackValue !== 'undefined') {
            let resolved: T | AlternateSourceValue<T>;
            try {
                resolved =
                    typeof fallbackValue === 'function'
                        ? await (fallbackValue as DataStoreFallbackFunction<T>)(context, failureReason)
                        : fallbackValue;
            } catch (fallbackError) {
                logger.warn(
                    `Data store ${reason} for '${entryKey}' and the fallback failed; treating entry as missing.`,
                    {
                        entryKey,
                        reason,
                        error: fallbackError,
                    }
                );
                return { state: 'missing' };
            }
            if (resolved instanceof AlternateSourceValue) {
                logger.debug(`Data store ${reason} for '${entryKey}'. Using alternate source.`, { entryKey, reason });
                return { state: 'value', value: resolved.value };
            }
            logger.warn(`Data store ${reason} for '${entryKey}'. Using configured fallback value.`, {
                entryKey,
                reason,
                error,
            });
            return { state: 'fallback', value: resolved };
        }
        logger.warn(`Data store ${reason} for '${entryKey}'. No fallback configured; treating entry as missing.`, {
            entryKey,
            reason,
            error,
        });
        return { state: 'missing' };
    }

    if (error instanceof DataStoreUnavailableError) {
        throw new Error('Data store is unavailable. Ensure AWS_REGION, MOBIFY_PROPERTY_ID, and DEPLOY_TARGET are set.');
    }
    throw new Error(`Data store request failed for '${entryKey}'.`);
}

/**
 * Read a data-store entry through the singleton MRT utilities API.
 * The underlying implementation (production DynamoDB vs development pseudo store)
 * is resolved by `@salesforce/mrt-utilities/data-store` export conditions.
 *
 * @param key - Data-store entry key
 * @returns Data-store entry or null when missing/invalid shape
 */
export async function getDataStoreEntry<TValue = unknown>(key: string): Promise<DataStoreEntry<TValue> | null> {
    const entry = (await DataStore.getDataStore().getEntry(key)) as DataStoreEntry<TValue> | undefined;
    if (!entry || typeof entry !== 'object') {
        return null;
    }
    return entry;
}

/**
 * The raw envelope shape returned by the SCAPI `getSiteCustomPreferenceList` endpoint.
 * Both `customGlobalPreferences` and `customSitePreferences` store data in this format:
 * one `{ id, value, groupId }` record per preference. MRT entries omit `total`.
 */
export type RawPreferenceEnvelope = {
    data: Array<{ id: string; value: unknown; groupId?: string }>;
    total?: number;
};

/**
 * Converts a {@link RawPreferenceEnvelope} into an `id → value` map. Records without a string
 * `id` are skipped; a non-array `data` yields `{}`.
 *
 * @param envelope - Raw data-store entry value
 * @returns Preferences keyed by preference id
 */
export function preferenceEnvelopeToMap(envelope: Record<string, unknown>): Record<string, unknown> {
    const { data } = envelope as RawPreferenceEnvelope;
    if (!Array.isArray(data)) return {};
    return Object.fromEntries(
        data.filter((record) => typeof record?.id === 'string').map(({ id, value }) => [id, value])
    );
}

/**
 * Creates an entryKey function that prefixes the given suffix with the current site ID.
 *
 * @param suffix - The entry key suffix (e.g., "custom-site-preferences")
 * @returns A function compatible with `DataStoreMiddlewareOptions.entryKey`
 */
export function prefixWithSiteId(suffix: string): (context: Readonly<RouterContextProvider>) => string {
    return (context) => {
        const siteId = context.get(siteContext)?.site?.id;
        if (!siteId)
            throw new Error('Site id not found. Ensure site context middleware runs before data-store middleware.');
        return `${siteId}-${suffix}`;
    };
}
