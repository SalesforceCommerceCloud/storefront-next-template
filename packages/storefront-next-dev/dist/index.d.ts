import "./graphql/chunks/analyze-calls.js";
import "./graphql/chunks/generate-in-process.js";
import { t as GraphqlOperationsPluginOptions } from "./graphql/chunks/graphqlOperations.js";
import { parse } from "@babel/parser";
import { Project } from "ts-morph";
import { Runtime } from "@salesforce/storefront-next-runtime/runtime";
import { Plugin, PluginOption, ResolvedConfig } from "vite";

//#region src/plugins/pageDesignerPreloadManifest.d.ts

interface PageDesignerPreloadManifestConfig {
  path?: string;
  requiredTypeIds?: string[];
}
//#endregion
//#region src/plugins/staticRegistry.d.ts

/**
 * Configuration options for the static registry plugin
 */
interface StaticRegistryPluginConfig {
  /**
   * Path to the components directory to scan
   * @default 'src/components'
   */
  componentPath?: string;
  /**
   * Path to the registry file to update
   * Note: The registry file must contain STATIC_REGISTRY_START and STATIC_REGISTRY_END markers
   * and must export a 'registry' variable (or use registryIdentifier to specify a different name)
   * @default 'src/lib/registry.ts'
   */
  registryPath?: string;
  /**
   * Name of the registry variable to use in generated code
   * @default 'registry'
   */
  registryIdentifier?: string;
  /**
   * Whether to fail the build on registry generation errors
   * @default true
   */
  failOnError?: boolean;
  /**
   * Emit and embed a compact Page Designer component preload manifest.
   * Disabled by default.
   */
  preloadManifest?: boolean | PageDesignerPreloadManifestConfig;
}
//#endregion
//#region src/plugins/eventInstrumentationValidator.d.ts
/**
 * Configuration options for the event instrumentation validator plugin
 */
interface EventInstrumentationValidatorConfig {
  /**
   * Path to config module relative to project root
   * @default 'config.server.ts'
   */
  configPath?: string;
  /**
   * Directories to scan for trackEvent calls relative to project root
   * @default ['src']
   */
  scanPaths?: string[];
  /**
   * Whether to fail the build on missing instrumentation
   * @default false (warning only)
   */
  failOnMissing?: boolean;
}
//#endregion
//#region src/plugins/graphqlOperationsLoader.d.ts
/** How a project wires the GraphQL operations plugin into `storefrontNextTargets({ graphql })`. */
interface StorefrontNextGraphqlConfig {
  /**
   * Module that exports the executable schema, relative to the project root. Its presence marks the GraphQL feature
   * as installed: without it there is no plugin. Defaults to `options.schema.module`; options without a schema
   * (transform-only) must name it.
   */
  schemaModule?: string;
  /** Options of the plugin, as `graphqlOperationsPlugin` takes them. */
  options: GraphqlOperationsPluginOptions;
  /** Project root that holds `src/`. Defaults to the `root` of `storefrontNextTargets`. */
  root?: string;
}
//#endregion
//#region src/storefront-next-targets.d.ts
/**
 * Storefront runtime targets: `mrt` is the Managed Runtime (default), `cloudflare` is Cloudflare
 * Workers and `vercel` is Vercel Functions. Selected via the `runtime` option, the `RUNTIME_TARGET`
 * env var (set by `sfnext cloudflare dev|push` and `sfnext vercel build|push`) or the `VERCEL` env
 * var (set by the Vercel platform on its builds). Those that are set must agree, otherwise the build
 * throws. See `detectRuntime`.
 */
type StorefrontNextRuntime = Runtime;
/**
 * Configuration options for the Storefront Next Vite plugin.
 */
