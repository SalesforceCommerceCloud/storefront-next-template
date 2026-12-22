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
 * Shape of the error a production `CloudflarePlatformContext` throws when the
 * platform can't resolve realm configuration for the current request —
 * `getOrgId()`, `getScapiDomain()`, `getScapiShortCode()`, and
 * `fetchScapi()` (see `./types.ts`) can all throw this.
 *
 * This crosses the platform's RPC boundary, so it never arrives here as
 * a real class instance — detect it with {@link isRealmConfigError},
 * never `instanceof`. `missing` and `realmId` are platform-defined and
 * not enumerated further here; only `phase` is a stable discriminator.
 */
export interface RealmConfigError {
    /** `'config'`: realm config failed to resolve. `'config_unavailable'`: no realm config was available to resolve. */
    phase: 'config' | 'config_unavailable';
    /** Present when the platform can name what's missing. */
    missing?: unknown;
    /** Present when the platform can attribute the failure to a specific realm. */
    realmId?: unknown;
}

/**
 * Type guard for {@link RealmConfigError} — true when `error` carries
 * an own `phase` property of `'config'` or `'config_unavailable'`.
 *
 * The platform latches this failure and renders its own white-label
 * response regardless of what happens on this side, so Cloudflare-path code
 * must let a phase-tagged error propagate rather than converting it to
 * a generic fallback or a template-rendered error page: catch it only
 * to log, then rethrow.
 */
export function isRealmConfigError(error: unknown): error is RealmConfigError {
    if (!error || typeof error !== 'object' || !Object.hasOwn(error, 'phase')) {
        return false;
    }
    const { phase } = error as { phase: unknown };
    return phase === 'config' || phase === 'config_unavailable';
}
