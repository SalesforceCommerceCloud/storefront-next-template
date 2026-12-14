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
import type { Plugin, PluginOption } from 'vite';
import { fixReactRouterManifestUrlsPlugin } from './plugins/fixReactRouterManifestUrls';
import { readableChunkFileNamesPlugin } from './plugins/readableChunkFileNames';
import { managedRuntimeBundlePlugin } from './plugins/managedRuntimeBundle';
import { patchReactRouterPlugin } from './plugins/patchReactRouter';
import { transformTargetPlaceholderPlugin } from './plugins/transformTargets';
import { actionHooksPlugin } from './plugins/actionHooks';
import { watchConfigFilesPlugin } from './plugins/watchConfigFiles';
import { extensionGatePlugin } from './plugins/extensionGate';
import { staticRegistryPlugin, type StaticRegistryPluginConfig } from './plugins/staticRegistry';
import {
    eventInstrumentationValidatorPlugin,
    type EventInstrumentationValidatorConfig,
} from './plugins/eventInstrumentationValidator';
import { buildMiddlewareRegistryPlugin } from './plugins/buildMiddlewareRegistry';
import { platformEntryPlugin } from './plugins/platformEntry';
import { workspacePlugin } from './plugins/workspace';
import { componentLoadersPlugin } from './plugins/componentLoaders';
import { ssrSourcemapFixPlugin } from './plugins/ssrSourcemapFix';
import { i18nPlugin } from './plugins/i18n';
import { baseConfigPlugin } from './plugins/baseConfig';
import { compiledRoutesPlugin } from './plugins/compiledRoutes';
import { cloudflarePlugins } from './runtimes/cloudflare/vite';
import { loadGraphqlOperationsPlugin, type StorefrontNextGraphqlConfig } from './plugins/graphqlOperationsLoader';
import { Runtime } from '@salesforce/storefront-next-runtime/runtime';
import { getRuntime } from './runtime';
import { vercelPlugin } from './runtimes/vercel/vite';

export type { StorefrontNextGraphqlConfig };

/**
 * Storefront runtime targets: `mrt` is the Managed Runtime (default), `cloudflare` is Cloudflare
 * Workers and `vercel` is Vercel Functions. Selected via the `runtime` option, the `RUNTIME_TARGET`
 * env var (set by `sfnext cloudflare dev|push` and `sfnext vercel build|push`) or the `VERCEL` env
 * var (set by the Vercel platform on its builds). Those that are set must agree, otherwise the build
 * throws. See `detectRuntime`.
 */
export type StorefrontNextRuntime = Runtime;

/**
 * Configuration options for the Storefront Next Vite plugin.
 */
export interface StorefrontNextTargetsConfig {
    /**
     * Runtime target. `'mrt'` (default) composes the Managed Runtime plugin set; `'cloudflare'`
     * swaps in the Cloudflare Workers plugin set (Cloudflare Vite plugin, worker-friendly
     * `define` / `resolve` / `ssr`, manual-chunks scrub for SSR); `'vercel'` swaps the Managed
     * Runtime bundle plugins for the Vercel plugin (requires `sfnext vercel init`). The optional
     * `RUNTIME_TARGET` env var (`mrt` | `cloudflare` | `vercel`, set by `sfnext cloudflare dev|push`
     * and `sfnext vercel build|push`) and `VERCEL` env var (set by the Vercel platform on its builds)
     * select the runtime too. Every one of the three that is set must name the same runtime,
     * otherwise this throws; so leave this unset when the same project builds for more than one
     * runtime. When none is set, defaults to `'mrt'`. An unknown value throws.
     *
     * @default 'mrt' (or the runtime selected by RUNTIME_TARGET / VERCEL)
     */
    runtime?: StorefrontNextRuntime;

    /**
     * Project root passed to the Cloudflare plugin set (ignored on MRT) and used to find the GraphQL schema module
     * (see `graphql`).
     * Defaults to `process.cwd()` — usually correct.
     *
     * @default process.cwd()
     */
    root?: string;

