import { d as readExtensionRegistry, i as filterEnabledExtensionFolders, l as EXTENSION_REGISTRY_FILE, o as isExtensionEnabled } from "./import-with-extension-states.js";
import { t as loadConfig } from "./load-config.js";
import { t as applyUrlConfig } from "./apply-url-config.js";
import path from "node:path";
import fs from "node:fs/promises";
import { flatRoutes as flatRoutes$1 } from "@react-router/fs-routes";
import { getAppDirectory } from "@react-router/dev/routes";

//#region src/routing/route-tree.ts
function resolveRoutePath(parentPath, routePath) {
	if (!routePath) return parentPath;
	if (routePath.startsWith("/")) return routePath.slice(1);
	return [parentPath, routePath].filter(Boolean).join("/");
}
/**
* Visits a nested React Router config depth-first and resolves each route's
* complete path relative to the route tree root.
*/
function visitRouteTree(routes, visitor, parentPath = "") {
	for (const route of routes) {
		const resolvedPath = resolveRoutePath(parentPath, route.path);
		visitor(route, resolvedPath);
		if (route.children) visitRouteTree(route.children, visitor, resolvedPath);
	}
}

//#endregion
//#region src/routing/seo-route-config.ts
const VALID_PREFIX = /^[A-Za-z0-9_-]+$/;
const RESERVED_PREFIXES = new Set(["action", "resource"]);
function normalizeSeoRoutePrefix(prefix) {
	return prefix.toLowerCase();
}
function validatePrefix(prefix, siteId, resourceType) {
	if (typeof prefix !== "string" || !VALID_PREFIX.test(prefix)) throw new Error(`[storefront-next-runtime] Invalid SEO route prefix for site "${siteId}" ${resourceType}. Expected one static segment containing only letters, digits, hyphens, or underscores; received "${String(prefix)}".`);
	if (RESERVED_PREFIXES.has(normalizeSeoRoutePrefix(prefix))) throw new Error(`[storefront-next-runtime] Reserved SEO route prefix "${prefix}" cannot be used for ${resourceType}.`);
}
function claimPrefixOwner(owners, prefix, resourceType) {
	const normalized = normalizeSeoRoutePrefix(prefix);
	const existingOwner = owners.get(normalized);
	if (existingOwner && existingOwner !== resourceType) throw new Error(`[storefront-next-runtime] SEO route prefix "${prefix}" is used by both ${existingOwner} and ${resourceType}.`);
	owners.set(normalized, resourceType);
	return normalized;
}
function addAlias(aliases, owners, prefix, resourceType) {
	const normalized = claimPrefixOwner(owners, prefix, resourceType);
	const existingPrefix = aliases.get(normalized);
	if (!existingPrefix || prefix < existingPrefix) aliases.set(normalized, prefix);
}
/** Validates per-site SEO settings and returns deterministic route aliases. */
function collectSeoRouteAliases(config) {
	const siteEntries = Object.entries(config).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
	if (siteEntries.length === 0) throw new Error("[storefront-next-runtime] SEO route configuration must contain at least one site.");
	const aliases = {
		product: /* @__PURE__ */ new Map(),
		category: /* @__PURE__ */ new Map(),
		content: /* @__PURE__ */ new Map()
	};
	const owners = /* @__PURE__ */ new Map();
	for (const [siteId, siteConfig] of siteEntries) {
		if (!siteId.trim()) throw new Error("[storefront-next-runtime] SEO route configuration contains an empty site ID.");
		if (!siteConfig || typeof siteConfig !== "object") throw new Error(`[storefront-next-runtime] SEO route configuration for site "${siteId}" is invalid.`);
		validatePrefix(siteConfig.product?.prefix, siteId, "product");
		validatePrefix(siteConfig.category?.prefix, siteId, "category");
		if (siteConfig.category.mode !== "id-suffix" && siteConfig.category.mode !== "slug-path") throw new Error(`[storefront-next-runtime] Site "${siteId}" has unsupported category mode "${String(siteConfig.category.mode)}".`);
		addAlias(aliases.product, owners, siteConfig.product.prefix, "product");
		addAlias(aliases.category, owners, siteConfig.category.prefix, "category");
		if (siteConfig.content) {
			validatePrefix(siteConfig.content.prefix, siteId, "content");
			addAlias(aliases.content, owners, siteConfig.content.prefix, "content");
		}
	}
	const sortAliases = (values) => [...values.values()].sort((left, right) => {
		const a = normalizeSeoRoutePrefix(left);
		const b = normalizeSeoRoutePrefix(right);
		return a < b ? -1 : a > b ? 1 : 0;
	});
	return {
		product: sortAliases(aliases.product),
		category: sortAliases(aliases.category),
		content: sortAliases(aliases.content)
	};
}

