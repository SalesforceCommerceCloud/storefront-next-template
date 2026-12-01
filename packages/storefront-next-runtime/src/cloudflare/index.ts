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
 * Public Cloudflare surface — runtime-neutral exports only.
 *
 * `ScapiCache` is intentionally NOT re-exported here. It imports from
 * `cloudflare:workers`, which only resolves inside a Cloudflare runtime bundle —
 * dragging it into this barrel would break vite/vitest/MRT consumers that
 * just want the `CloudflarePlatformContext` type or `cloudflareContextKey`. Cloudflare entries
 * import it directly from `@salesforce/storefront-next-runtime/cloudflare/cache`.
 */
export type { CloudflarePlatformContext } from './types';
export { cloudflareContextKey } from './types';
export { isRealmConfigError } from './realm-config-error';
export type { RealmConfigError } from './realm-config-error';
export type { ScapiCacheTier } from '../scapi-client/tiered-promise';
export {
    setCacheOverrides,
    setCacheFamilyOverrides,
    getCacheFamilyOverride,
    getCacheOperationOverride,
} from '../scapi-client/cache-config';
export type {
    ApiFamily,
    BuiltinApiFamily,
    CacheFamilyOverride,
    CacheOperationOverride,
    CacheConfig,
    OperationKey,
} from '../scapi-client/cache-config';
export { LocalCloudflarePlatformContext } from './local';
export type {
    LocalCloudflarePlatformEnv,
    LocalCloudflarePlatformContextInit,
    LocalCloudflarePlatformContextFromFetchArgs,
} from './local';
export { fetchScapiRaw } from './scapi-fetch';
export type { ScapiConfig, DirectScapiOptions } from './scapi-fetch';
export { computeScapiCacheKey, getApiFamily, isPrivateFamily, normalizeSearch } from './cache-key';
export type { CacheScope } from './cache-key';
export { runWithCloudflareContext, getCloudflareContext } from './registry';
