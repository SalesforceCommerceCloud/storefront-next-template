import { createRequire } from "node:module";
import { Runtime } from "@salesforce/storefront-next-runtime/runtime";
import fs from "fs-extra";
import path from "node:path";

//#region src/utils/paths.ts
/**
* Get the configurable base path for the application.
* Reads from MRT_ENV_BASE_PATH environment variable.
*
* The base path is used for CDN routing to the correct MRT environment.
* It is prepended to page routes and /mobify/bundle/ assets.
*
* Validation rules:
* - Must be a single path segment starting with '/'
* - Max 63 characters after the leading slash
* - Only URL-safe characters allowed
* - Returns empty string if not set
*
* @returns The sanitized base path (e.g., '/site-a' or '')
*
* @example
* // No base path configured
* getBasePath() // → ''
*
* // With base path '/storefront'
* getBasePath() // → '/storefront'
*
* // Automatically sanitizes
* // MRT_ENV_BASE_PATH='storefront/' → '/storefront'
*/
function getBasePath() {
	const basePath = process.env.MRT_ENV_BASE_PATH?.trim();
	if (!basePath) return "";
	if (!/^\/[a-zA-Z0-9_.+$~"'@:-]{1,63}$/.test(basePath)) throw new Error(`Invalid base path: "${basePath}". Base path must be a single segment starting with '/' (e.g., '/site-a'), contain only URL-safe characters, and be at most 63 characters after the leading slash.`);
	return basePath;
}

//#endregion
//#region src/runtimes/vercel/init.ts
/** Vercel project config file created by `sfnext vercel init`. */
const VERCEL_CONFIG_FILE = "vercel.json";
/** Rewrite source mapping the MRT-style asset URL onto Vercel's static output. */
const BUNDLE_REWRITE_SOURCE = "/mobify/bundle/:id/client/:path*";
/** Why `vercel.json` is not usable, or `undefined` when `sfnext vercel init` has been run. */
function getVercelInitProblem(projectDirectory) {
	const file = path.resolve(projectDirectory, VERCEL_CONFIG_FILE);
	if (!fs.existsSync(file)) return `${VERCEL_CONFIG_FILE} not found in ${projectDirectory}`;
	let config;
	try {
		config = fs.readJsonSync(file);
	} catch {
		return `${VERCEL_CONFIG_FILE} is not valid JSON`;
	}
	if (config.framework !== "react-router") return `${VERCEL_CONFIG_FILE} does not set "framework": "react-router"`;
	if (!Array.isArray(config.rewrites) || !config.rewrites.some((r) => r?.source === BUNDLE_REWRITE_SOURCE)) return `${VERCEL_CONFIG_FILE} is missing the ${BUNDLE_REWRITE_SOURCE} rewrite`;
}
/**
* Verify that `sfnext vercel init` has been run.
*
* @throws With instructions to run `sfnext vercel init` when `vercel.json` is missing or unusable
*/
function assertVercelInitialized(projectDirectory) {
	const problem = getVercelInitProblem(projectDirectory);
	if (problem) throw new Error(`[storefront-next] Building for Vercel, but the project is not initialized: ${problem}. Run \`sfnext vercel init\` and commit the result.`);
}

//#endregion
//#region src/runtime.ts
const RUNTIME_IDS = Object.values(Runtime);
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
function detectRuntime(env = process.env, runtime) {
	const selections = [];
	const explicitSources = [["`runtime` option", runtime], ["RUNTIME_TARGET", env.RUNTIME_TARGET]];
	for (const [source, raw] of explicitSources) {
		const id = raw?.trim().toLowerCase();
		if (!id) continue;
		if (!RUNTIME_IDS.includes(id)) throw new Error(`Unknown runtime target "${raw}" (from ${source}). Expected one of: ${RUNTIME_IDS.join(", ")}.`);
		selections.push({
			source: `${source} = "${raw}"`,
			runtime: id
		});
	}
	const vercel = env.VERCEL?.trim().toLowerCase();
	if (vercel && vercel !== "0" && vercel !== "false") selections.push({
		source: `VERCEL = "${env.VERCEL}"`,
		runtime: Runtime.VERCEL
	});
	if (new Set(selections.map((selection) => selection.runtime)).size > 1) {
		const described = selections.map((selection) => `${selection.source} (${selection.runtime})`).join(", ");
		throw new Error(`Conflicting runtime targets: ${described}. Set only one of the \`runtime\` option, RUNTIME_TARGET and VERCEL, or make them name the same runtime.`);
	}
	return selections[0]?.runtime ?? Runtime.MRT;
}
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
function getRuntime(projectDirectory = process.cwd(), env = process.env, runtime) {
	const selected = detectRuntime(env, runtime);
	if (selected === Runtime.VERCEL) assertVercelInitialized(projectDirectory);
	return selected;
}

//#endregion
//#region src/runtimes/vercel/vite.ts
/**
* Load `vercelPreset()` from `@vercel/react-router`, an optional peer dependency resolved from the project.
* Loaded synchronously (`require` of an ES module) because React Router presets are built synchronously.
*
* @param projectDirectory - Project root to resolve the package from
* @throws When `@vercel/react-router` is not installed in the project
*/
function loadVercelPreset(projectDirectory = process.cwd()) {
	const projectRequire = createRequire(path.join(projectDirectory, "package.json"));
	let mod;
	try {
		mod = projectRequire("@vercel/react-router/vite");
	} catch (error) {
		throw new Error("[storefront-next] Building for Vercel requires `@vercel/react-router`. Install it in your project: `pnpm add @vercel/react-router`.", { cause: error });
	}
	return mod.vercelPreset();
}

//#endregion
//#region src/configs/react-router.config.ts
/**
* Storefront Next preset for React Router configuration.
* This preset enforces standard configuration for SFCC Storefront Next applications.
* Most pinned values (`serverModuleFormat`, `ssr`, the `v8` future flags, `basename`, and — in
* workspace environments — `allowedActionOrigins`) cannot be overridden: they are validated and an
* error is thrown if modified. `routeDiscovery.mode` is the one exception — it defaults to
* `'initial'` but may be overridden (e.g. to `'lazy'`); overriding it emits a warning rather than
* throwing, so customers can opt into other modes at their own risk.
*
* Environment variables:
* - `SFW_FALCON_INSTANCE` — (Optional) The Falcon instance identifier (e.g., `aws-dev2-uswest2`).
*   When set together with `SFW_FUNCTIONAL_DOMAIN`, adds workspace proxy domains to
*   `allowedActionOrigins` for CSRF protection on form actions.
* - `SFW_FUNCTIONAL_DOMAIN` — (Optional) The functional domain name (e.g., `cvw-dataplane-test`).
*   Required alongside `SFW_FALCON_INSTANCE` to construct workspace origin patterns.
* - `RUNTIME_TARGET` / `VERCEL` — (Optional) Select the Vercel runtime (see `getRuntime`). The preset then also
*   applies `vercelPreset()` from `@vercel/react-router`, and throws unless `sfnext vercel init` has been run.
*   Example: `VERCEL=1`
*/
function storefrontNextPreset() {
	const sfwFalconInstance = process.env.SFW_FALCON_INSTANCE;
	const sfwFunctionalDomain = process.env.SFW_FUNCTIONAL_DOMAIN;
	if (sfwFalconInstance && !sfwFunctionalDomain) console.warn("[storefront-next] SFW_FALCON_INSTANCE is set but SFW_FUNCTIONAL_DOMAIN is not. allowedActionOrigins will not include workspace domains. Set both env vars to enable CSRF protection for workspace proxy origins.");
	if (sfwFunctionalDomain && !sfwFalconInstance) console.warn("[storefront-next] SFW_FUNCTIONAL_DOMAIN is set but SFW_FALCON_INSTANCE is not. allowedActionOrigins will not include workspace domains. Set both env vars to enable CSRF protection for workspace proxy origins.");
	const basePath = getBasePath();
	const vercelPreset = getRuntime() === Runtime.VERCEL ? loadVercelPreset() : void 0;
	const presetConfig = {
		appDirectory: "./src",
		buildDirectory: "build",
		routeDiscovery: { mode: "initial" },
		serverModuleFormat: "cjs",
		ssr: true,
		future: {
			v8_middleware: true,
			v8_viteEnvironmentApi: true,
			unstable_optimizeDeps: true
		},
		basename: basePath || "/",
		...sfwFalconInstance && sfwFunctionalDomain && { allowedActionOrigins: [`*.dataplane.${sfwFunctionalDomain}.${sfwFalconInstance}.aws.sfdc.cl`, `*.platform.a.${sfwFunctionalDomain}.${sfwFalconInstance}.aws.sfdc.cl`] }
	};
	return {
		name: "storefront-next-preset",
		reactRouterConfig: (args) => {
			const vercelConfig = vercelPreset?.reactRouterConfig?.(args);
			return vercelConfig instanceof Promise ? vercelConfig.then((config) => ({
				...presetConfig,
				...config
			})) : {
				...presetConfig,
				...vercelConfig
			};
		},
		reactRouterConfigResolved: ({ reactRouterConfig }) => {
			const errors = [];
			if (reactRouterConfig.routeDiscovery?.mode !== presetConfig.routeDiscovery.mode) console.warn(`[storefront-next] routeDiscovery.mode is "${reactRouterConfig.routeDiscovery?.mode}", but Storefront Next pins it to "${presetConfig.routeDiscovery.mode}". Overriding it is unsupported and may cause unexpected behavior — test thoroughly before deploying.`);
			if (reactRouterConfig.serverModuleFormat !== presetConfig.serverModuleFormat) errors.push(`serverModuleFormat: expected "${presetConfig.serverModuleFormat}", got "${reactRouterConfig.serverModuleFormat}"`);
			if (reactRouterConfig.ssr !== presetConfig.ssr) errors.push(`ssr: expected ${presetConfig.ssr}, got ${reactRouterConfig.ssr}`);
			if (reactRouterConfig.future?.v8_middleware !== presetConfig.future.v8_middleware) errors.push(`future.v8_middleware: expected ${presetConfig.future.v8_middleware}, got ${reactRouterConfig.future?.v8_middleware}`);
			if (reactRouterConfig.future?.v8_viteEnvironmentApi !== presetConfig.future.v8_viteEnvironmentApi) errors.push(`future.v8_viteEnvironmentApi: expected ${presetConfig.future.v8_viteEnvironmentApi}, got ${reactRouterConfig.future?.v8_viteEnvironmentApi}`);
			if (reactRouterConfig.basename !== presetConfig.basename) errors.push(`basename: expected ${presetConfig.basename}, got ${reactRouterConfig.basename}`);
			if (presetConfig.allowedActionOrigins && JSON.stringify(reactRouterConfig.allowedActionOrigins) !== JSON.stringify(presetConfig.allowedActionOrigins)) errors.push(`allowedActionOrigins: expected ${JSON.stringify(presetConfig.allowedActionOrigins)}, got ${JSON.stringify(reactRouterConfig.allowedActionOrigins)}`);
			if (errors.length > 0) throw new Error(`Storefront Next preset configuration was overridden. The following values must not be modified:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
		}
	};
}

//#endregion
export { storefrontNextPreset };
//# sourceMappingURL=react-router.config.js.map