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
import { flatRoutes as _flatRoutes } from '@react-router/fs-routes';
import { getAppDirectory, type RouteConfigEntry } from '@react-router/dev/routes';
import fs from 'node:fs/promises';
import path from 'node:path';
import { applySeoUrlConfig } from './apply-seo-url-config';
import { mergeRoutes } from './merge-routes';
import { filterEnabledExtensionFolders, isExtensionEnabled } from '../extensions/states';
import { EXTENSION_REGISTRY_FILE, readExtensionRegistry } from '../extensions/read-registry';
import { applyUrlConfig } from '../site-context/apply-url-config';
import { loadConfig } from '../config/load-config';
import type { Url } from '../config/types';

const APP_SRC_DIR = 'src';
const EXTENSIONS_DIR = 'extensions';
const VERTICALS_DIR = 'verticals';
const EXTENSION_ROUTE_CONFIG_FILE = 'route-config.ts';
const DEFAULT_IGNORED_ROUTE_FILES = ['**/*.test.{ts,tsx}'];
// This file must live at the root of `appDirectory` (src/app-wrapper.tsx) and must NOT
// be moved into a subdirectory. React Router's typegen resolves route module types using
// paths relative to `appDirectory` — placing it elsewhere breaks generated type references.
const APP_WRAPPER_FILE = 'app-wrapper.tsx';

/**
 * What an extension's optional `src/extensions/<name>/route-config.ts` default-exports. The file runs at route
 * discovery time (typegen, dev, build), so it may read `process.env`; it must not import app code (`@/...`).
 */
export interface ExtensionRouteConfig {
    /** Globs, relative to the extension's `routes/` folder, of route files to leave out of the route tree. */
    ignoredRouteFiles?: string[];
}

/**
 * Narrows an imported module value to an `ExtensionRouteConfig`: an object whose `ignoredRouteFiles`, if present, is an
 * array of strings.
 */
function isExtensionRouteConfig(value: unknown): value is ExtensionRouteConfig {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const { ignoredRouteFiles } = value as Record<string, unknown>;
    return (
        ignoredRouteFiles === undefined ||
        (Array.isArray(ignoredRouteFiles) && ignoredRouteFiles.every((glob) => typeof glob === 'string'))
    );
}

/**
 * Whether `target` exists. A missing path (`ENOENT`) and a path below a file (`ENOTDIR`, as for `routes` inside
 * `extensions/README.md`) do not; any other error (`EACCES`, `ELOOP`, ...) throws, so that a routes directory or
 * config that cannot be read is not mistaken for an absent one.
 */
const pathExists = (target: string): Promise<boolean> =>
    fs.access(target).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
            throw error;
        }
    );

/**
 * Loads an extension's `route-config.ts`; `{}` when the extension has none. A file that cannot be accessed, fails to
 * load, or exports a value that is not an `ExtensionRouteConfig` throws: a config that is silently skipped would leave
 * in the route tree the routes it is meant to exclude.
 */
async function loadExtensionRouteConfig(extensionDir: string): Promise<ExtensionRouteConfig> {
    const file = path.join(extensionDir, EXTENSION_ROUTE_CONFIG_FILE);
    if (!(await pathExists(file))) return {};
    let exported: unknown;
    try {
        const { createJiti } = await import('jiti');
        const mod = await createJiti(import.meta.url, {
            fsCache: false,
            moduleCache: false,
            interopDefault: true,
        }).import(file);
        exported = (mod as Record<string, unknown>).default ?? mod;
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`[storefront-next-runtime] Failed to load ${file}.\n${reason}`, { cause: error });
    }
    if (!isExtensionRouteConfig(exported)) {
        throw new Error(
            `[storefront-next-runtime] Invalid ${file}.\nIt must export an object whose \`ignoredRouteFiles\`, if present, is an array of strings.`
        );
    }
    return exported;
}

/** A path with forward slashes, which is what React Router expects of `rootDirectory` and route ids on every OS. */
const toPosix = (value: string): string => value.split(path.sep).join('/');

/**
 * Merges the routes of each named extension folder of `extensionsDir` into `routes`, in the order given. Folders
 * without a `routes/` directory are skipped. Mutates `routes` in place via `mergeRoutes`. An extension's
 * `route-config.ts` can leave route files out of its own routes (see `ExtensionRouteConfig`). A routes directory
 * that cannot be turned into routes throws, naming the extension.
 *
 * React Router resolves `rootDirectory` and builds route ids relative to the app directory. Both are derived from that
 * app directory, so the extension routes resolve wherever it is (`src`, or `src/verticals/<name>` when a vertical runs
 * from source).
 */
