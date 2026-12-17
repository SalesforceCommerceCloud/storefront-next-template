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
import { resolve } from 'node:path';
import { normalizePath, type Plugin } from 'vite';

const publicId = 'virtual:storefront-next/compiled-routes';
const resolvedId = `\0${publicId}`;
const manifestResolvedId = '\0virtual:react-router/server-manifest';

// Only this SDK adapter depends on the private manifest. No route modules or server
// build are imported, so middleware can match metadata without a server-build cycle.
const source = `
import manifest from 'virtual:react-router/server-manifest';
const fail = () => { throw new Error('Unsupported React Router compiled route manifest shape'); };
if (!manifest || !manifest.routes || typeof manifest.routes !== 'object' || Array.isArray(manifest.routes)) fail();
const routes = Object.create(null);
for (const [key, entry] of Object.entries(manifest.routes)) {
    if (!entry || typeof entry.id !== 'string' || entry.id !== key ||
        typeof entry.hasDefaultExport !== 'boolean' || typeof entry.hasErrorBoundary !== 'boolean') fail();
    for (const name of ['parentId', 'path']) {
        if (entry[name] !== undefined && typeof entry[name] !== 'string') fail();
    }
    for (const name of ['index', 'caseSensitive']) {
        if (entry[name] !== undefined && typeof entry[name] !== 'boolean') fail();
    }
    routes[key] = Object.freeze({ id: entry.id, parentId: entry.parentId, path: entry.path,
        index: entry.index, caseSensitive: entry.caseSensitive,
        isDocument: entry.hasDefaultExport || entry.hasErrorBoundary });
}
// Validate parent references and cycles in linear time before a tree can be cached.
const visited = new Set();
for (const route of Object.values(routes)) {
    const chain = new Set();
    let current = route;
    while (current && !visited.has(current.id)) {
        if (chain.has(current.id)) fail();
        chain.add(current.id);
        if (current.parentId !== undefined && !routes[current.parentId]) fail();
        current = routes[current.parentId];
    }
    for (const id of chain) visited.add(id);
}
export default Object.freeze({ routes: Object.freeze(routes) });
`;

type RouteEntry = {
    id: string;
    parentId?: string;
    file: string;
    path?: string;
    index?: boolean;
    caseSensitive?: boolean;
};
type ServerBundles = (args: { branch: RouteEntry[] }) => string | Promise<string>;

/**
 * React Router builds one server manifest per server bundle, and the adapter reads exactly one, so it is
 * only valid when every route lands in the same bundle. This is the case for a single-bundle setup such as
 * the Vercel preset's, and not for a genuine per-route split.
 */
async function assertSingleServerBundle(serverBundles: ServerBundles, routes: Record<string, RouteEntry>) {
    const branchOf = (route: RouteEntry): RouteEntry[] => {
        const branch: RouteEntry[] = [];
        for (
            let current: RouteEntry | undefined = route;
            current;
            current = current.parentId ? routes[current.parentId] : undefined
        ) {
            branch.unshift(current);
        }
        return branch;
    };
    const ids = new Set(
        // `async` normalizes the sync-or-async return so every element is a Promise.
        await Promise.all(Object.values(routes).map(async (route) => serverBundles({ branch: branchOf(route) })))
    );
    if (ids.size > 1) {
        throw new Error(
            'Storefront Next compiled routes do not support React Router serverBundles that split routes into multiple bundles'
        );
    }
}

/** Expose server-only, semantic compiled metadata across React Router dev and build. */
export function compiledRoutesPlugin(): Plugin {
    let serverBundles: unknown;
    let routeEntries: Record<string, RouteEntry> = {};
    let routeFiles = new Set<string>();
    return {
        name: 'storefront-next:compiled-routes',
        configResolved(config) {
            const context = (
                config as typeof config & {
                    __reactRouterPluginContext?: {
                        reactRouterConfig: {
                            serverBundles?: unknown;
                            appDirectory?: string;
                            routes?: Record<string, RouteEntry>;
                        };
                    };
                }
            ).__reactRouterPluginContext;
            serverBundles = context?.reactRouterConfig.serverBundles;
            const { appDirectory, routes } = context?.reactRouterConfig ?? {};
            routeEntries = routes ?? {};
            routeFiles = new Set(
                appDirectory && routes
                    ? Object.values(routes).map((route) => normalizePath(resolve(appDirectory, route.file)))
                    : []
            );
        },
        async resolveId(id, _importer, options) {
            if (id !== publicId) return;
            // Vite scans raw route sources before React Router removes server exports.
            // Keep this virtual module external to that scan; actual client resolution
            // still fails below, and the server manifest is never loaded by the scanner.
            if ((options as typeof options & { scan?: boolean })?.scan) return { id: publicId, external: true };
            if (typeof serverBundles === 'function') {
                await assertSingleServerBundle(serverBundles as ServerBundles, routeEntries);
            }
            if (!(options?.ssr || this.environment?.config.consumer === 'server')) {
                throw new Error(`${publicId} is server-only`);
            }
            return resolvedId;
        },
        load(id) {
            if (id === resolvedId) return source;
        },
        hotUpdate({ file }) {
            if (this.environment.config.consumer !== 'server') return;
            // Only route modules (exports, default export) feed the manifest; skip every other save.
            if (!routeFiles.has(file)) return;
            const { moduleGraph, hot } = this.environment;
            const adapter = moduleGraph.getModuleById(resolvedId);
            if (!adapter) return;
            // RR's HMR comparison omits hasDefaultExport. Recompute the private
            // manifest too, including changes to re-exported route dependencies.
            const manifest = moduleGraph.getModuleById(manifestResolvedId);
            if (manifest) moduleGraph.invalidateModule(manifest);
            moduleGraph.invalidateModule(adapter);
            // Environment API runners cache evaluated exports separately. The
            // changed route need not be imported by this metadata-only adapter,
            // so a file-scoped reload would leave its evaluated entrypoint stale.
            hot.send({ type: 'full-reload' });
        },
    };
}