interface StorefrontNextTargetsConfig {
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
declare function storefrontNextTargets(config?: Omit<StorefrontNextTargetsConfig, 'runtime' | 'graphql'> & {
  runtime?: 'mrt' | 'vercel';
}): Plugin[];
declare function storefrontNextTargets(config: StorefrontNextTargetsConfig): PluginOption[];
//#endregion
//#region src/plugins/transformTargets.d.ts
declare function transformTargetPlaceholderPlugin(): {
  name: string;
  enforce: "pre";
  configResolved(config: ResolvedConfig): void;
  buildStart(): void;
  transform(code: string, id: string): {
    code: string;
    map: null;
  } | null;
};
//#endregion
//#region src/plugins/componentLoaders.d.ts
/**
 * Configuration options for the component loader strip plugin.
 */
interface ComponentLoadersPluginConfig {
  /**
   * Path prefix (relative to project root) that limits which files are
   * processed. Only modules whose resolved id contains this path segment
   * will be transformed.
   *
   * @default 'src/components'
   */
  componentPath?: string;
}
/**
 * Vite plugin that strips environment-specific loader exports from
 * component modules.
 *
 * Following the React Router convention:
 * - `export const loader` → server-only, stripped from the **client** bundle
 * - `export const clientLoader` → client-only, stripped from the **server** bundle
 *
 * This ensures that server-only code (e.g. API calls, database access) is
 * never included in the client bundle, and vice versa.
 *
 * The plugin only processes files that:
 * 1. Are under the configured `componentPath` directory
 * 2. Contain a `@Component` decorator (i.e. are Page Designer components)
 * 3. Are not test or story files
 */
declare function componentLoadersPlugin(config?: ComponentLoadersPluginConfig): Plugin;
//#endregion
//#region src/plugins/uiTargetDevMode.d.ts
/**
 * @deprecated This plugin has been removed. It was an internal-only debugging aid
 * that could cause build failures when extensions were trimmed. The export is kept
 * as a no-op for backward compatibility and will be removed in v2.
 *
 * **Migration:** Remove any `uiTargetDevMode()` plugin from your `vite.config.ts`,
 * delete `vite-plugins/ui-target-dev-mode.ts` if it exists, and remove the plugin
 * from the Vite plugins array.
 */
interface UITargetDevModeConfig {
  /**
   * @deprecated No longer used
   */
  enabled?: boolean;
  /**
   * @deprecated No longer used
   */
  filterCategory?: string;
  /**
   * @deprecated No longer used
   */
  hintMap?: Record<string, string>;
}
/**
 * @deprecated This plugin has been removed. It was an internal-only debugging aid
 * that could cause build failures when extensions were trimmed. The export is kept
 * as a no-op for backward compatibility and will be removed in v2.
 *
 * **Migration:** Remove any `uiTargetDevMode()` plugin from your `vite.config.ts`,
 * delete `vite-plugins/ui-target-dev-mode.ts` if it exists, and remove the plugin
 * from the Vite plugins array.
 *
 * @returns A no-op Vite plugin
 */
declare function uiTargetDevModePlugin(_config?: UITargetDevModeConfig): Plugin;
//#endregion
//#region src/plugins/hybridProxy.d.ts
interface HybridProxyPluginOptions {
  /** Whether hybrid proxying is enabled */
  enabled: boolean;
  /** SFCC origin URL to proxy non-matching routes to */
  targetOrigin: string;
  /** Cloudflare routing expression (routes matching go to Next) */
  routingRules: string;
  /**
   * Callback that decides if a pathname should be handled by Storefront Next.
   * Called for every request that isn't a Vite internal or SFCC path.
   * Receives the pathname and the raw `routingRules` string; returns true to
   * let React Router handle it, false to proxy to SFCC.
   *
   * @example
   * import { shouldRouteToNext } from './src/lib/ecdn-matcher';
   * hybridProxyPlugin({ routeMatcher: shouldRouteToNext, ... })
   */
  routeMatcher: (pathname: string, routingRules: string) => boolean;
  /** SFCC default site ID (e.g., 'RefArchGlobal'). Required when `enabled` is true. */
  defaultSiteId?: string;
  /** Locale for SFRA paths (e.g., 'en-GB'). Defaults to 'default' if not provided. */
  locale?: string;
  /**
   * The storefront's `url.prefix` (from `config.server.ts`), e.g. `'/:siteId/:localeId'`
   * or `'/:localeId'`. When set, the proxy strips this prefix from the incoming path
   * before decorating to SFRA's `/s/{siteId}/{locale}/…` form, and reuses the
   * site/locale the path already carries instead of the `defaultSiteId`/`locale`
   * fallbacks. This is what keeps a prefixed request like `/uk/cart` from being
   * double-stacked into `/s/{siteId}/{locale}/uk/cart`.
   *
   * Prefix support is OOTB: with `url.prefix` configured, no further opt-in is needed.
   * Leave undefined (or `'/'`) for storefronts that emit bare functional paths.
   */
  urlPrefix?: string;
  /**
   * Known locale identifiers — every locale `id` AND `alias` the storefront serves
   * (e.g. `['en-GB', 'uk', 'de-DE']`). Used to confirm that a captured prefix segment
   * is really a locale before treating it as one, so a bare path like `/cart` under a
   * `/:localeId` prefix isn't mistaken for the locale `cart`. The matched value is
   * passed straight through as the SFRA locale path segment (SFRA resolves both the
   * BM site-path alias `uk` and the canonical `en-GB`).
   */
  localeAliases?: string[];
  /**
   * Known site identifiers — every site `id` AND `alias` the storefront serves
   * (e.g. `['RefArchGlobal', 'global']`). Same role as {@link localeAliases} for the
   * `:siteId` segment of a `/:siteId/:localeId`-style prefix.
   */
  siteAliases?: string[];
  /**
   * Last-resort escape hatch: fully override how an incoming proxy path is rewritten
   * to the SFRA path. Receives the bare pathname (no query) and returns the SFRA path
   * (no query — the proxy re-appends the original query string). Return `null` to fall
   * back to the built-in OOTB rewrite.
   *
   * Prefer leaving this undefined: with `urlPrefix` set the built-in rewrite already
   * handles all standard prefix shapes. Use this only for a non-standard URL model the
   * prefix machinery can't express.
   */
  rewritePath?: (pathname: string) => string | null;
}
/**
 * Vite plugin for hybrid proxying between Storefront Next and legacy SFRA.
 *
 * Uses http-proxy to silently forward non-matching requests to SFCC without visible
 * redirects. Rewrites Set-Cookie headers, Location headers, and HTML/JSON response
 * bodies to keep all navigation within the localhost proxy.
 *
 * Routing decisions are delegated to the `routeMatcher` callback injected via options,
 * keeping the SDK free of template-specific routing logic.
 *
 * @param options - Plugin configuration
 * @returns Vite plugin
 */
declare function hybridProxyPlugin(options: HybridProxyPluginOptions): Plugin;
//#endregion
//#region src/plugins/ecdnMatcher.d.ts
/**
 * Main function: Determines if a pathname should route to Storefront Next
 * or be proxied/redirected to SFRA/legacy backend.
 *
 * @param pathname - URL pathname (e.g., "/search", "/checkout")
 * @param routingRules - Cloudflare routing expression string (optional)
 * @returns true if should route to Storefront Next, false if should proxy to SFRA
 *
 * @example
 * ```typescript
 * const rules = '(http.request.uri.path matches "^/$" or http.request.uri.path matches "^/category.*")';
 *
 * shouldRouteToNext('/', rules);              // true - route to Next
 * shouldRouteToNext('/category/mens', rules); // true - route to Next
 * shouldRouteToNext('/checkout', rules);      // false - proxy to SFRA
 * shouldRouteToNext('/any-path', undefined);  // true - no rules = default to Next
 * ```
 */
declare function shouldRouteToNext(pathname: string, routingRules?: string): boolean;
//#endregion
//#region src/types.d.ts
/**
 * Managed Runtime SSR Configuration
 * Defines which files are server-only vs shared between server and client
 */
interface MrtSsrConfig {
  /** Files that should only be deployed to SSR functions (server-side only) */
  ssrOnly: string[];
  /** Files that should be shared between SSR and client (static assets, client bundles) */
  ssrShared: string[];
  /** SSR function parameters (e.g., Node.js version) */
  ssrParameters: {
    ssrFunctionNodeVersion: string;
    [key: string]: string | number | boolean;
  };
}
//#endregion
//#region src/config.d.ts
/**
 * Build MRT SSR configuration for bundle deployment
 *
 * Defines which files should be:
 * - Server-only (ssrOnly): Deployed only to Lambda functions
 * - Shared (ssrShared): Deployed to both Lambda and CDN
 *
 * @param buildDirectory - Path to the build output directory
 * @param projectDirectory - Path to the project root (reserved for future use)
 * @returns MRT SSR configuration with glob patterns
 */
type RuntimeConfig = {
  runtime?: {
    ssrOnly?: string[];
    ssrShared?: string[];
    ssrParameters?: Record<string, string | number | boolean>;
  };
};
/**
 * Load runtime config from config.server.ts for MRT bundle settings.
 *
 * Keep in sync with @salesforce/storefront-next-runtime/src/config/load-config.ts.
 */

/**
 * Build the MRT SSR configuration from the `runtime` section of `config.server.ts`.
 *
 * Patterns from `runtime` are merged with the defaults rather than replacing them. Pure and
 * synchronous so build tooling that already has the runtime config loaded can reuse the defaults.
 *
 * @param runtime - The `runtime` section of `config.server.ts`, if any
 * @param mode - Build mode; `production` selects the streaming entry point unless `MRT_BUNDLE_TYPE=ssr`
 */
declare const buildMrtSsrConfig: (runtime?: RuntimeConfig["runtime"], mode?: string) => MrtSsrConfig;
//#endregion
//#region src/runtime.d.ts
/**
 * Determine the runtime target the current process builds for.
 *
 * Three inputs can select a runtime: the explicit `runtime` argument, `RUNTIME_TARGET` and `VERCEL`.
 * Any of them may be set, but every one that is set must name the same runtime; otherwise this
 * throws instead of silently letting one win (for example, a `runtime: 'mrt'` left in
 * `vite.config.ts` on a Vercel build). When none is set, the runtime is `Runtime.MRT`.
 *
 * Environment variables:
 * - `RUNTIME_TARGET` - (Optional) Explicit runtime id: `mrt`, `cloudflare` or `vercel`. Any other
 *   non-blank value throws. Set automatically by `sfnext cloudflare dev|push` and
 *   `sfnext vercel build|push`. Example: `RUNTIME_TARGET=vercel`
 * - `VERCEL` - (Optional) Set to `1` by the Vercel platform on its builds; set it yourself for
 *   local Vercel builds. Any non-empty value other than `0`/`false` selects Vercel. Example: `VERCEL=1`
 *
 * @param env - Environment to read (defaults to `process.env`)
 * @param runtime - Explicit runtime (the `runtime` option of `storefrontNextTargets`)
 * @returns The selected runtime id; `Runtime.MRT` when nothing selects another one.
 * @throws When the explicit runtime or `RUNTIME_TARGET` is an unknown value, or when the inputs
 *   that are set name different runtimes
 */
declare function detectRuntime(env?: NodeJS.ProcessEnv, runtime?: Runtime): Runtime;
/**
 * Resolve the runtime target for the current process and verify it is ready to build.
 *
 * For `Runtime.VERCEL` this checks that `sfnext vercel init` has been run in `projectDirectory`
 * (a valid `vercel.json` is present) and throws otherwise. Other runtimes need no setup here.
 *
 * See {@link detectRuntime} for the inputs that select the runtime and how conflicts are handled.
 *
 * @param projectDirectory - Project root holding `vercel.json` (defaults to `process.cwd()`)
 * @param env - Environment to read (defaults to `process.env`)
 * @param runtime - Explicit runtime (the `runtime` option of `storefrontNextTargets`)
 * @throws When the runtime is unknown or the inputs conflict, or it is `VERCEL` and
 *   `sfnext vercel init` has not been run
 */
declare function getRuntime(projectDirectory?: string, env?: NodeJS.ProcessEnv, runtime?: Runtime): Runtime;
//#endregion
export { type ComponentLoadersPluginConfig, type HybridProxyPluginOptions, type StorefrontNextGraphqlConfig, type StorefrontNextTargetsConfig, type UITargetDevModeConfig, buildMrtSsrConfig, componentLoadersPlugin, storefrontNextTargets as default, detectRuntime, getRuntime, hybridProxyPlugin, shouldRouteToNext, transformTargetPlaceholderPlugin, uiTargetDevModePlugin };
//# sourceMappingURL=index.d.ts.map