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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { matchPath } from 'react-router';
import { resourceRoutes } from '@/route-paths';
import { getBasePath } from '@/lib/utils';

export const storeChangeStatusPath = resourceRoutes.storeChangeStatus;

/** Only this read-only resource may bypass ordinary store reconciliation. Auth still runs. */
export function isStoreChangeStatusRequest(request: Request, prefix?: string): boolean {
    if (request.method !== 'GET' && request.method !== 'HEAD') return false;
    return matchesResource(request, resourceRoutes.storeChangeStatus, prefix);
}

/** Match only this resource; unsupported methods are answered without running mutating middleware. */
export function isStoreCartReviewRequest(request: Request, prefix?: string): boolean {
    return matchesResource(request, resourceRoutes.storeCartReview, prefix);
}

/** Match React Router's decoded route and deployment basename, preserving encoded slashes.
 * @environment MRT_ENV_BASE_PATH - Optional deployment basename resolved by getBasePath, e.g. `/site-a`.
 */
function matchesResource(request: Request, route: string, prefix?: string): boolean {
    let pathname: string;
    try {
        pathname = new URL(request.url).pathname
            .split('/')
            .map((segment) => decodeURIComponent(segment).replaceAll('/', '%2F'))
            .join('/')
            .replace(/\.data$/, '');
    } catch {
        return false;
    }
    const basePath = getBasePath();
    if (basePath) {
        // Strip only the exact deployment segment; adjacent prefixes must not gain an exemption.
        if (
            pathname.slice(0, basePath.length).toLowerCase() !== basePath.toLowerCase() ||
            pathname[basePath.length] !== '/'
        )
            return false;
        pathname = pathname.slice(basePath.length);
    }
    return [route, ...(prefix ? [`${prefix.replace(/\/+$/, '')}${route}`] : [])].some(
        (path) => matchPath({ path, caseSensitive: false, end: true }, pathname) !== null
    );
}

/** Preserve site/locale query routing when adding recovery parameters to an already built URL. */
export function withStoreChangeQuery(url: string, name: string, value: string): string {
    const parsed = new URL(url, 'https://storefront.invalid');
    parsed.searchParams.set(name, value);
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/** Explicit document links work on hosts that do not forward Accept. This selects a response format only. */
export function requestsStoreChangeDocument(request: Request): boolean {
    const formats = new URL(request.url).searchParams.getAll('format');
    return (
        (formats.length === 1 && formats[0] === 'document') ||
        request.headers.get('Sec-Fetch-Dest') === 'document' ||
        !!request.headers.get('Accept')?.includes('text/html')
    );
}