    /**
     * Cloudflare-target options. Ignored on MRT.
     */
    cloudflare?: {
        /**
         * Extra packages to add to `ssr.noExternal` on the Cloudflare build. Useful when a
         * customer-authored package imports a workspace-only dependency that the Workers
         * runtime can't `require` at runtime.
         *
         * @default []
         */
        passthrough?: string[];

        /**
         * Override the local emulator's persist-state directory used in `vite dev`.
         * Default: `<root>/node_modules/.sfnext/cloudflare/state` (gitignored, auto-wiped on
         * `rm -rf node_modules`). Pass `false` to disable persistence entirely.
         */
        persistStatePath?: string | false;
    };

    /**
     * Vite's `ConfigEnv.command` (`'build'` or `'serve'`), when available.
     * Only meaningful on the Cloudflare target, where it picks between the
     * build-time and dev-time Cloudflare config. The common
     * `defineConfig({ plugins: [...] })` object-literal form of a Vite
     * config can't supply this — pass it through from the functional
     * `defineConfig(({ command }) => ({ plugins: [storefrontNextTargets({
     * runtime: 'cloudflare', command })] }))` form instead for an exact match.
     * Omitting it falls back to a `NODE_ENV`-based guess. Ignored on MRT.
     */
    command?: 'build' | 'serve';

    /**
     * Enable human-readable chunk file names for easier debugging in production builds.
     * When enabled, chunk files will be named based on their source location
     * rather than just the file name and random hashes.
     *
     * This is useful to identify the chunk files and is usually used in development,
     * in conjunction with the bundle analyzer.
     *
     * Example:
     *
     * ```
     * (package)-(pkg-name)-index.[hash].js
     * (components)-(ui)-(inputs)-(TextField)-index.[hash].js
     * ```
     *
     * Instead of:
     *
     * ```
     * index.[hash].js
     * ```
     *
     * @default false
     */
    readableChunkNames?: boolean;

    /**
     * Configuration for the static registry plugin that automatically generates
     * component registrations based on @Component decorators.
     *
     * Set to `false` to disable the static registry plugin entirely.
     *
     * @default { componentPath: 'src/components', registryPath: 'src/lib/registry.ts' }
     */
    staticRegistry?: StaticRegistryPluginConfig;

    /**
     * Configuration for the event instrumentation validator plugin that validates
     * all enabled analytics event toggles have corresponding trackEvent() calls.
     *
     * Set to `false` to disable the validator entirely.
     *
     * @default { configPath: 'config.server.ts', scanPaths: ['src'], failOnMissing: false }
     */
    eventInstrumentationValidator?: EventInstrumentationValidatorConfig | false;

    /**
     * Wires the GraphQL operations plugin (typed operations, persisted-operations manifest, schema contract) into the
     * build. The project supplies the paths and options; the SDK loads the plugin on demand and adds none when the
     * schema module does not exist or the optional `graphql` peers are not installed, so a project without the
     * GraphQL feature builds unchanged.
     *
     * The plugin is created asynchronously, so a config with this option returns `PluginOption[]`.
     *
     * @see StorefrontNextGraphqlConfig
     */
    graphql?: StorefrontNextGraphqlConfig;
}

/**
 * Storefront Next Vite plugin that powers the React Router app.
 *
 * Composes one of two plugin sets based on {@link StorefrontNextTargetsConfig.runtime}:
 *
 *   - `'mrt'` (default) — Managed Runtime build: lambda adapter,
 *     workspace-mode proxy plugin, platform entry, etc.
 *   - `'cloudflare'` — Cloudflare Workers build: the Cloudflare Vite plugin
 *     with in-memory Cloudflare config, worker-friendly `define` / `resolve`
 *     / `ssr` settings, SSR `manualChunks` scrub.
 *
 * The shared plugins (i18n, action-hooks, component-loaders, target
 * placeholders, middleware registry) are the same on both targets and
 * compose into both sets.
 *
 * @param config - Configuration options for the plugin
 * @returns An array of Vite plugins. Typed `Plugin[]` for the MRT target (the default); the Cloudflare
 *   target, and any config that passes `graphql`, return `PluginOption[]` because those plugin sets can include
 *   async plugin options.
 *
 * @example
 * // Default (MRT)
 * export default defineConfig({
 *   plugins: [storefrontNextTargets()]
 * })
 *
 * @example
 * // Cloudflare (or rely on RUNTIME_TARGET=cloudflare from `sfnext cloudflare dev` / `sfnext cloudflare push`)
 * export default defineConfig({
 *   plugins: [storefrontNextTargets({ runtime: 'cloudflare' })]
 * })
 */
