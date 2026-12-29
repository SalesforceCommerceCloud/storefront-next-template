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

/** Public Cloudflare surface — runtime-neutral exports only. */
export type {
    CloudflarePlatformContext,
    CloudflarePlatformScapi,
    CloudflareRequestScope,
    CloudflareScapiBody,
    CloudflareScapiInit,
    CloudflareScapiMethod,
} from './types';
export { cloudflareContextKey } from './types';
export { isRealmConfigError } from './realm-config-error';
export type { RealmConfigError } from './realm-config-error';
export { LocalCloudflarePlatformContext } from './local';
export type {
    LocalCloudflarePlatformEnv,
    LocalCloudflarePlatformContextInit,
    LocalCloudflarePlatformContextFromFetchArgs,
} from './local';
export { fetchScapiRaw } from './scapi-fetch';
export type { ScapiConfig, DirectScapiOptions } from './scapi-fetch';
export { runWithCloudflareContext, getCloudflareContext, getCloudflareRequestScope } from './registry';