async function mergeExtensionRoutes(
    extensionsDir: string,
    extensions: string[],
    ignoredRouteFiles: string[],
    routes: RouteConfigEntry[]
): Promise<void> {
    const appDirectory = getAppDirectory();
    for (const ext of extensions) {
        if (!(await pathExists(path.join(extensionsDir, ext, 'routes')))) continue;
        const extensionDir = path.resolve(extensionsDir, ext);
        const rootDirectory = toPosix(path.relative(appDirectory, path.join(extensionDir, 'routes')));
        const { ignoredRouteFiles: extensionIgnored = [] } = await loadExtensionRouteConfig(extensionDir);
        // React Router matches the globs against the path relative to the app directory, so the globs of an extension
        // (relative to its routes directory) are always anchored there. The caller's globs are anchored only when the
        // routes lie outside the app directory, because `**` does not match a `..` segment.
        const anchor = (glob: string) => `${rootDirectory}/${glob}`;
        const ignored = [
            ...ignoredRouteFiles.map((glob) => (rootDirectory.startsWith('..') ? anchor(glob) : glob)),
            ...extensionIgnored.map(anchor),
        ];
        try {
            const found = await _flatRoutes({ ignoredRouteFiles: ignored, rootDirectory });
            mergeRoutes(routes, found, `${toPosix(path.relative(appDirectory, extensionDir))}/`);
        } catch (error) {
            throw new Error(
                `[storefront-next-runtime] Failed to discover the routes of the extension "${ext}" in ${path.join(extensionDir, 'routes')}.\n${(error as Error).message}`,
                { cause: error }
            );
        }
    }
}

/** Scans `src/extensions/` for extension route directories and merges their routes into `routes`. */
async function discoverExtensionRoutes(ignoredRouteFiles: string[], routes: RouteConfigEntry[]): Promise<void> {
    const extensionsDir = path.join('.', APP_SRC_DIR, EXTENSIONS_DIR);

    // Sort to ensure deterministic route order across platforms (readdir order is filesystem-dependent)
    const extensions = await fs.readdir(extensionsDir).then(
        (entries) => entries.sort(),
        () => []
    );
    // A disabled extension contributes no routes. Folders the registry does not list stay on.
    const registry = await readExtensionRegistry(extensionsDir);
    await mergeExtensionRoutes(
        extensionsDir,
        filterEnabledExtensionFolders(registry, extensions),
        ignoredRouteFiles,
        routes
    );
}

/**
 * The folder that holds the extension folders of the project the app directory belongs to:
 * `<app directory>/extensions`, or, when a vertical runs from source (app directory `src/verticals/<name>`), the
 * `src/extensions` of the project.
 */
function projectExtensionsDirectory(appDirectory: string): string {
    const sourceDirectory =
        path.basename(path.dirname(appDirectory)) === VERTICALS_DIR
            ? path.dirname(path.dirname(appDirectory))
            : appDirectory;
    return path.join(sourceDirectory, EXTENSIONS_DIR);
}

/**
 * Reads the folders of the enabled extensions registered in `<appDirectory>/extensions/config.json`, sorted. No registry
 * file means no extensions. A registry that cannot be read or does not have the expected shape throws, naming the file.
 */
async function readRegisteredExtensionFolders(): Promise<string[]> {
    const extensionsDir = path.join(getAppDirectory(), EXTENSIONS_DIR);
    const registry = await readExtensionRegistry(extensionsDir);
    const entries = Object.entries(registry?.extensions ?? {});
    for (const [key, entry] of entries) {
        if (entry.folder === undefined) {
            throw new Error(
                `[storefront-next-runtime] Invalid ${path.join(extensionsDir, EXTENSION_REGISTRY_FILE)}.\n\`extensions.${key}.folder\` must be the name of a single folder.`
            );
        }
    }
    const enabled = entries.filter(([, entry]) => isExtensionEnabled(entry));
    return [...new Set(enabled.map(([, entry]) => entry.folder as string))].sort();
}

