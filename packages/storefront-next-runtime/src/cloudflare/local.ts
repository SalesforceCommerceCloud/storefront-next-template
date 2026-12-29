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

/// <reference types="@cloudflare/workers-types" />

import type { CloudflarePlatformContext, CloudflarePlatformScapi } from './types';
import { markLocalCloudflareContext } from '../scapi-client/cloudflare-wire';
import { fetchScapiRaw, type ScapiConfig } from './scapi-fetch';

export interface LocalCloudflarePlatformEnv {
    COMMERCE_API_CLIENT_ID?: string;
    COMMERCE_API_ORG_ID?: string;
    /** Required unless `SCAPI_PROXY_HOST` is set — see `resolveScapiConfig`. */
    COMMERCE_API_SHORT_CODE?: string;
    /**
     * Full SCAPI/SLAS origin override (see `ScapiConfig.baseUrl`). Mirrors
     * MRT's `SCAPI_PROXY_HOST` (`packages/template/src/lib/utils.ts`'s
     * `getScapiBaseUrl`) so Cloudflare and MRT share one env var and semantics.
     */
    SCAPI_PROXY_HOST?: string;
    [key: string]: unknown;
}

export interface LocalCloudflarePlatformContextInit {
    scapi: ScapiConfig;
}

export interface LocalCloudflarePlatformContextFromFetchArgs {
    request: Request;
    env: LocalCloudflarePlatformEnv;
    ctx: ExecutionContext;
}

/**
 * Local-dev implementation of `CloudflarePlatformContext`. Lives in the runtime SDK so
 * the SDK-hosted Cloudflare entry can use it for its dev branch.
 *
 * Intentionally small: `scapi.fetch` is direct HTTPS to SCAPI (no proxy transport
 * in local dev), forwarding the caller's `Authorization` header.
 *
 * Auth is NOT owned here, locally or in production: the SDK's standard SLAS
 * helpers run in the user worker. Locally, the SLAS client secret comes from
 * `COMMERCE_API_SLAS_SECRET` in the project's `.dev.vars` file, which the local
 * Cloudflare emulator exposes on the worker `env` the same way the deployed
 * secret binding is.
 */
export class LocalCloudflarePlatformContext implements CloudflarePlatformContext {
    private readonly init: LocalCloudflarePlatformContextInit;

    constructor(init: LocalCloudflarePlatformContextInit) {
        this.init = init;
        markLocalCloudflareContext(this);
    }

    // `async` keeps the return type stable if local setup ever needs async
    // work; there is none today.
    // eslint-disable-next-line @typescript-eslint/require-await
    static async fromFetch(args: LocalCloudflarePlatformContextFromFetchArgs): Promise<LocalCloudflarePlatformContext> {
        const orgId = requireEnv(args.env, 'COMMERCE_API_ORG_ID');
        return new LocalCloudflarePlatformContext({ scapi: resolveScapiConfig(args.env, orgId) });
    }

    /**
     * Direct HTTPS to SCAPI. The caller's `Authorization` header is forwarded unchanged, a `GET` or `HEAD` body is
     * dropped and the signal aborts the request, as the platform does.
     */
    readonly scapi: CloudflarePlatformScapi = {
        fetch: (resource, init) => {
            const method = (init?.method ?? 'GET').toUpperCase();
            // A full URL on the configured SCAPI origin is accepted, like the platform accepts its own SCAPI host.
            const origin = this.init.scapi.baseUrl;
            const path = resource.startsWith(`${origin}/`) ? resource.slice(origin.length) : resource;
            return fetchScapiRaw(this.init.scapi, path, {
                method,
                headers: init?.headers === undefined ? undefined : toHeaderRecord(init.headers),
                body: method === 'GET' || method === 'HEAD' ? undefined : init?.body,
                signal: init?.signal,
            });
        },
    };
}

/** Any `HeadersInit` as a plain record with lower-case names, even where `Headers` keeps the names' case. */
function toHeaderRecord(init: HeadersInit): Record<string, string> {
    const record: Record<string, string> = {};
    new Headers(init).forEach((value, name) => {
        record[name.toLowerCase()] = value;
    });
    return record;
}

