import { RouteConfigEntry } from "@react-router/dev/routes";

//#region src/routing/flat-routes.d.ts

/**
 * What an extension's optional `src/extensions/<name>/route-config.ts` default-exports. The file runs at route
 * discovery time (typegen, dev, build), so it may read `process.env`; it must not import app code (`@/...`).
 */
interface ExtensionRouteConfig {
  /** Globs, relative to the extension's `routes/` folder, of route files to leave out of the route tree. */
  ignoredRouteFiles?: string[];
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
declare function extensionRoutes(options?: {
  ignoredRouteFiles?: string[];
}): Promise<RouteConfigEntry[]>;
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
declare function flatRoutes(options?: {
  ignoredRouteFiles?: string[];
  rootDirectory?: string;
}): Promise<RouteConfigEntry[]>;
//#endregion
//#region src/routing/merge-routes.d.ts

/**
 * Merges extension routes into the main routes array, handling route nesting.
 * Routes without IDs are added directly to the routes array. Routes with IDs are processed
 * to remove the extension prefix and are either:
 * - Added as children of existing routes (if a nearest route is found via prefix matching)
 * - Replace existing routes (if an exact match is found)
 * - Added directly to the routes array (if no matching route exists)
 *
 * When adding as a child, the parent route's path is clipped from the child route's path.
 *
 * @param routes - The main routes array to merge into (mutated in place)
 * @param extensionRoutes - The extension routes to merge
 * @param extensionIdPrefix - The prefix to remove from extension route IDs (e.g., "extensions/store-locator/")
 */
declare function mergeRoutes(routes: RouteConfigEntry[], extensionRoutes: RouteConfigEntry[], extensionIdPrefix: string): void;
//#endregion
export { type ExtensionRouteConfig, extensionRoutes, flatRoutes, mergeRoutes };
//# sourceMappingURL=routing.d.ts.map