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
 * Cloudflare-target helpers for {@link storefrontNextTargets}. Every export
 * here is internal — customers don't import from this module directly.
 * The single public entry is {@link storefrontNextTargets}, which
 * dispatches to either MRT or Cloudflare plugin composition based on its
 * `runtime` argument or the `RUNTIME_TARGET` env var.
 */

import { isAbsolute, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin, PluginOption, SSROptions, UserConfig } from 'vite';
import { platformEntryPlugin } from '../../plugins/platformEntry';
import { loadWorkerConfig } from './config-loader';

/**
 * Narrow shape of the Cloudflare Vite plugin module. Typed inline so
 * `tsc --noEmit` on this SDK package does not need the peer dep
 * installed in its own `node_modules` to build the declaration files —
 * the real types are resolved only in the customer project where the
 * plugin is a hard dependency.
 */
type VitePluginModule = {
    cloudflare: (options: {
        viteEnvironment?: { name: string };
        configPath?: string;
        config?: Record<string, unknown>;
        persistState?: boolean | { path: string };
    }) => Plugin[];
};

/**
 * Root URL path the platform serves the uploaded client tree from
 * (e.g. `/assets/<file>.js`). Intended to be sourced later from the platform's
 * Cloudflare contract entry (`build.assetBasePath`); it is shaped so only the source
 * of this value changes.
 */
export const ASSET_BASE_PATH = '/';

/**
 * `process.env.NODE_ENV` substitution. Without it, library code reading
 * `process.env.NODE_ENV` keeps the development branches active, adding
 * ~250 KB of React-DOM-dev / React-Router-dev to the cold-start bundle.
 */
function defineFlags(mode: string): Record<string, string> {
    const nodeEnv = mode === 'production' ? 'production' : mode === 'test' ? 'test' : 'development';
    return {
        __DEV__: `${mode !== 'production'}`,
        __TEST__: `${mode === 'test'}`,
        'process.env.NODE_ENV': JSON.stringify(nodeEnv),
        // Read by `getClientBundlePath()` in the runtime package.
        __SFNEXT_ASSET_BASE_PATH__: JSON.stringify(ASSET_BASE_PATH),
    };
}

/**
 * Aliases the Cloudflare build needs. The customer's `@/*` and `@/config/server`
 * mappings flow from their own `tsconfig.json` via `vite-tsconfig-paths`
 * — we don't redeclare them here. The only Cloudflare-specific alias is
 * the React DOM `server.edge` swap.
 */
function resolveAliases(): Record<string, string> {
    return {
        // `react-dom/server` ships ~232 KB of legacy renderer Vite would otherwise
        // pull in. The Cloudflare runtime only calls `renderToReadableStream` from the Cloudflare entry.
        'react-dom/server': 'react-dom/server.edge',
    };
}

/** SSR config block for the Cloudflare build. */
function ssrConfig(noExternal: string[]): SSROptions {
    const conditions = ['workerd', 'worker', 'production', 'import', 'module', 'default'];
    return {
        // The Cloudflare runtime entry under `@salesforce/storefront-next-runtime/cloudflare`
        // is workspace-resolved at SDK-dev time; force it through the SSR
        // transform so the Cloudflare runtime can evaluate it as ESM. DO NOT add react /
        // react-dom / react-router here — that produces duplicate
        // ReactSharedInternals across prebundle chunks and breaks hooks.
        noExternal: ['@salesforce/storefront-next-runtime', ...noExternal],
        target: 'webworker',
        resolve: {
            conditions,
            externalConditions: conditions,
        },
    };
}

/**
 * Wrap the Cloudflare Vite plugin so it loads dynamically — the dep is
 * an optional peer of `storefront-next-dev`, so this code path only
 * triggers when the customer has installed the Cloudflare build deps.
 *
 * The string-built specifier prevents `tsc --noEmit` on the SDK from
 * trying to resolve the plugin module specifier at type-check time.
 * The actual import happens in the customer project where the dep is
 * installed.
 */