//#endregion
//#region src/routing/apply-seo-url-config.ts
function findRouteMatches(routes, routeId) {
	const matches = [];
	visitRouteTree(routes, (route) => {
		if (route.id === routeId) matches.push(route);
	});
	return matches;
}
function collectExistingStaticPrefixes(routes, excludedRouteIds) {
	const prefixes = /* @__PURE__ */ new Map();
	visitRouteTree(routes, (route, fullPath) => {
		if (!excludedRouteIds.has(route.id ?? "")) {
			const firstSegment = fullPath.split("/").find(Boolean);
			if (firstSegment && !firstSegment.startsWith(":") && firstSegment !== "*") {
				const seoPrefix = normalizeSeoRoutePrefix(firstSegment.replace(/\?$/, ""));
				if (!prefixes.has(seoPrefix)) prefixes.set(seoPrefix, fullPath);
			}
		}
	});
	return prefixes;
}
function validateNoStaticCollisions(routes, routeIds, aliases) {
	const existingPrefixes = collectExistingStaticPrefixes(routes, new Set(Object.values(routeIds)));
	for (const prefix of [
		...aliases.product,
		...aliases.category,
		...aliases.content
	]) {
		const existingPath = existingPrefixes.get(normalizeSeoRoutePrefix(prefix));
		if (existingPath) throw new Error(`[storefront-next-runtime] SEO route prefix "${prefix}" collides with existing route "${existingPath}".`);
	}
}
function createAliasRoutes(routeId, aliases, wrapperFile) {
	return aliases.map((prefix) => ({
		id: `${routeId}--seo-alias--${normalizeSeoRoutePrefix(prefix)}`,
		file: wrapperFile,
		path: `${prefix}/*`
	}));
}
function removeRoute(routes, routeId) {
	return routes.flatMap((route) => {
		if (route.id === routeId) return [];
		return [{
			...route,
			children: route.children ? removeRoute(route.children, routeId) : route.children
		}];
	});
}
function transformTargetRoutes(routes, routeIds, aliases, wrapperFile) {
	const aliasesByRouteId = new Map([
		[routeIds.product, aliases.product],
		[routeIds.category, aliases.category],
		...routeIds.content ? [[routeIds.content, aliases.content]] : []
	]);
	return routes.flatMap((route) => {
		const routeAliases = route.id ? aliasesByRouteId.get(route.id) : void 0;
		if (route.id && routeAliases) {
			if (route.id === routeIds.content && routeAliases.length === 0) return [];
			return {
				...route,
				path: void 0,
				children: createAliasRoutes(route.id, routeAliases, wrapperFile)
			};
		}
		return [{
			...route,
			children: route.children ? transformTargetRoutes(route.children, routeIds, aliases, wrapperFile) : route.children
		}];
	});
}
/**
* Compiles per-site SEO prefixes into static React Router route aliases.
*
* The canonical product and category route modules become pathless parents so
* their IDs remain stable for `useRouteLoaderData()` and extension consumers.
* Pass-through alias children own the configured static-prefix splats.
*/
function applySeoUrlConfig({ routes, config, routeIds, wrapperFile }) {
	if (!config) {
		if (!routeIds.content) return routes;
		if (findRouteMatches(routes, routeIds.content).length === 0) return routes;
		return removeRoute(routes, routeIds.content);
	}
	const aliases = collectSeoRouteAliases(config);
	const requiredRouteIds = [
		routeIds.product,
		routeIds.category,
		...aliases.content.length ? [routeIds.content] : []
	];
	for (const routeId of requiredRouteIds) {
		if (!routeId) continue;
		const matches = findRouteMatches(routes, routeId);
		if (matches.length === 0) throw new Error(`[storefront-next-runtime] SEO target route ID "${routeId}" was not found.`);
		if (matches.length > 1) throw new Error(`[storefront-next-runtime] SEO target route ID "${routeId}" was found more than once.`);
		if (matches[0].children?.length) throw new Error(`[storefront-next-runtime] SEO target route ID "${routeId}" must be a leaf route.`);
	}
	validateNoStaticCollisions(routes, routeIds, aliases);
	return transformTargetRoutes(routes, routeIds, aliases, wrapperFile);
}