/**
 * Returns only the routes of the extensions registered in `<appDirectory>/extensions/config.json` and enabled, and nothing else:
 * no base routes, no per-vertical overrides, no URL prefix or SEO aliases. A project without extensions yields an
 * empty list.
 *
 * Use it as the whole route config of a project that has no routes of its own, so its routes come exclusively from
 * its extensions. The registry and the extension folders are found from React Router's app directory, whatever the
 * working directory is: `<app directory>/extensions` in a project, `src/extensions` of the project when a vertical
 * runs from source (app directory `src/verticals/<name>`, registry `<app directory>/extensions/config.json`). Each
 * extension's `route-config.ts` applies as it does for `flatRoutes`.
 *
 * @param options.ignoredRouteFiles - Glob patterns for files to ignore. Defaults to test files.
 */
export async function extensionRoutes(options?: { ignoredRouteFiles?: string[] }): Promise<RouteConfigEntry[]> {
    const { ignoredRouteFiles = DEFAULT_IGNORED_ROUTE_FILES } = options ?? {};
    const routes: RouteConfigEntry[] = [];
    await mergeExtensionRoutes(
        projectExtensionsDirectory(getAppDirectory()),
        await readRegisteredExtensionFolders(),
        ignoredRouteFiles,
        routes
    );
    return routes;
}

/**
 * Scans `src/verticals/${VERTICAL}/routes/` for per-vertical route overrides and
 * merges them into the route tree. The `VERTICAL` env var selects which overlay
 * to apply; when unset or pointing at a directory that doesn't exist, the
 * function is a no-op. Routes whose stripped IDs match an existing route swap
 * the file pointer (vertical wins); novel IDs are added as new routes.
 *
 * Runs after `discoverExtensionRoutes` so a vertical can override extension
 * routes when needed (extensions ship as canonical, verticals are the highest
 * layer in the precedence chain).
 *
 * Files inside the verticals tree that aren't routes (components, hooks, etc.)
 * are picked up at dev time by Vite's vertical-first `@/X` alias chain (in the
 * template's `vite.config.ts`) and at mirror time by `overlayVerticalSrcTree()`
 * in `scripts/internal/mirror.mjs`. Routes are special because React Router's
 * `flatRoutes` walks the filesystem directly and bypasses the Vite resolver,
 * so they need this explicit merge step.
 */
async function discoverVerticalRoutes(ignoredRouteFiles: string[], routes: RouteConfigEntry[]): Promise<void> {
    const vertical = process.env.VERTICAL;
    if (!vertical) return;
    const routesDir = `${VERTICALS_DIR}/${vertical}/routes`;
    const routesDirFull = path.join('.', APP_SRC_DIR, VERTICALS_DIR, vertical, 'routes');
    try {
        await fs.access(routesDirFull);
    } catch {
        // Vertical has no routes overlay — skip
        return;
    }
    const verticalRoutes = await _flatRoutes({
        ignoredRouteFiles,
        rootDirectory: routesDir,
    });
    mergeRoutes(routes, verticalRoutes, `${VERTICALS_DIR}/${vertical}/`);
}

/**
 * Keeps only the canonical routes a vertical declares it inherits. Applies when
 * `src/verticals/${VERTICAL}/inherited-routes.json` exists (`{ "routes": ["_checkout.tsx", …] }`,
 * file names under `src/routes/`); a vertical without the file inherits every canonical route.
 *
 * Runs after the vertical merge, so a route whose `file` lives under the vertical's
 * `routes/` directory is the vertical's own and always kept. Unlisted `src/routes/` routes
 * are removed with their children. Extension routes are untouched: extension selection
 * decides those. A removed layout that still has kept descendants is an authoring error:
 * inherit the layout explicitly.
 *
 * Generated projects have no `verticals/` directory and no `VERTICAL`, so this is a no-op there.
 */