async function loadVitePlugin(
    config: Record<string, unknown>,
    persistState: { path: string } | false | undefined
): Promise<Plugin[]> {
    // Build the specifier at runtime to keep tsc from following it.
    const specifier = ['@cloudflare', 'vite-plugin'].join('/');
    const mod = (await import(/* @vite-ignore */ specifier)) as VitePluginModule;
    const plugins = mod.cloudflare({
        viteEnvironment: { name: 'ssr' },
        config,
        ...(persistState !== undefined ? { persistState } : {}),
    });
    // The plugin factory returns a stack of ~15 plugins (orchestrator + RSC,
    // dev, preview, virtual modules, nodejs-compat, etc.). The first
    // entry (the orchestrator) sequences the rest via
    // its lifecycle hooks; tagging it `enforce: 'pre'` is enough to win
    // ordering against React Router regardless of where the customer
    // places `storefrontNext()` in their `vite.config.ts`. The other 14
    // plugins drive their behavior off direct hook registration and are
    // unaffected by `enforce`.
    const pre: Plugin = { ...plugins[0], enforce: 'pre' as const };
    const rest = plugins.slice(1).map(stripOutputConfigWriters);
    return [pre, ...rest];
}

/**
 * Disable the Cloudflare plugin's `output-config` write hooks.
 *
 * The plugin emits three on-disk artifacts our pipeline doesn't use:
 *
 *   1. a deploy redirect file under the project root (via
 *      `writeBundle`). We don't run a separate deploy tool
 *      from the project root; `sfnext cloudflare dev` / `sfnext cloudflare push`
 *      wrap the whole pipeline.
 *   2. a runtime config JSON under `build/server/` (via
 *      `generateBundle`) — duplicates
 *      the compatibility payload `loadWorkerConfig` already assembles
 *      internally from `COMPATIBILITY_DATE` / `COMPATIBILITY_FLAGS`
 *      (`config-loader.ts`); `sfnext cloudflare push` never reads this file,
 *      and the platform it uploads to rejects that config field outright.
 *   3. `build/client/.assetsignore` (via `generateBundle`) — tells a
 *      generic asset uploader to skip generated config / dev-vars files. We
 *      never produce those (no `configPath` passed) and our own
 *      asset-collection logic ignores non-static files explicitly.
 *
 * Nulling both hooks on this one plugin removes every vendor-specific
 * artifact from disk while leaving the other 14 plugins (RSC, dev,
 * preview, virtual modules, nodejs-compat, etc.) untouched. The Cloudflare
 * bundle (`build/server/index.js`) is emitted by Vite's normal build
 * pipeline — not this plugin — so dropping these hooks doesn't affect
 * the actual bundle.
 */
function stripOutputConfigWriters(plugin: Plugin): Plugin {
    if (plugin.name !== 'vite-plugin-cloudflare:output-config') return plugin;
    return { ...plugin, generateBundle: undefined, writeBundle: undefined };
}

/**
 * Inner config plugin that contributes `define`, `resolve.alias`,
 * `optimizeDeps`, `ssr`, `envPrefix`, and `build.sourcemap`.
 *
 * Lives on the `config()` hook (not `configResolved`) so Vite folds
 * these values into its own defaults via `mergeConfig`. `mode` is read
 * from the `ConfigEnv` Vite passes the hook.
 */
function cloudflareBaseConfigPlugin(options: { passthrough: string[] }): Plugin {
    const { passthrough } = options;
    const browserAsyncHooks = resolveBrowserAsyncHooksStub();
    return {
        name: 'sfnext-cloudflare:base-config',
        enforce: 'pre',
        config(_config, env) {
            const { mode } = env;

            const config: UserConfig = {
                build: { sourcemap: true },
                envPrefix: ['VITE_', 'PUBLIC_', 'PUBLIC__'],
                define: defineFlags(mode),
                resolve: {
                    alias: resolveAliases(),
                    dedupe: ['react', 'react-dom', 'react-router'],
                },
                optimizeDeps: {
                    include: ['react-router'],
                    // `sonner` / `lucide-react` import React via their own
                    // CJS wrappers; Vite's SSR prebundler gives each
                    // prebundle its own `__commonJS` closure, producing
                    // separate `ReactSharedInternals` instances. Excluding
                    // forces Vite to serve the real ESM modules so they
                    // share React's instance.
                    exclude: ['sonner', 'lucide-react'],
                },
                ssr: ssrConfig(passthrough),
            };
            return config;
        },
        // Per-environment override for `node:async_hooks`: the SDK's
        // Cloudflare-context registry does a static
        // `import 'node:async_hooks'`. The Cloudflare runtime resolves it natively
        // via `nodejs_compat` on the server. The client bundle would
        // otherwise see Vite's import-analysis externalize the
        // specifier to `__vite-browser-external` (rollup then fails
        // because `AsyncLocalStorage` isn't an export of the stub),
        // or emit a bare `node:async_hooks` import the browser tries
        // to fetch. Redirect to a no-op stub for the client target.
        // The registry is never executed on the client; the stub
        // exists purely so the static import resolves.
        resolveId(source, _importer, opts) {
            if (source !== 'node:async_hooks') return null;
            // Vite passes `ssr: false` (or omits it) for the client
            // build environment; the SSR / Cloudflare build sets
            // `ssr: true` and we leave `node:async_hooks` alone there.
            if (opts?.ssr) return null;
            return browserAsyncHooks;
        },
    };
}

