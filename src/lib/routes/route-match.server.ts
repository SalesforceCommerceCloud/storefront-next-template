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
import type { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { isExcludedRoute } from '@salesforce/storefront-next-runtime/site-context';
import { getBasePath } from '@/lib/utils';
import type { AppConfig } from '@/types/config';

/** How many URL prefix segments a route may sit under, or `'any'` when that is unknown. */
export type RoutePrefixDepth = { min: number; max: number } | 'any';

/**
 * Route matching for the endpoints the storefront guards before the router runs: the way the router matches them
 * (case-insensitive, percent-decoded, after the deployment base path, under the configured `url.prefix`).
 */

/** An optional segment (`:localeId?`) may be left out of the URL, as the router allows. Any `?` counts as optional. */
export function prefixDepthRange(prefix: string): RoutePrefixDepth {
    const segments = prefix.split('/').filter(Boolean);
    return { min: segments.filter((segment) => !segment.includes('?')).length, max: segments.length };
}

const routeMatchers = new Map<string, RegExp>();

/**
 * `routePath` under `depth.min` to `depth.max` prefix segments (any number for `'any'`), optionally with a suffix; with
 * `exact`, only the path itself, with or without a trailing slash.
 */
function routeMatcher(routePath: string, depth: RoutePrefixDepth, exact: boolean): RegExp {
    const depthKey = depth === 'any' ? depth : `${depth.min}-${depth.max}`;
    const key = `${exact ? 'exact:' : ''}${depthKey}:${routePath}`;
    let matcher = routeMatchers.get(key);
    if (!matcher) {
        const escaped = routePath.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const prefix = depth === 'any' ? '(?:/[^/]+)*' : `(?:/[^/]+){${depth.min},${depth.max}}`;
        // Case-insensitive like the router's own route matching, which is also what a browser's casing cannot dodge.
        matcher = new RegExp(`^${prefix}${escaped}${exact ? '/?$' : '(?:/|$)'}`, 'i');
        routeMatchers.set(key, matcher);
    }
    return matcher;
}

/** Decodes each path segment the way the router does before it matches routes. Undecodable input stays as is. */
function decodePath(pathname: string): string {
    try {
        return pathname
            .split('/')
            .map((segment) => decodeURIComponent(segment).replaceAll('/', '%2F'))
            .join('/');
    } catch {
        return pathname;
    }
}

/**
 * The path the router matches routes against: decoded, without the deployment base path. Route matching is
 * case-insensitive, so the base path is compared that way too.
 */
export function requestPath(request: Request): string {
    const path = decodePath(new URL(request.url).pathname);
    const basePath = getBasePath();
    return basePath && path.toLowerCase().startsWith(`${basePath.toLowerCase()}/`) ? path.slice(basePath.length) : path;
}

export const matchesPath = (path: string, routePath: string, prefixDepth: RoutePrefixDepth, exact = false): boolean =>
    routeMatcher(routePath, prefixDepth, exact).test(path);

/**
 * How many prefix segments each route may sit under: the configured `url.prefix` unless `url.excludeRoutes` keeps the
 * route out of it. When the config cannot be read, any number, so a prefixed route is still guarded.
 */
export function readPrefixDepthOf(context: Readonly<RouterContextProvider>): (routePath: string) => RoutePrefixDepth {
    try {
        const config = getConfig<AppConfig>(context);
        return (routePath) =>
            config.url?.prefix && !isExcludedRoute(routePath, config.url)
                ? prefixDepthRange(config.url.prefix)
                : { min: 0, max: 0 };
    } catch {
        return () => 'any';
    }
}
