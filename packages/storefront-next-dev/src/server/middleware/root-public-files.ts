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
import type { RequestHandler } from 'express';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ServerBuild } from 'react-router';
import { logger } from '../../logger';

/**
 * Client build directories to look in, relative to the project directory.
 * Order: Managed Runtime bundle layout (`bld/`), then the local build output (`build/`).
 */
const CLIENT_BUILD_DIR_CANDIDATES = ['bld/client', 'build/client'] as const;

/**
 * Root files are not content-hashed, so caching stays at one hour rather than `immutable`. The CDN
 * caches them for the same hour, so repeat requests rarely reach the app server. A changed file
 * (for example a verification file) can take up to an hour to show after a deploy.
 */
export const ROOT_PUBLIC_FILE_CACHE_CONTROL = 'public, max-age=3600, s-maxage=3600';

/**
 * Top-level build outputs that are not public files. React Router `prerender` writes
 * `_root.data` (single-fetch data) and `__spa-fallback.html` there, and the live SSR handler
 * must keep answering those paths.
 */
function isFrameworkArtifact(name: string): boolean {
    return name.endsWith('.data') || name === '__spa-fallback.html' || name === 'index.html';
}

/** Source maps are never public site files, even if a project emits them at the top level. */
function isSourceMap(name: string): boolean {
    return name.endsWith('.map');
}

/**
 * Percent-decode a request path so files with spaces or non-ASCII names can match.
 * Returns `null` for malformed input or when decoding adds a `/`, `\` or NUL.
 * The result is only ever used as a key into the startup allow-list, never as a file path.
 */
function decodeRequestPath(path: string): string | null {
    try {
        const decoded = decodeURIComponent(path);
        const sameSegments = decoded.split('/').length === path.split('/').length;
        return sameSegments && !decoded.includes('\0') && !decoded.includes('\\') ? decoded : null;
    } catch {
        return null;
    }
}

export interface RootPublicFilesOptions {
    /** Project root directory. On Managed Runtime this is the Lambda working directory. */
    projectDirectory: string;
    /** React Router server build. Its explicit routes take precedence over root files. */
    build?: ServerBuild;
    /** Base path (for example `/shop`). Root files are also served under it. */
    basePath?: string;
    /** Log a warning (instead of info) when there is no client build, for deployed servers where that is a misconfiguration. */
    warnIfMissing?: boolean;
}

/**
 * Find the client build directory for this deployment.
 *
 * @param projectDirectory - Project root directory
 * @returns Absolute path to the client build directory, or `null` if none exists
 */
export function resolveClientBuildDir(projectDirectory: string): string | null {
    for (const candidate of CLIENT_BUILD_DIR_CANDIDATES) {
        const dir = resolve(projectDirectory, candidate);
        if (existsSync(dir)) {
            return dir;
        }
    }
    return null;
}

/** URL paths claimed by explicit app routes. */
interface ClaimedPaths {
    /** Exact paths (case-sensitive routes, and every route's own casing). */
    exact: Set<string>;
    /** Lower-cased paths of case-insensitive routes (the React Router default). */
    insensitive: Set<string>;
}

/** Expand optional segments (`en?`, `robots.txt?`) into every present/absent combination. */
function expandOptionalSegments(path: string): string[] {
    let variants = [''];
    for (const segment of path.split('/').filter(Boolean)) {
        const optional = segment.endsWith('?');
        const name = optional ? segment.slice(0, -1) : segment;
        const next = variants.map((v) => `${v}/${name}`);
        variants = optional ? [...variants, ...next] : next;
    }
    return variants;
}

/**
 * Collect the full URL paths of explicit (non-splat, non-dynamic) routes in the build,
 * for example `/robots.txt` for a `robots[.txt].ts` resource route. Optional segments match
 * both ways, so `/:locale?/robots.txt` and `/robots.txt?` both claim `/robots.txt`.
 * Routes are case-insensitive unless they (or an ancestor) set `caseSensitive`.
 */