function requireEnv(env: LocalCloudflarePlatformEnv, key: keyof LocalCloudflarePlatformEnv): string {
    const value = env[key];
    if (typeof value !== 'string' || value.length === 0) {
        throw new Error(
            `LocalCloudflarePlatformContext: missing required env var \`${String(key)}\`. Set it in your .env (see .env.default) and restart \`sfnext cloudflare dev\`.`
        );
    }
    return value;
}

/**
 * Resolve the request's `ScapiConfig` from env — the one place
 * `fromFetch` derives `baseUrl` / `shortCode` / `slasClientId`.
 *
 * `SCAPI_PROXY_HOST`, when set, already IS the full SCAPI/SLAS base URL
 * (mirrors MRT's `getScapiBaseUrl()` in `packages/template/src/lib/utils.ts`
 * and `storefront-next-dev`'s `getCommerceCloudApiUrl()`) — in that case
 * `COMMERCE_API_SHORT_CODE` is not required. If present it's carried
 * through only for display; if absent, it is `undefined` — this proxied realm simply
 * has no short code, matching MRT's behavior in the same situation.
 * Either way it plays no part in building `baseUrl`. Without a proxy
 * host, `COMMERCE_API_SHORT_CODE` is required and `baseUrl` falls back
 * to the public SCAPI host.
 */
function resolveScapiConfig(env: LocalCloudflarePlatformEnv, orgId: string): ScapiConfig {
    const proxyHost = requireScapiProxyHost(env);
    const shortCode = proxyHost
        ? typeof env.COMMERCE_API_SHORT_CODE === 'string'
            ? env.COMMERCE_API_SHORT_CODE
            : undefined
        : requireEnv(env, 'COMMERCE_API_SHORT_CODE');

    return {
        orgId,
        shortCode,
        baseUrl: proxyHost ?? `https://${shortCode}.api.commercecloud.salesforce.com`,
        slasClientId: typeof env.COMMERCE_API_CLIENT_ID === 'string' ? env.COMMERCE_API_CLIENT_ID : undefined,
    };
}

/**
 * Validate and return the configured `SCAPI_PROXY_HOST`, or `null` when
 * unset — callers fall back to the derived default
 * `https://${shortCode}.api.commercecloud.salesforce.com`.
 *
 * Must be an exact origin: `new URL(value).origin === value` and
 * `protocol === 'https:'`. `origin` never carries a path, query, hash,
 * userinfo, or trailing slash, so comparing it back against the raw
 * value rejects all of those in one check; a port is allowed (it's part
 * of `origin`).
 *
 * Also guards the rename: if the old `SCAPI_DOMAIN` var is still set,
 * throws instead of silently falling back to the public default, since
 * `SCAPI_DOMAIN` is no longer read at all.
 *
 * @env SCAPI_PROXY_HOST - optional. Full SCAPI/SLAS origin override
 *   (scheme + host, no path, query, or trailing slash). Example:
 *   `'https://scapi.example.com'`. When
 *   unset, the default public SCAPI host is derived from
 *   `COMMERCE_API_SHORT_CODE` instead.
 */
function requireScapiProxyHost(env: LocalCloudflarePlatformEnv): string | null {
    if (typeof env.SCAPI_DOMAIN === 'string' && env.SCAPI_DOMAIN.trim().length > 0) {
        throw new Error(
            'LocalCloudflarePlatformContext: SCAPI_DOMAIN is no longer read. Rename it to SCAPI_PROXY_HOST, using the ' +
                'full https:// origin form (e.g. "https://scapi.example.com"), ' +
                'not the bare domain it used to hold.'
        );
    }

    const raw = typeof env.SCAPI_PROXY_HOST === 'string' ? env.SCAPI_PROXY_HOST.trim() : '';
    if (!raw) return null;

    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new Error(
            `LocalCloudflarePlatformContext: SCAPI_PROXY_HOST "${raw}" is not a valid URL. Expected a full https origin ` +
                'with no path, query, hash, or trailing slash (e.g. "https://scapi.example.com").'
        );
    }
    if (url.protocol !== 'https:' || url.origin !== raw) {
        throw new Error(
            `LocalCloudflarePlatformContext: SCAPI_PROXY_HOST "${raw}" is invalid. Expected a full https origin with no ` +
                'path, query, hash, or trailing slash (e.g. "https://scapi.example.com").'
        );
    }
    return raw;
}
