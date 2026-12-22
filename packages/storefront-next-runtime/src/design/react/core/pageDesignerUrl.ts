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
import { getUrlMode, PD_MODE_TRANSPORT_PARAM, type PageDesignerMode } from './modeDetection';

/** Query parameter carrying the Page Designer content authorization token. */
export const PD_TOKEN_QUERY_PARAM = 'pdToken';

/** Page Designer state carried from one storefront URL to the next. */
export type PageDesignerUrlState = { mode: PageDesignerMode; pdToken?: string | null };

/** Reads Page Designer state from a URL, or null for shopper traffic. */
export function getPageDesignerUrlState(url: URL): PageDesignerUrlState | null {
    const mode = getUrlMode(url);
    return mode ? { mode, pdToken: url.searchParams.get(PD_TOKEN_QUERY_PARAM) } : null;
}

/**
 * Adds Page Designer state to `target`, in place, when it is a same-origin http(s) URL.
 *
 * Writes `pdMode` (never `mode`, which business features also use). `pdToken` is added only when
 * `includeToken` is set, for navigations and redirects that may read Page Designer content.
 *
 * @returns true when `target` was changed
 */
export function applyPageDesignerParams(
    target: URL,
    origin: string,
    state: PageDesignerUrlState,
    { includeToken = false }: { includeToken?: boolean } = {}
): boolean {
    if (target.origin !== origin || (target.protocol !== 'http:' && target.protocol !== 'https:')) {
        return false;
    }

    const before = target.search;
    target.searchParams.set(PD_MODE_TRANSPORT_PARAM, state.mode);
    if (includeToken && state.pdToken && !target.searchParams.has(PD_TOKEN_QUERY_PARAM)) {
        target.searchParams.set(PD_TOKEN_QUERY_PARAM, state.pdToken);
    }
    return target.search !== before;
}

/** Removes the storefront's Page Designer transport params (`pdMode`, `pdToken`) from a URL. */
export function stripPageDesignerParams(href: string): string {
    const url = new URL(href);
    if (!url.searchParams.has(PD_MODE_TRANSPORT_PARAM) && !url.searchParams.has(PD_TOKEN_QUERY_PARAM)) return href;
    url.searchParams.delete(PD_MODE_TRANSPORT_PARAM);
    url.searchParams.delete(PD_TOKEN_QUERY_PARAM);
    return url.href;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Returns `response` with its same-origin redirect `Location` carrying Page Designer mode from
 * `request`. `publicOrigin` resolves absolute Locations when the app sits behind a proxy whose
 * public origin differs from `request.url`. Returns the response unchanged for shopper traffic.
 */
export function preservePageDesignerRedirect(request: Request, response: Response, publicOrigin?: string): Response {
    if (!REDIRECT_STATUSES.has(response.status)) return response;
    const location = response.headers.get('Location');
    if (!location) return response;

    const requestUrl = new URL(request.url);
    const current = publicOrigin ? new URL(requestUrl.pathname + requestUrl.search, publicOrigin) : requestUrl;
    const state = getPageDesignerUrlState(current);
    if (!state) return response;

    const isRelative = !/^[a-z][a-z\d+.-]*:|^\/\//i.test(location);
    const target = new URL(location, current);
    if (!applyPageDesignerParams(target, current.origin, state, { includeToken: true })) return response;

    // Keep a relative Location's path as written and replace only its query and hash. Rebuilding it
    // from the parsed URL would normalize the path, e.g. `/.//evil.com` to `//evil.com`, another host.
    const queryStart = location.search(/[?#]/);
    const path = queryStart === -1 ? location : location.slice(0, queryStart);
    const rewritten = isRelative ? `${path}${target.search}${target.hash}` : target.toString();
    try {
        response.headers.set('Location', rewritten);
        return response;
    } catch {
        // Immutable headers (e.g. a fetched Response): copy into a new Response.
        const headers = new Headers(response.headers);
        headers.set('Location', rewritten);
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
}