//#endregion
//#region src/routing/merge-routes.ts
/**
* Find the nearest route by its ID in the route tree
* @param routes - The route subtree to search
* @param layoutId - The route ID to find (e.g., "routes/_app" or "routes/_app.account")
* @param rootPath - The full route path from the root to the current route (default: '')
* @returns An object with routes array, routeIndex, and path, or null if not found. Returns exact match if found, otherwise returns route where route.id is a prefix of layoutId
*/
function findNearestRoute(routes, layoutId, rootPath = "") {
	for (let i = 0; i < routes.length; i++) {
		const route = routes[i];
		const path$1 = route.path ? `${rootPath}/${route.path}` : rootPath;
		if (route.id === layoutId) return {
			routes,
			routeIndex: i,
			path: path$1
		};
		if (route.children) {
			const found = findNearestRoute(route.children, layoutId, path$1);
			if (found) return found;
		}
		if (route.id && (layoutId.startsWith(`${route.id}.`) || layoutId.startsWith(`${route.id}/`))) return {
			routes,
			routeIndex: i,
			path: path$1
		};
	}
	return null;
}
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
function mergeRoutes(routes, extensionRoutes$1, extensionIdPrefix) {
	for (const route of extensionRoutes$1) {
		if (!route.id) {
			routes.unshift(route);
			continue;
		}
		const routeId = route.id.replace(extensionIdPrefix, "");
		const nearestRouteResult = findNearestRoute(routes, routeId);
		if (nearestRouteResult) {
			const nearestRoute = nearestRouteResult.routes[nearestRouteResult.routeIndex];
			if (nearestRoute.id === routeId) {
				nearestRouteResult.routes[nearestRouteResult.routeIndex].file = route.file;
				if (route.children && route.children.length > 0) {
					if (!nearestRoute.children) nearestRoute.children = [];
					mergeRoutes(nearestRoute.children, route.children, extensionIdPrefix);
				}
			} else {
				let path$1 = route.path?.slice(nearestRouteResult.path.length);
				if (path$1?.startsWith("/")) path$1 = path$1.slice(1);
				path$1 = path$1 ? path$1 : void 0;
				if (!nearestRoute.children) nearestRoute.children = [];
				nearestRoute.children.unshift({
					...route,
					id: routeId,
					path: path$1
				});
			}
		} else routes.unshift({
			...route,
			id: routeId
		});
	}
}