export function storefrontNextTargets(
    config?: Omit<StorefrontNextTargetsConfig, 'runtime' | 'graphql'> & { runtime?: 'mrt' | 'vercel' }
): Plugin[];
export function storefrontNextTargets(config: StorefrontNextTargetsConfig): PluginOption[];
export function storefrontNextTargets(config: StorefrontNextTargetsConfig = {}): Plugin[] | PluginOption[] {
    // Throws on an unknown runtime, or when building for Vercel without `sfnext vercel init` having been run.
    const runtime = getRuntime(config.root ?? process.cwd(), process.env, config.runtime);
    const {
        readableChunkNames = false,
        staticRegistry = {
            componentPath: '',
            registryPath: '',
        },
        eventInstrumentationValidator = {
            configPath: 'config.server.ts',
            scanPaths: ['src'],
            failOnMissing: false,
        },
        root = process.cwd(),
        cloudflare,
        command,
        graphql,
    } = config;

    // Plugin composition. Two paths:
    //   - MRT (and Vercel, which swaps the Managed Runtime bundle plugins for
    //     `vercelPlugin()`) preserves the canonical order (baseConfig, i18n,
    //     managed-runtime, RR manifest fixes, platform entry, then the
    //     shared transform / action-hooks / watch / middleware / ssr
    //     fixups). Several entries depend on each other's order
    //     (patchReactRouter before platformEntry, etc.).
    //   - Cloudflare replaces the MRT-only entries (managed-runtime-bundle,
    //     fixRRManifest, patchRR, platformEntry, ssrSourcemapFix,
    //     workspace) with the Cloudflare Vite plugin set; the shared
    //     entries stay in the same relative order.
    const plugins: PluginOption[] =
        runtime === 'cloudflare'
            ? [
                  baseConfigPlugin(),
                  extensionGatePlugin(),
                  i18nPlugin(),
                  ...cloudflarePlugins({
                      root,
                      passthrough: cloudflare?.passthrough ?? [],
                      persistStatePath: cloudflare?.persistStatePath,
                      command,
                  }),
                  transformTargetPlaceholderPlugin(),
                  actionHooksPlugin(),
                  watchConfigFilesPlugin(),
                  buildMiddlewareRegistryPlugin(),
                  compiledRoutesPlugin(),
              ]
            : [
                  baseConfigPlugin(),
                  extensionGatePlugin(),
                  ...(process.env.SCAPI_PROXY_HOST ? [workspacePlugin()] : []),
                  i18nPlugin(),
                  // Vercel replaces the Managed Runtime bundle plugins (MRT entry files, asset-URL
                  // runtime rewriting) with `vercelPlugin()`; everything else is shared.
                  ...(runtime === Runtime.VERCEL
                      ? [vercelPlugin()]
                      : [managedRuntimeBundlePlugin(), fixReactRouterManifestUrlsPlugin()]),
                  patchReactRouterPlugin(),
                  platformEntryPlugin({ runtime }),
                  transformTargetPlaceholderPlugin(),
                  actionHooksPlugin(),
                  watchConfigFilesPlugin(),
                  buildMiddlewareRegistryPlugin(),
                  ssrSourcemapFixPlugin(),
                  compiledRoutesPlugin(),
              ];

    // Add static registry plugin if enabled (both targets)
    if (staticRegistry?.componentPath && staticRegistry?.registryPath) {
        plugins.push(staticRegistryPlugin(staticRegistry));

        // Strip server-only `loader` exports from the client bundle and client-only `clientLoader` exports from the
        // server bundle
        plugins.push(
            componentLoadersPlugin({
                componentPath: staticRegistry.componentPath,
            })
        );
    }

    // Add event instrumentation validator plugin if not explicitly disabled
    if (eventInstrumentationValidator !== false) {
        plugins.push(eventInstrumentationValidatorPlugin(eventInstrumentationValidator));
    }

    if (readableChunkNames) {
        plugins.push(readableChunkFileNamesPlugin());
    }

    // Created asynchronously (the GraphQL entry loads on demand); Vite awaits it like any other plugin option.
    if (graphql) {
        plugins.push(loadGraphqlOperationsPlugin(graphql.root ?? root, graphql));
    }

    return plugins;
}
