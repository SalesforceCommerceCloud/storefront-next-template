import { r as Site } from "./types2.js";
import { t as Logger } from "./logger2.js";
import * as react_router15 from "react-router";
import { MiddlewareFunction, RouterContextProvider, createContext } from "react-router";
import { Tracer } from "@opentelemetry/api";
import { DataStore, DataStoreNotFoundError, DataStoreServiceError, DataStoreUnavailableError } from "@salesforce/mrt-utilities/data-store";

//#region src/runtime/capabilities.d.ts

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
 * Whether the MRT Data Store (an AWS-backed service) is reachable from the current runtime.
 * `false` on the Cloudflare and Vercel runtimes, which have no access to it.
 */
declare function supportsDataStore(): boolean;
//#endregion
//#region src/data-store/utils.d.ts

type DataStoreContextKey<T> = ReturnType<typeof createContext<T | null>>;
type DataStoreEntryKey = string | ((context: Readonly<RouterContextProvider>) => string);
type DataStoreEntry<TValue = unknown> = {
  value?: TValue;
};
/**
 * Options for {@link createDataStoreMiddleware} and {@link createLazyDataStoreMiddleware}.
 *
 * @typeParam T - The shape stored in `context` after the entry is fetched and transformed.
 */
type DataStoreMiddlewareOptions<T> = {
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
type DataStoreFailureReason = 'unavailable' | 'service-error';
type DataStoreFallbackValue<T> = T | DataStoreFallbackFunction<T>;
type DataStoreFallbackFunction<T> = (context: Readonly<RouterContextProvider>, reason: DataStoreFailureReason) => T | AlternateSourceValue<T> | Promise<T | AlternateSourceValue<T>>;
/**
 * Marks a {@link DataStoreMiddlewareOptions.fallbackValue} result that came from an alternate source rather than a
 * static default. The value is used as the entry's value, and no fallback warning is logged.
 */
declare class AlternateSourceValue<T> {
  readonly value: T;
  constructor(value: T);
}
/**
 * Creates a typed React Router context for data store entries.
 *
 * Initializes the context with `null` so middleware can populate it during requests.
 *
 * @returns React Router context key for data store values
 */
declare function createDataStoreContext<T>(): DataStoreContextKey<T>;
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
declare function createDataStoreMiddleware<T>(options: DataStoreMiddlewareOptions<T>): MiddlewareFunction<Response>;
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
declare function createLazyDataStoreMiddleware<T>(options: DataStoreMiddlewareOptions<T>): MiddlewareFunction<Response>;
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
declare function readLazyDataStoreEntry<T>(context: Readonly<RouterContextProvider>, contextKey: DataStoreContextKey<T>): Promise<T | null>;
/**
 * Read a data-store entry through the singleton MRT utilities API.
 * The underlying implementation (production DynamoDB vs development pseudo store)
 * is resolved by `@salesforce/mrt-utilities/data-store` export conditions.
 *
 * @param key - Data-store entry key
 * @returns Data-store entry or null when missing/invalid shape
 */
declare function getDataStoreEntry<TValue = unknown>(key: string): Promise<DataStoreEntry<TValue> | null>;
/**
 * The raw envelope shape returned by the SCAPI `getSiteCustomPreferenceList` endpoint.
 * Both `customGlobalPreferences` and `customSitePreferences` store data in this format:
 * one `{ id, value, groupId }` record per preference. MRT entries omit `total`.
 */
type RawPreferenceEnvelope = {
  data: Array<{
    id: string;
    value: unknown;
    groupId?: string;
  }>;
  total?: number;
};
//#endregion
//#region src/data-store/logger-context.d.ts
/**
 * Minimal structured-logger interface the data-store middleware depends on.
 *
 * Matches the shape of the host application's `Logger` (see the storefront
 * template's `src/lib/logger.ts`) so a host can pass through its own logger
 * object via {@link dataStoreLoggerContext} without an adapter.
 *
 * The data-store middleware emits at `warn` level today; the full interface
 * is exposed so future SDK middlewares that need richer levels stay
 * consistent with this contract.
 */
type DataStoreLogger = Logger;
/**
 * Router context the SDK reads to obtain a request-scoped structured logger.
 *
 * Hosts (e.g. the storefront template) populate this from their own logging
 * middleware. When unset, {@link getDataStoreLogger} falls back to a
 * console-based logger so warnings remain visible.
 *
 * Defaults to `null` (not `undefined`) because React Router's
 * `context.get()` throws when `defaultValue === undefined`.
 */
declare const dataStoreLoggerContext: react_router15.RouterContext<Logger | null>;
/**
 * Read the data-store logger from router context, falling back to a
 * console-based default when nothing has been injected.
 *
 * Use this from inside SDK middleware/loaders that have access to a
 * {@link RouterContextProvider}.
 */
declare function getDataStoreLogger(context: Readonly<RouterContextProvider>): DataStoreLogger;
//#endregion
//#region src/data-store/tracer-context.d.ts
/**
 * Router context the SDK reads to obtain the request's OpenTelemetry tracer.
 *
 * Hosts (e.g. the storefront template) populate this from the dev layer's
 * provider-held tracer (`initTelemetry()`) in their logging/telemetry middleware.
 * When unset — local scripts, tests, or any host that has not wired tracing —
 * {@link getDataStoreTracer} returns `null` and the data-store funnel runs
 * untraced with no overhead.
 *
 * The tracer must come from the provider directly rather than the global
 * `trace.getTracer()` API: on Managed Runtime the global tracer registry is an
 * unreliable no-op (a dual `@opentelemetry/api` bundle splits the registry), so
 * the dev layer holds the real tracer and the host passes it through here.
 *
 * Defaults to `null` (not `undefined`) because React Router's `context.get()`
 * throws when `defaultValue === undefined`.
 */
declare const dataStoreTracerContext: react_router15.RouterContext<Tracer | null>;
/**
 * Read the data-store tracer from router context, or `null` when nothing has
 * been injected. Callers treat `null` as "tracing disabled" and run the work
 * directly. Use this from inside SDK middleware/loaders that have access to a
 * {@link RouterContextProvider}.
 */
declare function getDataStoreTracer(context: Readonly<RouterContextProvider>): Tracer | null;
//#endregion
//#region src/data-store/middleware/custom-site-preferences.d.ts
type SitePreferences = Record<string, unknown>;
/**
 * Read site preferences from router context.
 *
 * @deprecated Use {@link getSitePreferencesLazy} with {@link customSitePreferencesMiddlewareLazy}.
 * The eager pairing fetches the `custom-site-preferences` entry on every request that reaches
 * the middleware — even routes that never read it — which drives avoidable DynamoDB read
 * volume on the single shared data-store partition. The lazy pairing only hits the data store when
 * a consumer actually reads the value.
 *
 * @param context - Router context provider
 * @returns Site preferences data stored by data-store middleware
 */
declare function getSitePreferences(context: Readonly<RouterContextProvider>): SitePreferences;
/**
 * Read site preferences populated by {@link customSitePreferencesMiddlewareLazy}. Triggers the
 * data-store fetch on first call within a request and reuses the cached promise on subsequent
 * calls. Returns `null` when the lazy middleware did not run or the entry is missing/invalid;
 * callers should coalesce to their own default (e.g. `?? {}`).
 *
 * @param context - Router context provider
 * @returns Site preferences, or `null` when unavailable
 */
declare function getSitePreferencesLazy(context: Readonly<RouterContextProvider>): Promise<SitePreferences | null>;
//#endregion
//#region src/data-store/middleware/custom-global-preferences.d.ts
type CustomGlobalPreferences = Record<string, unknown>;
/**
 * Read custom global preferences from router context.
 *
 * @deprecated Use {@link getCustomGlobalPreferencesLazy} with
 * {@link customGlobalPreferencesMiddlewareLazy}. The eager pairing fetches the
 * `custom-global-preferences` entry on every request that reaches the middleware — even routes
 * that never read it — which drives avoidable DynamoDB read volume on the single shared
 * data-store partition. The lazy pairing only hits the data store when a consumer actually reads the value.
 *
 * @param context - Router context provider
 * @returns Custom global preferences data stored by data-store middleware
 */
declare function getCustomGlobalPreferences(context: Readonly<RouterContextProvider>): CustomGlobalPreferences;
/**
 * Read custom global preferences populated by {@link customGlobalPreferencesMiddlewareLazy}.
 * Triggers the data-store fetch on first call within a request and reuses the cached promise on
 * subsequent calls. Returns `null` when the lazy middleware did not run or the entry is
 * missing/invalid; callers should coalesce to their own default (e.g. `?? {}`).
 *
 * @param context - Router context provider
 * @returns Custom global preferences, or `null` when unavailable
 */
declare function getCustomGlobalPreferencesLazy(context: Readonly<RouterContextProvider>): Promise<CustomGlobalPreferences | null>;
//#endregion
//#region src/data-store/middleware/gcp-preferences.d.ts
/**
 * OOTB Google Cloud Platform preferences sourced from the MRT data store.
 *
 * Additional fields (e.g. `projectId`, `region`) may be added here as the
 * ECOM MRT sync job expands the `gcp` entry. Consumers should read the
 * object as a whole via `getGcpPreferences`, or use a specific convenience
 * getter like `getGcpApiKey` for a single field.
 */
type GcpPreferences = {
  apiKey: string;
};
/**
 * Read the GCP (Google Cloud Platform) preferences object from router context.
 *
 * @deprecated Use {@link getGcpPreferencesLazy} with {@link gcpPreferencesMiddlewareLazy}.
 * The eager pairing fetches the `gcp` entry on every request that reaches the middleware —
 * even routes that never read it — which drives avoidable DynamoDB read volume on the single
 * shared data-store partition. The lazy pairing only hits the data store when a loader actually
 * reads the value.
 *
 * The preferences are sourced from the MRT data store entry `gcp`, which is
 * populated only for storefronts connecting to production ECOM instances.
 * In non-production environments, or when the entry is missing, returns an
 * object whose fields are all empty/default.
 *
 * @param context - Router context provider
 * @returns GCP preferences object; fields are empty/default when the entry is unavailable
 */
declare function getGcpPreferences(context: Readonly<RouterContextProvider>): GcpPreferences;
/**
 * Convenience getter for the Google Cloud API key alone.
 *
 * @deprecated Use {@link getGcpApiKeyLazy} with {@link gcpPreferencesMiddlewareLazy}. See
 * {@link getGcpPreferences} for why the eager pairing is discouraged.
 *
 * Equivalent to `getGcpPreferences(context).apiKey`.
 *
 * @param context - Router context provider
 * @returns The GCP API key, or an empty string when unavailable
 */
declare function getGcpApiKey(context: Readonly<RouterContextProvider>): string;
/**
 * Read GCP preferences populated by {@link gcpPreferencesMiddlewareLazy}. Triggers the
 * data-store fetch on first call within a request and reuses the cached promise on subsequent
 * calls. Returns `null` when the lazy middleware did not run or the entry is missing/invalid;
 * callers should coalesce to their own default.
 *
 * @param context - Router context provider
 * @returns GCP preferences, or `null` when unavailable
 */
declare function getGcpPreferencesLazy(context: Readonly<RouterContextProvider>): Promise<GcpPreferences | null>;
/**
 * Convenience getter for the Google Cloud API key alone, backed by
 * {@link gcpPreferencesMiddlewareLazy}. Coalesces the lazy `null` (middleware absent, entry
 * missing, or data store unavailable) to an empty string, matching {@link getGcpApiKey}.
 *
 * @param context - Router context provider
 * @returns The GCP API key, or an empty string when unavailable
 */
declare function getGcpApiKeyLazy(context: Readonly<RouterContextProvider>): Promise<string>;
//#endregion
//#region src/data-store/middleware/login-preferences.d.ts
type LoginPreferences = {
  emailVerificationEnabled?: boolean;
};
/**
 * Read login preferences from router context.
 *
 * @deprecated Use {@link getLoginPreferencesLazy} with {@link loginPreferencesMiddlewareLazy}.
 * The eager pairing fetches the `login-preferences` entry on every request that reaches the
 * middleware — even routes that never read it — which drives avoidable DynamoDB read volume
 * on the single shared data-store partition. The lazy pairing only hits the data store when a
 * loader actually reads the value.
 *
 * @param context - Router context provider
 * @returns Login preferences data stored by data-store middleware
 */
declare function getLoginPreferences(context: Readonly<RouterContextProvider>): LoginPreferences;
/**
 * Read login preferences populated by {@link loginPreferencesMiddlewareLazy}. Triggers the
 * data-store fetch on first call within a request and reuses the cached promise on subsequent
 * calls. Returns `null` when the lazy middleware did not run or the entry is missing/invalid;
 * callers should coalesce to their own default (e.g. `?? { emailVerificationEnabled: false }`).
 *
 * @param context - Router context provider
 * @returns Login preferences, or `null` when unavailable
 */
declare function getLoginPreferencesLazy(context: Readonly<RouterContextProvider>): Promise<LoginPreferences | null>;
//#endregion
//#region src/data-store/middleware/sites.d.ts
/**
 * Site shape as it arrives from the DAL. Widens two fields relative to the
 * config-side {@link Site} so the reader tolerates payload shapes the base type
 * forbids: `defaultCurrency` may be `null`, and a `cookies` object, when
 * present, may carry a `null` `domain`. `cookies` stays optional to match the
 * base {@link Site}, so a site with no cookie config is typed honestly rather
 * than asserting a `.cookies` a caller could dereference. Keeping this widening
 * local to the DAL reader leaves the config-fed `Site` — consumed across
 * currency detection, basket, and cookie handling — unchanged.
 */
type DalSite = Omit<Site, 'defaultCurrency' | 'cookies'> & {
  defaultCurrency: string | null;
  cookies?: {
    domain: string | null;
  };
};
/**
 * Read the DAL sites populated by {@link sitesMiddlewareLazy}. Triggers the
 * data-store fetch on first call within a request and reuses the cached promise
 * on subsequent calls. Returns `null` when the entry is missing/invalid or the
 * producer synced zero sites. Also returns `null` — with a `warn` — when
 * {@link sitesMiddlewareLazy} did not run before this read; that pairing is
 * required wiring, so a missing loader is a misconfiguration rather than a data
 * state.
 *
 * @param context - Router context provider
 * @returns Typed `DalSite[]`, or `null` when unavailable/empty
 */
declare function getSitesFromDataStoreLazy(context: Readonly<RouterContextProvider>): Promise<DalSite[] | null>;
/**
 * Lazy middleware that registers a memoized loader for the global `ecomSitesData`
 * entry. The DAL wraps the array in a `{ data: [...] }` envelope; the transform
 * unwraps it, coalescing a non-array `data` to `[]` so a malformed payload reads
 * as "no sites" rather than flowing a non-array value out typed as `DalSite[]`.
 * Only consumers that read via {@link getSitesFromDataStoreLazy} pay for the
 * data-store round trip.
 *
 * Defaults to graceful degradation: if the data store is unavailable or returns
 * a service error, the read resolves to `null`. Set
 * `SFNEXT_DATA_STORE_UNAVAILABLE_MODE=throw` to opt into fail-fast. The env var
 * is read once at module load.
 */
declare const sitesMiddlewareLazy: react_router15.MiddlewareFunction<Response>;
//#endregion
//#region src/data-store/middleware/shopper-configurations.d.ts
/**
 * Custom preferences read from the Shopper Configurations `getConfigurations` response. The app's loader maps its
 * response fields to this shape, so the SDK doesn't depend on the field names the app's cartridge uses. Both
 * properties use the same `{ data: [{ id, value, groupId }] }` envelope as the MRT data store entries.
 */
type ShopperConfigurationsPreferences = {
  sitePreferences?: RawPreferenceEnvelope;
  globalPreferences?: RawPreferenceEnvelope;
};
/** Fetches the custom preferences from Shopper Configurations for the current request's site. */
type ShopperConfigurationsLoader = (context: Readonly<RouterContextProvider>) => Promise<ShopperConfigurationsPreferences | null | undefined>;
type MemoizedShopperConfigurationsLoader = () => Promise<ShopperConfigurationsPreferences | null>;
/**
 * Holds the request's memoized Shopper Configurations loader, registered by
 * {@link createShopperConfigurationsLoaderMiddleware}. Read through {@link readShopperConfigurations}.
 */
declare const shopperConfigurationsLoaderContext: react_router15.RouterContext<MemoizedShopperConfigurationsLoader | null>;
/**
 * Creates a middleware that registers a Shopper Configurations loader for the request. The data-store preference
 * getters use it as their source when the MRT data store is unavailable (for example, a storefront not hosted on
 * Managed Runtime). The loader is supplied by the app because the call needs the app's authenticated SCAPI clients.
 *
 * Nothing is fetched until a getter needs the fallback. The first call per request runs `load` and later calls share
 * its promise, so the site and global preference getters cost one request. Successful results are also stored in
 * the in-memory data-store cache under a site-scoped key, so warm instances skip the call until the TTL expires. The
 * cache does not depend on the MRT data store, so it applies when this fallback runs off Managed Runtime. The
 * preferences are not personalized, which makes them safe to share across shoppers.
 *
 * Reads happen in loaders and actions, after authentication has run. A middleware that reads preferences before the
 * app's auth middleware gets no token and falls back to the getters' default.
 *
 * Must run after the site-context middleware (the cache key uses the site id).
 *
 * @param load - Fetches Shopper Configurations and maps the response to {@link ShopperConfigurationsPreferences};
 *   may resolve to `null` when unavailable
 * @returns React Router middleware for server requests
 *
 * @env MRT_DATA_STORE_CACHE_ENABLED (optional): `'true'` caches responses across requests. Default: disabled.
 *   Example: `MRT_DATA_STORE_CACHE_ENABLED=true`.
 * @env MRT_DATA_STORE_CACHE_TTL (optional): cache TTL in milliseconds. Default: `300000`.
 *   Example: `MRT_DATA_STORE_CACHE_TTL=300000`.
 */
declare function createShopperConfigurationsLoaderMiddleware(load: ShopperConfigurationsLoader): MiddlewareFunction<Response>;
/**
 * Read the Shopper Configurations preferences through the loader registered by
 * {@link createShopperConfigurationsLoaderMiddleware}.
 *
 * Never throws: returns `null` when no loader is registered or the call fails, so callers fall back to their own
 * default.
 *
 * @param context - Router context provider
 * @returns The preferences, or `null` when unavailable
 */
declare function readShopperConfigurations(context: Readonly<RouterContextProvider>): Promise<ShopperConfigurationsPreferences | null>;
//#endregion
//#region src/data-store/index.d.ts
/**
 * @deprecated Use {@link dataStoreMiddlewareLazy}. This bundle wires all four preference
 * middlewares eagerly, so each fires a DynamoDB read on every request that reaches root — even
 * routes that never read the values. The lazy bundle defers the site/global/login reads until a
 * consumer actually reads them.
 */
declare const dataStoreMiddleware: react_router15.MiddlewareFunction<Response>[];
/**
 * Preferred data-store middleware bundle. All four preferences are registered lazily — each
 * DynamoDB read fires only when a loader reads the value via the matching `get*Lazy` accessor,
 * so no request pays for an entry it never reads.
 */
declare const dataStoreMiddlewareLazy: react_router15.MiddlewareFunction<Response>[];
//#endregion
export { AlternateSourceValue, type CustomGlobalPreferences, type DalSite, DataStore, type DataStoreContextKey, type DataStoreEntry, type DataStoreEntryKey, type DataStoreFailureReason, type DataStoreFallbackValue, type DataStoreLogger, type DataStoreMiddlewareOptions, DataStoreNotFoundError, DataStoreServiceError, DataStoreUnavailableError, type GcpPreferences, type LoginPreferences, type ShopperConfigurationsLoader, type ShopperConfigurationsPreferences, type SitePreferences, createDataStoreContext, createDataStoreMiddleware, createLazyDataStoreMiddleware, createShopperConfigurationsLoaderMiddleware, dataStoreLoggerContext, dataStoreMiddleware, dataStoreMiddlewareLazy, dataStoreTracerContext, getCustomGlobalPreferences, getCustomGlobalPreferencesLazy, getDataStoreEntry, getDataStoreLogger, getDataStoreTracer, getGcpApiKey, getGcpApiKeyLazy, getGcpPreferences, getGcpPreferencesLazy, getLoginPreferences, getLoginPreferencesLazy, getSitePreferences, getSitePreferencesLazy, getSitesFromDataStoreLazy, readLazyDataStoreEntry, readShopperConfigurations, shopperConfigurationsLoaderContext, sitesMiddlewareLazy, supportsDataStore };
//# sourceMappingURL=data-store.d.ts.map