//#endregion
//#region src/routing/flat-routes.ts
const APP_SRC_DIR = "src";
const EXTENSIONS_DIR = "extensions";
const VERTICALS_DIR = "verticals";
const EXTENSION_ROUTE_CONFIG_FILE = "route-config.ts";
const DEFAULT_IGNORED_ROUTE_FILES = ["**/*.test.{ts,tsx}"];
const APP_WRAPPER_FILE = "app-wrapper.tsx";
/**
* Narrows an imported module value to an `ExtensionRouteConfig`: an object whose `ignoredRouteFiles`, if present, is an
* array of strings.
*/
function isExtensionRouteConfig(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const { ignoredRouteFiles } = value;
	return ignoredRouteFiles === void 0 || Array.isArray(ignoredRouteFiles) && ignoredRouteFiles.every((glob) => typeof glob === "string");
}
/**
* Whether `target` exists. A missing path (`ENOENT`) and a path below a file (`ENOTDIR`, as for `routes` inside
* `extensions/README.md`) do not; any other error (`EACCES`, `ELOOP`, ...) throws, so that a routes directory or
* config that cannot be read is not mistaken for an absent one.
*/
const pathExists = (target) => fs.access(target).then(() => true, (error) => {
	if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
	throw error;
});
/**
* Loads an extension's `route-config.ts`; `{}` when the extension has none. A file that cannot be accessed, fails to
* load, or exports a value that is not an `ExtensionRouteConfig` throws: a config that is silently skipped would leave
* in the route tree the routes it is meant to exclude.
*/
async function loadExtensionRouteConfig(extensionDir) {
	const file = path.join(extensionDir, EXTENSION_ROUTE_CONFIG_FILE);
	if (!await pathExists(file)) return {};
	let exported;
	try {
		const { createJiti } = await import("jiti");
		const mod = await createJiti(import.meta.url, {
			fsCache: false,
			moduleCache: false,
			interopDefault: true
		}).import(file);
		exported = mod.default ?? mod;
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`[storefront-next-runtime] Failed to load ${file}.\n${reason}`, { cause: error });
	}
	if (!isExtensionRouteConfig(exported)) throw new Error(`[storefront-next-runtime] Invalid ${file}.\nIt must export an object whose \`ignoredRouteFiles\`, if present, is an array of strings.`);
	return exported;
}
/** A path with forward slashes, which is what React Router expects of `rootDirectory` and route ids on every OS. */
const toPosix = (value) => value.split(path.sep).join("/");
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
async function mergeExtensionRoutes(extensionsDir, extensions, ignoredRouteFiles, routes) {
	const appDirectory = getAppDirectory();
	for (const ext of extensions) {
		if (!await pathExists(path.join(extensionsDir, ext, "routes"))) continue;
		const extensionDir = path.resolve(extensionsDir, ext);
		const rootDirectory = toPosix(path.relative(appDirectory, path.join(extensionDir, "routes")));
		const { ignoredRouteFiles: extensionIgnored = [] } = await loadExtensionRouteConfig(extensionDir);
		const anchor = (glob) => `${rootDirectory}/${glob}`;
		const ignored = [...ignoredRouteFiles.map((glob) => rootDirectory.startsWith("..") ? anchor(glob) : glob), ...extensionIgnored.map(anchor)];
		try {
			mergeRoutes(routes, await flatRoutes$1({
				ignoredRouteFiles: ignored,
				rootDirectory
			}), `${toPosix(path.relative(appDirectory, extensionDir))}/`);
		} catch (error) {
			throw new Error(`[storefront-next-runtime] Failed to discover the routes of the extension "${ext}" in ${path.join(extensionDir, "routes")}.\n${error.message}`, { cause: error });
		}
	}
}
/** Scans `src/extensions/` for extension route directories and merges their routes into `routes`. */
async function discoverExtensionRoutes(ignoredRouteFiles, routes) {
	const extensionsDir = path.join(".", APP_SRC_DIR, EXTENSIONS_DIR);
	const extensions = await fs.readdir(extensionsDir).then((entries) => entries.sort(), () => []);
	await mergeExtensionRoutes(extensionsDir, filterEnabledExtensionFolders(await readExtensionRegistry(extensionsDir), extensions), ignoredRouteFiles, routes);
}
/**
* The folder that holds the extension folders of the project the app directory belongs to:
* `<app directory>/extensions`, or, when a vertical runs from source (app directory `src/verticals/<name>`), the
* `src/extensions` of the project.
*/
function projectExtensionsDirectory(appDirectory) {
	const sourceDirectory = path.basename(path.dirname(appDirectory)) === VERTICALS_DIR ? path.dirname(path.dirname(appDirectory)) : appDirectory;
	return path.join(sourceDirectory, EXTENSIONS_DIR);
}
/**
* Reads the folders of the enabled extensions registered in `<appDirectory>/extensions/config.json`, sorted. No registry
* file means no extensions. A registry that cannot be read or does not have the expected shape throws, naming the file.
*/
async function readRegisteredExtensionFolders() {
	const extensionsDir = path.join(getAppDirectory(), EXTENSIONS_DIR);
	const registry = await readExtensionRegistry(extensionsDir);
	const entries = Object.entries(registry?.extensions ?? {});
	for (const [key, entry] of entries) if (entry.folder === void 0) throw new Error(`[storefront-next-runtime] Invalid ${path.join(extensionsDir, EXTENSION_REGISTRY_FILE)}.\n\`extensions.${key}.folder\` must be the name of a single folder.`);
	const enabled = entries.filter(([, entry]) => isExtensionEnabled(entry));
	return [...new Set(enabled.map(([, entry]) => entry.folder))].sort();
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
async function extensionRoutes(options) {
	const { ignoredRouteFiles = DEFAULT_IGNORED_ROUTE_FILES } = options ?? {};
	const routes = [];
	await mergeExtensionRoutes(projectExtensionsDirectory(getAppDirectory()), await readRegisteredExtensionFolders(), ignoredRouteFiles, routes);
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
async function discoverVerticalRoutes(ignoredRouteFiles, routes) {
	const vertical = process.env.VERTICAL;
	if (!vertical) return;
	const routesDir = `${VERTICALS_DIR}/${vertical}/routes`;
	const routesDirFull = path.join(".", APP_SRC_DIR, VERTICALS_DIR, vertical, "routes");
	try {
		await fs.access(routesDirFull);
	} catch {
		return;
	}
	mergeRoutes(routes, await flatRoutes$1({
		ignoredRouteFiles,
		rootDirectory: routesDir
	}), `${VERTICALS_DIR}/${vertical}/`);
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
async function applyInheritedRoutes(routes) {
	const vertical = process.env.VERTICAL;
	if (!vertical) return;
	const listPath = path.join(".", APP_SRC_DIR, VERTICALS_DIR, vertical, "inherited-routes.json");
	let inherited;
	try {
		const { routes: names } = JSON.parse(await fs.readFile(listPath, "utf8"));
		inherited = new Set(names.map((name) => `routes/${name}`));
	} catch (error) {
		if (error.code === "ENOENT") return;
		throw new Error(`Invalid ${listPath}: ${error.message}`);
	}
	const ownPrefix = `${VERTICALS_DIR}/${vertical}/`;
	const isKept = (route) => route.file.startsWith(ownPrefix) || !route.file.startsWith("routes/") || inherited.has(route.file);
	const hasKeptDescendant = (route) => (route.children ?? []).some((child) => isKept(child) || hasKeptDescendant(child));
	const prune = (entries) => {
		for (let i = entries.length - 1; i >= 0; i--) {
			const route = entries[i];
			if (isKept(route)) {
				if (route.children) prune(route.children);
				continue;
			}
			if (hasKeptDescendant(route)) throw new Error(`Route "${route.file}" contains ${vertical} routes but is not inherited. Add "${route.file.replace(/^routes\//, "")}" to ${listPath}.`);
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
async function flatRoutes(options) {
	const { ignoredRouteFiles = DEFAULT_IGNORED_ROUTE_FILES, rootDirectory } = options ?? {};
	const routes = await flatRoutes$1({
		ignoredRouteFiles,
		rootDirectory
	});
	await discoverExtensionRoutes(ignoredRouteFiles, routes);
	await discoverVerticalRoutes(ignoredRouteFiles, routes);
	await applyInheritedRoutes(routes);
	const { app } = await loadConfig();
	const urlConfig = app?.url;
	if (urlConfig?.prefix || urlConfig?.seoRoutes) try {
		await fs.access(path.join(".", APP_SRC_DIR, APP_WRAPPER_FILE));
	} catch {
		const configuredRouteFeature = urlConfig.prefix ? `URL prefix "${urlConfig.prefix}" is` : "SEO route aliases are";
		throw new Error(`[storefront-next-runtime] ${configuredRouteFeature} configured but "${APP_SRC_DIR}/${APP_WRAPPER_FILE}" does not exist. Create this file with: export { default } from '@salesforce/storefront-next-runtime/routing/app-wrapper';`);
	}
	const seoRoutes = applySeoUrlConfig({
		routes,
		config: urlConfig?.seoRoutes,
		routeIds: {
			product: path.posix.join(rootDirectory ?? "routes", "_app.p.$"),
			category: path.posix.join(rootDirectory ?? "routes", "_app.c.$"),
			content: path.posix.join(rootDirectory ?? "routes", "_app.cms.$")
		},
		wrapperFile: APP_WRAPPER_FILE
	});
	if (urlConfig?.prefix) return applyUrlConfig({
		routes: seoRoutes,
		urlConfig,
		wrapperFile: APP_WRAPPER_FILE
	});
	return seoRoutes;
}

//#endregion
export { extensionRoutes, flatRoutes, mergeRoutes };
//# sourceMappingURL=routing.js.map