async function applyInheritedRoutes(routes: RouteConfigEntry[]): Promise<void> {
    const vertical = process.env.VERTICAL;
    if (!vertical) return;
    const listPath = path.join('.', APP_SRC_DIR, VERTICALS_DIR, vertical, 'inherited-routes.json');
    let inherited: Set<string>;
    try {
        const { routes: names } = JSON.parse(await fs.readFile(listPath, 'utf8')) as { routes: string[] };
        inherited = new Set(names.map((name) => `routes/${name}`));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw new Error(`Invalid ${listPath}: ${(error as Error).message}`);
    }
    const ownPrefix = `${VERTICALS_DIR}/${vertical}/`;
    const isKept = (route: RouteConfigEntry) =>
        route.file.startsWith(ownPrefix) || !route.file.startsWith('routes/') || inherited.has(route.file);
    const hasKeptDescendant = (route: RouteConfigEntry): boolean =>
        (route.children ?? []).some((child) => isKept(child) || hasKeptDescendant(child));
    const prune = (entries: RouteConfigEntry[]) => {
        for (let i = entries.length - 1; i >= 0; i--) {
            const route = entries[i];
            if (isKept(route)) {
                if (route.children) prune(route.children);
                continue;
            }
            if (hasKeptDescendant(route)) {
                throw new Error(
                    `Route "${route.file}" contains ${vertical} routes but is not inherited. Add "${route.file.replace(/^routes\//, '')}" to ${listPath}.`
                );
            }
            entries.splice(i, 1);
        }
    };
    prune(routes);
}

/**
 * Discovers all file-based routes, merges extension routes, merges any per-vertical
 * route overrides, and applies site context URL configuration if defined in the
 * project's `config.server.ts`.
 *
 * 1. Discover routes from the filesystem using React Router's `flatRoutes`.
 * 2. Scan `src/extensions/` for extension routes and merge them into the route tree.
 * 3. If `process.env.VERTICAL` is set, scan `src/verticals/${VERTICAL}/routes/` and
 *    merge any matching overrides on top (vertical wins on file-id collision).
 *    If the vertical has an `inherited-routes.json`, drop the `src/routes/` routes it does
 *    not list (see `applyInheritedRoutes`).
 * 4. Load `config.server.ts` from the project root and compile configured SEO aliases.
 * 5. If `app.url.prefix` is configured, wrap routes under the URL prefix
 *    (e.g. `/:siteId/:localeId`).
 *
 * @param options.ignoredRouteFiles - Glob patterns for files to ignore. Defaults to test files.
 * @param options.rootDirectory - Root directory for route discovery, relative to appDirectory.
 * @returns The final route config entries for React Router.
 */
export async function flatRoutes(options?: {
    ignoredRouteFiles?: string[];
    rootDirectory?: string;
}): Promise<RouteConfigEntry[]> {
    const { ignoredRouteFiles = DEFAULT_IGNORED_ROUTE_FILES, rootDirectory } = options ?? {};

    // 1. Discover base routes from filesystem
    const routes = await _flatRoutes({ ignoredRouteFiles, rootDirectory });

    // 2. Discover and merge extension routes
    await discoverExtensionRoutes(ignoredRouteFiles, routes);

    // 3. Discover and merge per-vertical route overrides (no-op when VERTICAL is unset
    //    or the vertical has no routes/ overlay — i.e. in the flattened customer artifact)
    await discoverVerticalRoutes(ignoredRouteFiles, routes);
    await applyInheritedRoutes(routes);

    // 4. Load build-time URL config from the template's config file
    const { app } = await loadConfig();
    const urlConfig = app?.url as Url | undefined;
    if (urlConfig?.prefix || urlConfig?.seoRoutes) {
        try {
            await fs.access(path.join('.', APP_SRC_DIR, APP_WRAPPER_FILE));
        } catch {
            const configuredRouteFeature = urlConfig.prefix
                ? `URL prefix "${urlConfig.prefix}" is`
                : 'SEO route aliases are';
            throw new Error(
                `[storefront-next-runtime] ${configuredRouteFeature} configured but ` +
                    `"${APP_SRC_DIR}/${APP_WRAPPER_FILE}" does not exist. ` +
                    `Create this file with: export { default } from '@salesforce/storefront-next-runtime/routing/app-wrapper';`
            );
        }
    }

    const seoRoutes = applySeoUrlConfig({
        routes,
        config: urlConfig?.seoRoutes,
        routeIds: {
            product: path.posix.join(rootDirectory ?? 'routes', '_app.p.$'),
            category: path.posix.join(rootDirectory ?? 'routes', '_app.c.$'),
            content: path.posix.join(rootDirectory ?? 'routes', '_app.cms.$'),
        },
        wrapperFile: APP_WRAPPER_FILE,
    });

    if (urlConfig?.prefix) {
        return applyUrlConfig({
            routes: seoRoutes,
            urlConfig,
            wrapperFile: APP_WRAPPER_FILE,
        });
    }

    return seoRoutes;
}