function getExplicitRoutePaths(build: ServerBuild | undefined): ClaimedPaths {
    const claimed: ClaimedPaths = { exact: new Set(), insensitive: new Set() };
    if (!build?.routes) {
        return claimed;
    }
    const routes = build.routes;
    const resolveRoute = (id: string): { path: string; caseSensitive: boolean } => {
        const route = routes[id];
        if (!route) {
            return { path: '', caseSensitive: false };
        }
        const parent = route.parentId ? resolveRoute(route.parentId) : { path: '', caseSensitive: false };
        return {
            path: route.path ? `${parent.path}/${route.path}`.replace(/\/+/g, '/') : parent.path,
            caseSensitive: parent.caseSensitive || Boolean(route.caseSensitive),
        };
    };
    for (const id of Object.keys(routes)) {
        const { path, caseSensitive } = resolveRoute(id);
        if (!path || path.includes('*')) {
            continue;
        }
        for (const variant of expandOptionalSegments(path)) {
            // A required dynamic segment can match many paths, so it never claims a fixed file path.
            if (!variant || variant.includes(':')) {
                continue;
            }
            claimed.exact.add(variant);
            if (!caseSensitive) {
                claimed.insensitive.add(variant.toLowerCase());
            }
        }
    }
    return claimed;
}

/** Whether an explicit route already serves `urlPath`. */
function isClaimedByRoute(claimed: ClaimedPaths, urlPath: string): boolean {
    return claimed.exact.has(urlPath) || claimed.insensitive.has(urlPath.toLowerCase());
}

/**
 * Serve top-level files from the client build (copied there from the template's `public/`
 * directory, such as `robots.txt` and search-engine verification files) at the site root,
 * ahead of the SSR catch-all.
 *
 * - Only top-level files are served, matched by exact name. Directories, dotfiles, source maps and framework artifacts are skipped.
 * - A file is skipped if an explicit app route already serves the same path, so existing
 *   routes keep working.
 * - Only `GET` and `HEAD` are handled. Everything else falls through to the next handler.
 *
 * The file list is read once at startup, because a deployed bundle is immutable.
 *
 * @param options - Middleware options
 * @returns Express middleware, or `null` when there is no client build or no eligible file
 *
 * @example
 * ```ts
 * const rootFiles = createRootPublicFilesMiddleware({ projectDirectory: process.cwd(), build });
 * if (rootFiles) app.use(rootFiles);
 * ```
 */
export function createRootPublicFilesMiddleware(options: RootPublicFilesOptions): RequestHandler | null {
    const { projectDirectory, build, basePath = '', warnIfMissing = false } = options;
    const clientBuildDir = resolveClientBuildDir(projectDirectory);
    if (!clientBuildDir) {
        const message = `Root public files: no client build directory found in ${projectDirectory}, skipping`;
        if (warnIfMissing) {
            logger.warn(message);
        } else {
            logger.info(message);
        }
        return null;
    }
    logger.debug(`Root public files: reading ${clientBuildDir}`);

    const claimedPaths = getExplicitRoutePaths(build);
    const files = new Map<string, string>();
    for (const entry of readdirSync(clientBuildDir, { withFileTypes: true })) {
        if (
            !entry.isFile() ||
            entry.name.startsWith('.') ||
            isFrameworkArtifact(entry.name) ||
            isSourceMap(entry.name)
        ) {
            continue;
        }
        const urlPath = `/${entry.name}`;
        if (
            isClaimedByRoute(claimedPaths, urlPath) ||
            (basePath && isClaimedByRoute(claimedPaths, `${basePath}${urlPath}`))
        ) {
            logger.debug(`Root public files: ${urlPath} is handled by an app route, not serving the file`);
            continue;
        }
        files.set(urlPath, join(clientBuildDir, entry.name));
        if (basePath) {
            files.set(`${basePath}${urlPath}`, join(clientBuildDir, entry.name));
        }
    }

    if (files.size === 0) {
        return null;
    }

    logger.debug(`Root public files: serving ${[...files.keys()].join(', ')}`);

    return (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            return next();
        }
        const requestPath = req.path.includes('%') ? decodeRequestPath(req.path) : req.path;
        const filePath = requestPath ? files.get(requestPath) : undefined;
        if (!filePath) {
            return next();
        }
        // `dotfiles: 'allow'`: the path is absolute and built by this module, but `send` would
        // otherwise reject any file whose absolute path has a dot segment (for example a project
        // checked out under `~/.config/...`). Dotfiles in the build root are already excluded above.
        res.sendFile(
            filePath,
            {
                dotfiles: 'allow',
                // nosniff: these responses bypass the app's security-header layer.
                headers: { 'Cache-Control': ROOT_PUBLIC_FILE_CACHE_CONTROL, 'X-Content-Type-Options': 'nosniff' },
            },
            (error: NodeJS.ErrnoException & { status?: number }) => {
                if (!error || res.headersSent || error.code === 'ECONNABORTED') {
                    return; // sent, or the client went away
                }
                if (error.status === 404 || error.code === 'ENOENT' || error.code === 'EISDIR') {
                    return next(); // file vanished or was replaced after startup: fall through to the app's 404
                }
                next(error);
            }
        );
    };
}