/**
 * Configure the SSR build environment for the Cloudflare runtime target.
 *
 * Two pieces:
 *
 *   1. Force `format: 'es'` + `inlineDynamicImports: true` on the SSR
 *      rollup output. React Router pre-configures the SSR env for Node
 *      (CJS), but our SSR build IS the Cloudflare bundle — the Cloudflare runtime refuses
 *      anything other than ESM. Without this, the entry exits with
 *      `ReferenceError: exports is not defined` at request time.
 *   2. Strip the MRT preset's locale-aware `manualChunks` from SSR.
 *      `inlineDynamicImports: true` (forced by the Cloudflare bundler) is
 *      incompatible with `manualChunks`, so Rollup rejects the combo.
 *      Client build keeps the chunking behavior intact.
 */
function scrubSsrManualChunks(): Plugin {
    const stripManualChunks = (output: unknown): void => {
        if (!output) return;
        if (Array.isArray(output)) {
            for (const o of output) delete (o as { manualChunks?: unknown }).manualChunks;
            return;
        }
        delete (output as { manualChunks?: unknown }).manualChunks;
    };
    return {
        name: 'sfnext-cloudflare:scrub-ssr-manual-chunks',
        apply: 'build',
        configEnvironment(name, envConfig) {
            if (!name.toLowerCase().includes('ssr')) return;
            stripManualChunks(envConfig.build?.rollupOptions?.output);
            // Force ESM output so the Cloudflare runtime can load the bundle. Vite's
            // SSR default is CJS — fine for Node, broken for the Cloudflare runtime.
            envConfig.build = envConfig.build ?? {};
            envConfig.build.rollupOptions = envConfig.build.rollupOptions ?? {};
            envConfig.build.rollupOptions.output = {
                ...(envConfig.build.rollupOptions.output as Record<string, unknown> | undefined),
                format: 'es',
                inlineDynamicImports: true,
            };
        },
    };
}

/**
 * Absolute path to the SDK's Cloudflare `entry.server` default, used by
 * `platformEntryPlugin` when the customer hasn't ejected. tsdown bundles
 * `src/runtimes/cloudflare/vite.ts` into `dist/index.js`; the Cloudflare entry sibling lands
 * at `dist/entry/server.cloudflare.js`. Resolved off `import.meta.url` so the
 * path tracks the SDK install location wherever pnpm hoists it.
 */
function resolveDefaultServerEntry(): string {
    return fileURLToPath(new URL('./entry/server.cloudflare.js', import.meta.url));
}

/**
 * Absolute path to the browser-side `node:async_hooks` stub (alongside
 * `entry/server.cloudflare.js` in `dist/`). The Cloudflare Vite plugin aliases the
 * bare specifier to this file for the client environment only —
 * The Cloudflare runtime's nodejs_compat resolves the real module on the server, but
 * the client bundle would otherwise emit a bare `node:async_hooks`
 * import that the browser fails to fetch (NAME_NOT_RESOLVED / CORS).
 */
function resolveBrowserAsyncHooksStub(): string {
    return fileURLToPath(new URL('./cloudflare/browser-stubs/async-hooks.js', import.meta.url));
}

/** Resolve the persist-state path for the Cloudflare Vite plugin. */
function resolvePersistState(persistStatePath: string | false | undefined, root: string): { path: string } | false {
    if (persistStatePath === false) return false;
    const configured = persistStatePath ?? 'node_modules/.sfnext/cloudflare/state';
    const absolute = isAbsolute(configured) ? configured : resolvePath(root, configured);
    return { path: absolute };
}

