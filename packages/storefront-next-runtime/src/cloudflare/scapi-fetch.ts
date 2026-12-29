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

import type { CloudflareScapiBody } from './types';

export interface ScapiConfig {
    /** Commerce Cloud organization id (`f_ecom_*`). */
    orgId: string;
    /**
     * Short code (e.g. `abcd1234`). `undefined` when `baseUrl` is already
     * a fully custom origin (`SCAPI_PROXY_HOST` set) and no short code was
     * separately configured — see `./local.ts`'s `resolveScapiConfig`,
     * which is the only producer of this type.
     */
    shortCode: string | undefined;
    /**
     * Fully-resolved SCAPI/SLAS base URL — scheme + host, no path. Either
     * the literal `SCAPI_PROXY_HOST` override or the derived default
     * `https://${shortCode}.api.commercecloud.salesforce.com`. Used
     * verbatim to build request URLs; never re-concatenated with
     * `shortCode`. Always read from env / manifest; never hardcode the
     * public host.
     */
    baseUrl: string;
    /** SLAS client id used for guest-token minting. */
    slasClientId?: string;
}

export interface DirectScapiOptions {
    method?: string;
    headers?: Record<string, string>;
    body?: CloudflareScapiBody;
    accessToken?: string | null;
    signal?: AbortSignal | null;
}

/**
 * Direct SCAPI fetch used by local dev. In production the platform edge layer
 * routes through the SCAPI proxy transport; locally we hit SCAPI over
 * ordinary outbound HTTPS (the Cloudflare runtime supports this natively).
 *
 * `scapiPath` is normalized to always start with `/` so callers can pass
 * either form (`/checkout/orders` or `checkout/orders`) without producing
 * a malformed `${baseUrl}path` URL.
 */
export async function fetchScapiRaw(
    scapi: ScapiConfig,
    scapiPath: string,
    options?: DirectScapiOptions
): Promise<Response> {
    const normalizedPath = scapiPath.startsWith('/') ? scapiPath : `/${scapiPath}`;
    const url = `${scapi.baseUrl}${normalizedPath}`;
    const headers: Record<string, string> = {
        ...options?.headers,
        host: new URL(scapi.baseUrl).host,
    };
    if (options?.accessToken) {
        headers.Authorization = `Bearer ${options.accessToken}`;
    }
    return fetch(url, {
        method: options?.method ?? 'GET',
        headers,
        body: options?.body,
        signal: options?.signal,
    });
}