/**
 * Detect whether the current process is running under Vitest. Used to
 * skip the Cloudflare Vite plugin (which depends on a fully-resolved
 * Cloudflare runtime config and the optional Cloudflare Vite plugin peer dep)
 * when {@link storefrontNextTargets} is called inside `vitest.config.ts`
 * or unit tests. Vitest sets `VITEST=true` before evaluating the config
 * file; we also check `NODE_ENV=test` so non-standard test runners that
 * only flip `NODE_ENV` still work.
 */
function isTestMode(): boolean {
    return process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
}

/**
 * Resolve which `loadWorkerConfig` mode to use for the Cloudflare Vite
 * plugin's Cloudflare runtime config: `'build'` during `react-router build`,
 * `'dev'` for `react-router dev` / `sfnext cloudflare dev`.
 *
 * Vite's own `ConfigEnv.command` (`'build'` vs `'serve'`) is the
 * authoritative signal for this, so callers that have it in hand should
 * pass it straight through. The one path that doesn't is the common
 * `defineConfig({ plugins: [...] })` object-literal form of a Vite
 * config — there, `storefrontNextTargets()` runs at module-evaluation
 * time, before Vite has told anyone what command it's running. Falls
 * back to `NODE_ENV === 'production'` when `command` is omitted; a
 * customer using the functional `defineConfig(({ command }) => ({...}))`
 * form can thread the real value through
 * `storefrontNextTargets({ command })` for an exact match instead.
 */
export function resolveWorkerConfigMode(command?: 'build' | 'serve'): 'dev' | 'build' {
    if (command) return command === 'build' ? 'build' : 'dev';
    return process.env.NODE_ENV === 'production' ? 'build' : 'dev';
}

/**
 * Cloudflare plugin set composed by {@link storefrontNextTargets} when
 * `runtime === 'cloudflare'` (or `RUNTIME_TARGET=cloudflare`). Internal — customers
 * never call this directly.
 *
 * @param root          Project root (usually `process.cwd()`).
 * @param passthrough   Extra packages to add to `ssr.noExternal`.
 * @param persistStatePath  local Cloudflare emulator persist-state directory; `false` disables.
 * @param command       Vite's `ConfigEnv.command`, when the caller has it (see
 *                      {@link resolveWorkerConfigMode}). Omit to fall back to a
 *                      `NODE_ENV`-based guess.
 */
export function cloudflarePlugins(options: {
    root: string;
    passthrough?: string[];
    persistStatePath?: string | false;
    command?: 'build' | 'serve';
}): PluginOption[] {
    const { root, passthrough = [], persistStatePath, command } = options;
    const persistState = resolvePersistState(persistStatePath, root);

    const plugins: PluginOption[] = [
        // Contributes define / resolve / optimizeDeps / ssr via config().
        cloudflareBaseConfigPlugin({ passthrough }),
        // Wrap React Router's `entry.server` (the customer's eject if
        // present, otherwise the SDK's Cloudflare default — RR ships only a
        // Node default that uses `renderToPipeableStream`, which the Cloudflare runtime
        // can't satisfy). The platform composition layer (otel
        // instrumentation, etc.) is applied to either path.
        platformEntryPlugin({ defaultServerEntry: resolveDefaultServerEntry() }),
    ];

    // Skip the Cloudflare Vite plugin (and the in-memory Cloudflare runtime config
    // load it depends on) under Vitest — the env-var validation in
    // `loadWorkerConfig` would throw, and the optional peer dep may not be
    // installed in test fixtures. Real `vite dev` / `vite build` still
    // includes it because `VITEST` is unset in those contexts.
    if (!isTestMode()) {
        plugins.push(
            // The Cloudflare Vite plugin MUST come before reactRouter() and
            // share the React Router SSR env. We resolve the Cloudflare runtime config
            // entirely in memory via `loadWorkerConfig` and hand the result to
            // the plugin via the `config` option — no files written.
            (async (): Promise<Plugin[]> => {
                const mode = resolveWorkerConfigMode(command);
                const { workerConfig } = await loadWorkerConfig({ cwd: root, mode });
                return loadVitePlugin(workerConfig, persistState);
            })()
        );
    }

    plugins.push(scrubSsrManualChunks());
    return plugins;
}
