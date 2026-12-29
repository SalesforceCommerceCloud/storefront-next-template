import { t as logger } from "./chunks/logger.js";
import { n as loadGraphqlOperationsPlugin } from "./chunks/graphqlOperationsLoader.js";
import { createRequire, findPackageJSON } from "node:module";
import path, { dirname, isAbsolute, join, relative, resolve } from "node:path";
import fs from "fs-extra";
import { createRequire as createRequire$1 } from "module";
import path$1, { basename as basename$1, dirname as dirname$1, join as join$1, relative as relative$1, resolve as resolve$1 } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import fs$1, { existsSync, readFileSync, realpathSync } from "node:fs";
import { EXTENSION_MARKER, getEnabledExtensionKeys, getExtensionRegistryFiles, importWithExtensionStates, isExtensionEnabled, isExtensionFolderEnabled, readExtensionRegistry, readExtensionRegistrySync, resolveExtensionStates, trimSource } from "@salesforce/storefront-next-runtime/extensions";
import { resolveIntegrationIds } from "@salesforce/storefront-next-runtime/config/integrations";
import { parse } from "@babel/parser";
import { isArrayPattern, isClassDeclaration, isExportSpecifier, isFunctionDeclaration, isIdentifier, isJSXAttribute, isJSXElement, isJSXFragment, isJSXIdentifier, isMemberExpression, isObjectPattern, isObjectProperty, isRestElement, isVariableDeclaration, jsxClosingElement, jsxClosingFragment, jsxElement, jsxFragment, jsxIdentifier, jsxOpeningElement, jsxOpeningFragment, jsxText } from "@babel/types";
import { generate } from "@babel/generator";
import traverseModule from "@babel/traverse";
import { mkdir, readFile, readdir, writeFile } from "fs/promises";
import { existsSync as existsSync$1, mkdirSync as mkdirSync$1, readFileSync as readFileSync$1, unlinkSync, writeFileSync as writeFileSync$1 } from "fs";
import { glob } from "glob";
import { Node, Project, ts } from "ts-morph";
import { spawnSync } from "child_process";
import { Runtime } from "@salesforce/storefront-next-runtime/runtime";
import { mergeConfig, normalizePath } from "vite";
import { deadCodeElimination, findReferencedIdentifiers } from "babel-dead-code-elimination";
import { fileURLToPath as fileURLToPath$1, pathToFileURL as pathToFileURL$1 } from "node:url";
import { readFile as readFile$1 } from "node:fs/promises";
import process$1 from "node:process";
import httpProxy from "http-proxy";
import { brotliDecompressSync, gunzipSync, inflateSync } from "zlib";
import { extractPrefixParamValues, stripPathPrefix } from "@salesforce/storefront-next-runtime/site-context";

//#region src/plugins/fixReactRouterManifestUrls.ts
function patchAssetsPaths(dir) {
	const entries = fs.readdirSync(dir, { withFileTypes: true });
	for (const entry of entries) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) patchAssetsPaths(fullPath);
		else if (entry.isFile() && entry.name.endsWith(".js")) {
			const content = fs.readFileSync(fullPath, "utf-8");
			if (content.includes("\"/assets/") || content.includes("'/assets/")) {
				fs.writeFileSync(fullPath, content.replace(/["']\/assets\//g, "(window._BUNDLE_PATH || \"/\") + \"assets/"));
				logger.debug(`patched /assets/ references in ${fullPath}`);
			}
		}
	}
}
/**
* Plugin to transform React Router client manifest URLs to use dynamic bundle paths
*/
function fixReactRouterManifestUrlsPlugin() {
	let resolvedConfig;
	return {
		name: "storefront-next:fix-react-router-manifest-urls",
		enforce: "post",
		configResolved(config) {
			resolvedConfig = config;
		},
		closeBundle() {
			const clientBuildDir = resolvedConfig.environments.client.build.outDir;
			if (fs.existsSync(clientBuildDir)) patchAssetsPaths(clientBuildDir);
		}
	};
}

//#endregion
//#region src/utils/paths.ts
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
* Normalize a file path to use forward slashes.
* On Windows, Node APIs return backslash-separated paths, but ESM import
* specifiers and Vite module IDs require forward slashes.
*/
function toPosixPath(filePath) {
	return filePath.replace(/\\/g, "/");
}

//#endregion
//#region src/plugins/readableChunkFileNames.ts
/**
* Generates human-readable chunk file names for better debugging in production builds.
*
* Transforms Rollup's default hash-based chunk names into structured paths that reflect
* the original source location, making it easier to identify and debug specific chunks.
*
* @param chunkInfo - Rollup's pre-rendered chunk information containing module IDs and metadata
* @returns A formatted string pattern for the chunk filename with one of these formats:
*   - `assets/(folder1)-(folder2)-filename.[hash].js` for source files in /src/
*   - `assets/(package)-(pkg-name)-(subfolder)-filename.[hash].js` for node_modules
*   - `assets/(chunk)-[name].[hash].js` as fallback for chunks without identifiable paths
*
* @example
* // Source file: /src/components/ui/Button.tsx
* // Output: assets/(components)-(ui)-Button.[hash].js
*
* @example
* // Node module: /node_modules/@radix-ui/react-dialog/dist/index.js
* // Output: assets/(package)-(@radix-ui)-(react-dialog)-(dist)-index.[hash].js
*/
const readableChunkFileNames = (chunkInfo) => {
	const moduleIds = chunkInfo.moduleIds;
	const defaultName = "assets/(chunk)-[name].[hash].js";
	if (!moduleIds || moduleIds.length === 0) return defaultName;
	const lastModuleId = moduleIds[moduleIds.length - 1];
	const getFileName = (pathname) => {
		const posixPath = toPosixPath(pathname);
		return path$1.posix.parse(posixPath).base.split("?")[0].replace(/\.(tsx?|jsx?|mjs|js)$/, "");
	};
	const cleanPath = (pathname) => {
		return pathname?.split("?")[0];
	};
	const normalizedModuleId = toPosixPath(lastModuleId);
	if (normalizedModuleId.includes("/src/")) {
		const match = toPosixPath(cleanPath(lastModuleId)).match(/\/src\/(.+)$/);
		if (match) {
			const parts = match[1].split("/");
			const fileName = getFileName(parts[parts.length - 1]);
			return `assets/${parts.slice(0, -1).map((f) => `(${f})`).join("-")}-${fileName}.[hash].js`;
		}
	}
	if (normalizedModuleId.includes("/node_modules/")) {
		const parts = toPosixPath(cleanPath(lastModuleId)).split("/node_modules/");
		const pathParts = parts[parts.length - 1].split("/");
		let packageName;
		let remainingPath;
		if (pathParts[0].startsWith("@")) {
			packageName = `${pathParts[0]}-${pathParts[1]}`;
			remainingPath = pathParts.slice(2);
		} else {
			packageName = pathParts[0];
			remainingPath = pathParts.slice(1);
		}
		const fileName = getFileName(remainingPath[remainingPath.length - 1]);
		const folders = remainingPath.slice(0, -1);
		return `assets/${[
			"package",
			packageName,
			...folders
		].map((s) => `(${s})`).join("-")}-${fileName}.[hash].js`;
	}
	return defaultName;
};
/**
* Vite plugin that configures Rollup to use human-readable chunk file names in production builds.
*
* Applies the `readableChunkFileNames` naming strategy to both code-split chunks and entry files,
* making it easier to identify the source of specific chunks when debugging production builds.
*
* @returns A Vite plugin that configures chunk naming for the client build environment
*
* @example
* // In vite.config.ts
* export default defineConfig({
*   plugins: [readableChunkFileNamesPlugin()]
* })
*/
const readableChunkFileNamesPlugin = () => {
	return {
		name: "storefront-next:readable-chunk-file-names",
		apply: "build",
		config() {
			return { environments: { client: { build: { rollupOptions: { output: {
				chunkFileNames: readableChunkFileNames,
				entryFileNames: readableChunkFileNames
			} } } } } };
		}
	};
};

//#endregion
//#region src/mrt/utils.ts
const MRT_BUNDLE_TYPE_SSR = "ssr";
const MRT_STREAMING_ENTRY_FILE = "streamingHandler";
/**
* Gets the MRT entry file for the given mode
* @param mode - The mode to get the MRT entry file for
* @returns The MRT entry file for the given mode
*/
const getMrtEntryFile = (mode) => {
	return process.env.MRT_BUNDLE_TYPE !== MRT_BUNDLE_TYPE_SSR && mode === "production" ? MRT_STREAMING_ENTRY_FILE : MRT_BUNDLE_TYPE_SSR;
};

//#endregion
//#region src/config.ts
const SFNEXT_BASE_CARTRIDGE_NAME = "app_storefrontnext_base";
/** Metadata directory relative to `cartridges/`, for the given cartridge name. */
function cartridgeExperienceDir(cartridgeName = SFNEXT_BASE_CARTRIDGE_NAME) {
	return `${cartridgeName}/cartridge/experience`;
}
const SFNEXT_BASE_CARTRIDGE_OUTPUT_DIR = cartridgeExperienceDir();
/**
* Merge override patterns with defaults while preserving required defaults.
*
* Overrides are prepended so they can add additional globs or exclusions, while
* defaults remain in the list to prevent breaking essential artifacts.
*
* @example
* const defaults = ['server/**', 'loader.js'];
* const overrides = ['custom/**', '!static/**'];
* mergePatterns(defaults, overrides);
* // => ['custom/**', '!static/**', 'server/**', 'loader.js']
*/
const mergePatterns = (defaults, overrides) => {
	if (!overrides?.length) return defaults;
	return Array.from(new Set([...overrides, ...defaults]));
};
/**
* Load runtime config from config.server.ts for MRT bundle settings.
*
* Keep in sync with @salesforce/storefront-next-runtime/src/config/load-config.ts.
* @env SFNEXT_CONFIG_ENTRY Optional application-selected config entry, relative to the project root, e.g. `config.custom.server.ts`.
*/
async function loadRuntimeConfig(projectDirectory) {
	if (!projectDirectory) return;
	const configPath = resolve(projectDirectory, process.env.SFNEXT_CONFIG_ENTRY ?? "config.server.ts");
	if (!existsSync(configPath)) {
		if (process.env.SFNEXT_CONFIG_ENTRY) throw new Error(`[storefront-next-dev] Selected configuration entry was not found at ${configPath}.`);
		return;
	}
	try {
		const { createJiti } = await import("jiti");
		const mod = await importWithExtensionStates(createJiti(import.meta.url, {
			fsCache: false,
			interopDefault: true
		}), configPath, projectDirectory);
		return (mod.default ?? mod).runtime;
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`[storefront-next-dev] Found config.server.ts at ${configPath} but failed to import it.\n${reason}`, { cause: error });
	}
}
/**
* Build the MRT SSR configuration from the `runtime` section of `config.server.ts`.
*
* Patterns from `runtime` are merged with the defaults rather than replacing them. Pure and
* synchronous so build tooling that already has the runtime config loaded can reuse the defaults.
*
* @param runtime - The `runtime` section of `config.server.ts`, if any
* @param mode - Build mode; `production` selects the streaming entry point unless `MRT_BUNDLE_TYPE=ssr`
*/
const buildMrtSsrConfig = (runtime, mode = "production") => {
	const ssrEntryPoint = getMrtEntryFile(mode);
	const defaultSsrOnly = [
		"server/**/*",
		"package.json",
		"loader.js",
		`${ssrEntryPoint}.{js,mjs,cjs}`,
		`${ssrEntryPoint}.{js,mjs,cjs}.map`,
		"!static/**/*",
		"sfnext-server-*.mjs",
		"sfnext-server-*.mjs.map"
	];
	const defaultSsrShared = [
		"client/**/*",
		"static/**/*",
		"**/*.css",
		"**/*.png",
		"**/*.jpg",
		"**/*.jpeg",
		"**/*.gif",
		"**/*.svg",
		"**/*.ico",
		"**/*.woff",
		"**/*.woff2",
		"**/*.ttf",
		"**/*.eot"
	];
	const defaultSsrParameters = { ssrFunctionNodeVersion: "24.x" };
	const ssrOnly = mergePatterns(defaultSsrOnly, runtime?.ssrOnly);
	const ssrShared = mergePatterns(defaultSsrShared, runtime?.ssrShared);
	const ssrParameters = {
		...defaultSsrParameters,
		...runtime?.ssrParameters ?? {}
	};
	if (!ssrParameters.envBasePath) delete ssrParameters.envBasePath;
	return {
		ssrOnly,
		ssrShared,
		ssrParameters
	};
};

//#endregion
//#region src/integrations/scapi.ts
/** The commerce API settings from `config.server.ts` when loaded, otherwise from the environment. */
function commerceApi({ env, app }) {
	if (app !== void 0) return app?.commerce?.api;
	return {
		shortCode: env.PUBLIC__app__commerce__api__shortCode,
		organizationId: env.PUBLIC__app__commerce__api__organizationId,
		clientId: env.PUBLIC__app__commerce__api__clientId
	};
}
/**
* Salesforce Commerce API (SCAPI). The default integration for projects that don't declare `runtime.integrations`.
*
* @env PUBLIC__app__commerce__api__shortCode Required unless `SCAPI_PROXY_HOST` is set, e.g. `kv7kzm78`.
* @env PUBLIC__app__commerce__api__organizationId Required, e.g. `f_ecom_example`.
* @env PUBLIC__app__commerce__api__clientId Required, e.g. `shopper-client`.
* @env SCAPI_PROXY_HOST Optional. Base URL of a SCAPI proxy, e.g. `http://scw:25010`. Turns on workspace dev mode:
*   DIS off, image paths proxied, every source file scanned at startup.
* @env JWEB_TARGET Optional. Proxy target for `/dw/image` and `/on/demandware.static`; defaults to `SCAPI_PROXY_HOST`,
*   e.g. `http://jweb:8080`.
* @env PUBLIC__app__images__enableDis Set to `'false'` in workspace mode unless already set.
*/
const scapiIntegration = {
	id: "scapi",
	validate(context) {
		const proxyHost = context.env.SCAPI_PROXY_HOST;
		const api = commerceApi(context);
		if (context.app !== void 0) {
			if (!api) throw new Error("Invalid config.server.ts: missing app.commerce.api configuration.\nPlease ensure your config.server.ts has the commerce API configuration.");
			if (!api.shortCode && !proxyHost) throw new Error("Missing shortCode in config.server.ts commerce.api configuration");
			if (!api.organizationId) throw new Error("Missing organizationId in config.server.ts commerce.api configuration");
			if (!api.clientId) throw new Error("Missing clientId in config.server.ts commerce.api configuration");
			return;
		}
		const missing = (name) => /* @__PURE__ */ new Error(`Missing ${name} environment variable.\nPlease set it in your .env file or environment.`);
		if (!api?.shortCode && !proxyHost) throw missing("PUBLIC__app__commerce__api__shortCode");
		if (!api?.organizationId) throw missing("PUBLIC__app__commerce__api__organizationId");
		if (!api?.clientId) throw missing("PUBLIC__app__commerce__api__clientId");
	},
	serverInfo(context) {
		const api = commerceApi(context);
		if (!api?.shortCode) return [];
		return [
			["Short Code", api.shortCode],
			...api.organizationId ? [["Organization ID", api.organizationId]] : [],
			...api.clientId ? [["Client ID", api.clientId]] : []
		];
	},
	configureViteWhen: ["SCAPI_PROXY_HOST"],
	configureVite(_config, { mode }) {
		const scapiProxyHost = process.env.SCAPI_PROXY_HOST;
		if (!scapiProxyHost) return;
		process.env.PUBLIC__app__images__enableDis ??= "false";
		if (mode !== "development") return;
		const jwebTarget = process.env.JWEB_TARGET;
		return {
			server: {
				allowedHosts: true,
				proxy: Object.fromEntries(["/dw/image", "/on/demandware.static"].map((path$2) => [path$2, {
					target: jwebTarget || scapiProxyHost,
					changeOrigin: true,
					secure: false
				}]))
			},
			optimizeDeps: { entries: [
				"./src/**/*.{ts,tsx}",
				"!./src/**/*.{test,spec}.{ts,tsx}",
				"!./src/**/*.stories.{ts,tsx}",
				"!./src/**/*-snapshot.tsx",
				"!./src/**/*.d.ts"
			] }
		};
	}
};

//#endregion
//#region src/integrations/index.ts
/** Integrations the SDK host knows. Adding a backend means adding a module and a line here. */
const BUILT_IN = { [scapiIntegration.id]: scapiIntegration };
/**
* The integrations selected by `runtime.integrations` (omitted → the default list).
* @throws If the list is malformed or names an integration the SDK doesn't know.
*/
function resolveIntegrations(value) {
	return resolveIntegrationIds(value).map((id) => {
		const integration = BUILT_IN[id];
		if (!integration) throw new Error(`Unknown integration "${id}" in runtime.integrations. Known integrations: ${Object.keys(BUILT_IN).join(", ")}.`);
		return integration;
	});
}
/** Whether any known integration could contribute Vite config in this environment. */
function integrationsMayConfigureVite(env) {
	return Object.values(BUILT_IN).some((integration) => integration.configureVite !== void 0 && (integration.configureViteWhen === void 0 || integration.configureViteWhen.some((name) => env[name])));
}

//#endregion
//#region src/plugins/managedRuntimeBundle.ts
const __dirname$1 = path$1.dirname(fileURLToPath(import.meta.url));
/**
* This is a Vite plugin specifically for building the Managed Runtime production bundle.
* This plugin relies on the @react-router/dev/vite plugin to work.
* This plugin creates the Managed Runtime production bundle from the build output of the @react-router/dev/vite plugin.
*
* @returns {Plugin} A Vite plugin for building the Managed Runtime production react-router bundle
*/
const managedRuntimeBundlePlugin = () => {
	let resolvedConfig;
	let buildDirectory;
	/**
	* Creates the Managed Runtime production bundle assets
	* - ssr.mjs or streamingHandler.mjs
	* - loader.js
	* - package.json
	*
	* @returns {Promise<void>}
	*/
	const createManagedRuntimeBundleAssets = async () => {
		const loaderPath = path$1.resolve(buildDirectory, "loader.js");
		const mrtEntryFile = `${getMrtEntryFile(resolvedConfig?.mode)}.mjs`;
		const mrtEntryPath = path$1.resolve(buildDirectory, mrtEntryFile);
		const integrations = resolveIntegrations((await loadRuntimeConfig(resolvedConfig.root))?.integrations).map((integration) => integration.id);
		const mrtDir = path$1.resolve(__dirname$1, "./mrt");
		await fs.ensureDir(buildDirectory);
		for (const file of await fs.readdir(buildDirectory)) if (/^(?:ssr|streamingHandler|sfnext-server-.+)\.mjs(?:\.map)?$/.test(file)) await fs.remove(path$1.resolve(buildDirectory, file));
		await fs.outputFile(loaderPath, "// This file is intentionally empty");
		const prebuiltMrtEntryPath = path$1.resolve(mrtDir, mrtEntryFile);
		await fs.copy(prebuiltMrtEntryPath, mrtEntryPath);
		const prebuiltMrtEntryMapPath = `${prebuiltMrtEntryPath}.map`;
		if (await fs.pathExists(prebuiltMrtEntryMapPath)) await fs.copy(prebuiltMrtEntryMapPath, `${mrtEntryPath}.map`);
		if (await fs.pathExists(mrtDir)) {
			const files = await fs.readdir(mrtDir);
			for (const file of files) if (file.startsWith("sfnext-server-") && file.endsWith(".mjs")) {
				await fs.copy(path$1.join(mrtDir, file), path$1.resolve(buildDirectory, file));
				const mapFile = `${file}.map`;
				if (files.includes(mapFile)) await fs.copy(path$1.join(mrtDir, mapFile), path$1.resolve(buildDirectory, mapFile));
			}
		}
		const packageJsonPath = findPackageJSON(pathToFileURL(`${resolvedConfig.root}/`));
		if (!packageJsonPath) throw new Error(`Cannot find package.json for build root "${resolvedConfig.root}". Add a package.json to the owning project before building.`);
		const buildPackageJsonPath = path$1.resolve(buildDirectory, "package.json");
		const packageJson = await fs.readJson(packageJsonPath);
		delete packageJson.type;
		await fs.writeJson(buildPackageJsonPath, packageJson, { spaces: 2 });
		await fs.writeJson(path$1.resolve(buildDirectory, "server/platform-config.json"), { integrations }, { spaces: 2 });
	};
	return {
		name: "storefront-next:managed-runtime-bundle",
		apply: "build",
		config({ mode }) {
			return {
				build: { rollupOptions: { onLog(level, log, defaultHandler) {
					if (log.code === "SOURCEMAP_ERROR" && log.message.includes("resolve original location")) return;
					defaultHandler(level, log);
				} } },
				environments: { ssr: {
					resolve: { noExternal: true },
					build: { rollupOptions: { output: { interop: "auto" } } }
				} },
				experimental: { renderBuiltUrl(filename, { type, hostType }) {
					if (mode !== "preview" && (type === "asset" || type === "public")) {
						if (hostType === "css") return { relative: true };
						return { runtime: `(typeof window !== 'undefined' ? window._BUNDLE_PATH : ((process.env.MRT_ENV_BASE_PATH??'')+'/mobify/bundle/'+(process.env.BUNDLE_ID??'local')+'/client/')) + ${JSON.stringify(filename)}` };
					}
				} }
			};
		},
		configResolved(config) {
			resolvedConfig = config;
			buildDirectory = config.__reactRouterPluginContext.reactRouterConfig.buildDirectory;
		},
		buildApp: {
			order: "post",
			handler: async () => {
				await createManagedRuntimeBundleAssets();
			}
		}
	};
};

//#endregion
//#region src/plugins/patchReactRouter.ts
const VIRTUAL_MODULE_ID = "\0patched-react-router";
const MODULE_TO_PATCH = "react-router";
/**
* This plugin intercepts imports of 'react-router' and provides patched versions
* of specific components (like Scripts) with custom logic.
*
* @returns {Plugin} A Vite plugin for patching react-router components
*/
const patchReactRouterPlugin = () => {
	let isTestMode$1 = false;
	let isDevMode = false;
	return {
		name: "storefront-next:patch-react-router",
		enforce: "pre",
		config(_config, { mode }) {
			isTestMode$1 = mode === "test";
			isDevMode = mode === "development";
		},
		configEnvironment(name) {
			if (isTestMode$1) return;
			if (isDevMode) return;
			if (name === "ssr") return { resolve: { noExternal: ["react-router"] } };
		},
		resolveId(id, importer) {
			if (isTestMode$1 || isDevMode) return null;
			if (id === MODULE_TO_PATCH) {
				if (importer === VIRTUAL_MODULE_ID || importer?.includes("storefront-next-dev")) return null;
				return VIRTUAL_MODULE_ID;
			}
			return null;
		},
		load(id) {
			if (isTestMode$1 || isDevMode) return null;
			if (id === VIRTUAL_MODULE_ID) return `
                    export * from 'react-router';
                    export { Scripts } from '@salesforce/storefront-next-dev/react-router/Scripts';
                `;
			return null;
		}
	};
};

//#endregion
//#region src/extensibility/target-utils.ts
const traverse$1 = traverseModule.default || traverseModule;
const TARGET_COMPONENT_TAG = "UITarget";
const TARGET_PROVIDERS_TAG = "UITargetProviders";
const TARGET_ID_ATTRIBUTE = "targetId";
const TARGET_COMPONENT_JSX_RE = /* @__PURE__ */ new RegExp(`<${TARGET_COMPONENT_TAG}[\\s/>]`);
/**
* Find and replace the TargetProviders tags with the corresponding context providers
* @param element - the AST element to replace
* @param contextProviders - the context providers to replace
*/
function findAndReplaceProviders(element, contextProviders) {
	if (isJSXIdentifier(element.node.openingElement.name, { name: TARGET_PROVIDERS_TAG })) if (contextProviders.length > 0) {
		let nested = element.node.children;
		for (let i = contextProviders.length - 1; i >= 0; i--) {
			const componentName = contextProviders[i].componentName;
			nested = [jsxElement(jsxOpeningElement(jsxIdentifier(componentName), [], false), jsxClosingElement(jsxIdentifier(componentName)), nested, false)];
		}
		element.replaceWithMultiple(nested);
	} else element.replaceWith(jsxFragment(jsxOpeningFragment(), jsxClosingFragment(), element.node.children));
}
/**
* Find and replace the target component with the replacement code
* @param componentName - the name of the component to replace
* @param element - the AST element as the replacement candidate
* @param targetRegistry - the target registry
* @returns the targetId that was replaced, or null if no replacement was found
*/
function findAndReplaceComponent(componentName, element, targetRegistry) {
	let targetIdReplaced = null;
	if (isJSXIdentifier(element.node.openingElement.name, { name: componentName })) {
		let replaced = false;
		if (Array.isArray(element.node.openingElement.attributes)) {
			const attr = element.node.openingElement.attributes.find((a) => isJSXAttribute(a) && isJSXIdentifier(a.name, { name: TARGET_ID_ATTRIBUTE }));
			const targetId = attr && isJSXAttribute(attr) && attr.value && "value" in attr.value ? attr.value.value : void 0;
			if (targetId == null) throw new Error(`UITarget must contain a targetId attribute`);
			if (targetRegistry[targetId] && targetRegistry[targetId].length > 0) {
				if (element.node.children.length > 0) {
					let nestedChildren = element.node.children;
					for (let i = targetRegistry[targetId].length - 1; i >= 0; i--) {
						const targetComponent = targetRegistry[targetId][i];
						nestedChildren = [jsxElement(jsxOpeningElement(jsxIdentifier(targetComponent.componentName), [], false), jsxClosingElement(jsxIdentifier(targetComponent.componentName)), nestedChildren, false)];
					}
					element.replaceWith(nestedChildren[0]);
				} else {
					const components = targetRegistry[targetId].map((targetComponent) => {
						return jsxElement(jsxOpeningElement(jsxIdentifier(targetComponent.componentName), [], true), null, [], true);
					});
					if (components.length > 1) element.replaceWith(jsxFragment(jsxOpeningFragment(), jsxClosingFragment(), components));
					else element.replaceWith(components[0]);
				}
				targetIdReplaced = targetId;
				replaced = true;
			}
		}
		if (!replaced) if (element.node.children && element.node.children.length > 0) element.replaceWith(jsxFragment(jsxOpeningFragment(), jsxClosingFragment(), element.node.children));
		else element.replaceWith(jsxFragment(jsxOpeningFragment(), jsxClosingFragment(), []));
	}
	return targetIdReplaced;
}
/**
* Run a replacement pass on the AST
* @param ast - the AST to traverse
* @param tagName - the name of the tag to replace
* @param targetRegistry - the target registry
* @param contextProviders - the context providers to replace
* @returns a set of targetIds that were replaced
*/
function runReplacementPass(ast, tagName, targetRegistry = null, contextProviders = null) {
	const targetIdsReplaced = /* @__PURE__ */ new Set();
	const applyReplacement = (pathToReplace) => {
		if (targetRegistry) {
			const replacedId = findAndReplaceComponent(tagName, pathToReplace, targetRegistry);
			if (replacedId) targetIdsReplaced.add(replacedId);
		} else if (contextProviders) findAndReplaceProviders(pathToReplace, contextProviders);
	};
	traverse$1(ast, {
		VariableDeclaration(nodePath) {
			const declarationPaths = nodePath.get("declarations");
			const declarationsArray = Array.isArray(declarationPaths) ? declarationPaths : [declarationPaths];
			for (const declarationPath of declarationsArray) {
				const initPath = declarationPath.get("init");
				if (initPath && isJSXElement(initPath.node)) {
					const content = generate(initPath.node).code;
					if ((/* @__PURE__ */ new RegExp(`<(${tagName})(\\s|\\/|>)`)).test(content)) {
						applyReplacement(initPath);
						initPath.traverse({ JSXElement(inner) {
							applyReplacement(inner);
						} });
					}
				}
			}
		},
		ReturnStatement(nodePath) {
			const arg = nodePath.node.argument;
			if (!isJSXElement(arg) && !isJSXFragment(arg)) return;
			nodePath.traverse({ JSXElement(inner) {
				applyReplacement(inner);
			} });
		}
	});
	return targetIdsReplaced;
}
/**
* Build the import statements for the target components
* @param targetIds - the targetIds that were replaced
* @param targetRegistry - the target registry
* @returns the import statements
*/
function buildReplacementImportStatements(targetIds, targetRegistry) {
	const importStatements = /* @__PURE__ */ new Set();
	for (const targetId of targetIds) {
		const targetComponents = targetRegistry[targetId];
		for (const targetComponent of targetComponents) importStatements.add(`import ${targetComponent.componentName} from '@/${targetComponent.path.replace(".tsx", "")}';`);
	}
	return Array.from(importStatements).join("\n");
}
function transformTargets(code, targetRegistry, contextProviders) {
	if (!TARGET_COMPONENT_JSX_RE.test(code) && !code.includes(TARGET_PROVIDERS_TAG)) return null;
	const ast = parse(code, {
		sourceType: "module",
		plugins: [
			"typescript",
			"jsx",
			"decorators-legacy"
		]
	});
	if (TARGET_COMPONENT_JSX_RE.test(code)) {
		const replacementImportStatements = buildReplacementImportStatements(runReplacementPass(ast, TARGET_COMPONENT_TAG, targetRegistry, null), targetRegistry);
		traverse$1(ast, { ImportDeclaration(nodePath) {
			if (nodePath.node.source.value === "@/targets/ui-target") nodePath.replaceWith(jsxText(replacementImportStatements));
		} });
	}
	if (code.includes(TARGET_PROVIDERS_TAG)) {
		const importStatements = /* @__PURE__ */ new Set();
		for (const contextProvider of contextProviders) importStatements.add(`import ${contextProvider.componentName} from '@/${contextProvider.path.replace(".tsx", "")}';`);
		const replacementImportStatements = Array.from(importStatements).join("\n");
		traverse$1(ast, { ImportDeclaration(nodePath) {
			if (nodePath.node.source.value === "@/targets/ui-target-providers") nodePath.replaceWith(jsxText(replacementImportStatements));
		} });
		runReplacementPass(ast, TARGET_PROVIDERS_TAG, null, contextProviders);
	}
	return generate(ast).code;
}
/**
* Build the target registry from the extension directories
* @param rootDir - the root directory of the project
* @param sourceDir - the source directory of the project
* @returns the target registry
*/
function buildTargetRegistry(rootDir, options = {}) {
	const componentRegistry = {};
	const contextProviders = [];
	const actionHookRegistry = {};
	const extensionDirPath = path$1.join(rootDir, "extensions");
	const vertical = options.vertical ?? process.env.VERTICAL;
	const verticalExtensionDir = vertical && /^[\w-]+$/.test(vertical) ? path$1.join(rootDir, "verticals", vertical, "extensions") : void 0;
	const canonicalDirs = fs.readdirSync(extensionDirPath, { withFileTypes: true });
	const verticalDirs = verticalExtensionDir && fs.existsSync(verticalExtensionDir) ? fs.readdirSync(verticalExtensionDir, { withFileTypes: true }) : [];
	const extensionDirs = new Map(canonicalDirs.filter((dir) => dir.isDirectory()).map((dir) => [dir.name, dir]));
	for (const dir of verticalDirs) if (dir.isDirectory() && !extensionDirs.has(dir.name)) extensionDirs.set(dir.name, dir);
	const registry = readExtensionRegistrySync(extensionDirPath);
	const getNamespaceAndComponentName = (dir, filePath) => {
		const namespace = dir.name.split("-").map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join("");
		return {
			namespace,
			componentName: `${namespace}_${(filePath.split("/").pop()?.replace(/\.(tsx|ts|jsx|js)$/, ""))?.split(/[-.]/).map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join("")}`
		};
	};
	const TARGET_CONFIG_FILENAME = "target-config.json";
	for (const dir of extensionDirs.values()) if (dir.isDirectory() && isExtensionFolderEnabled(registry, dir.name)) {
		const verticalConfigPath = verticalExtensionDir ? path$1.join(verticalExtensionDir, dir.name, TARGET_CONFIG_FILENAME) : void 0;
		const configPath = verticalConfigPath && fs.existsSync(verticalConfigPath) ? verticalConfigPath : path$1.join(extensionDirPath, dir.name, TARGET_CONFIG_FILENAME);
		if (fs.existsSync(configPath)) {
			const extensionConfig = fs.readJsonSync(configPath);
			if (options.isProduction && extensionConfig.devOnly === true) continue;
			if (extensionConfig && extensionConfig.components) for (const component of extensionConfig.components) {
				if (component.enabled === false) continue;
				const { targetId, path: componentPath, order = 0 } = component;
				if (targetId && componentPath) {
					if (!componentRegistry[targetId]) componentRegistry[targetId] = [];
					const { namespace, componentName } = getNamespaceAndComponentName(dir, componentPath);
					componentRegistry[targetId].push({
						targetId,
						path: componentPath,
						order,
						namespace,
						componentName
					});
				}
			}
			if (extensionConfig && extensionConfig.contextProviders) for (const contextProvider of extensionConfig.contextProviders) {
				const { path: providerPath, order = 0 } = contextProvider;
				if (providerPath) {
					const { namespace, componentName } = getNamespaceAndComponentName(dir, providerPath);
					contextProviders.push({
						path: providerPath,
						namespace,
						componentName,
						order
					});
				}
			}
			if (extensionConfig && extensionConfig.actionHooks) for (const hook of extensionConfig.actionHooks) {
				const { hookId, handler, order = 0 } = hook;
				if (hookId && handler) {
					if (!actionHookRegistry[hookId]) actionHookRegistry[hookId] = [];
					const { namespace, componentName: handlerName } = getNamespaceAndComponentName(dir, handler);
					actionHookRegistry[hookId].push({
						hookId,
						path: handler,
						order,
						namespace,
						handlerName
					});
				}
			}
		}
	}
	for (const targetId in componentRegistry) componentRegistry[targetId].sort((a, b) => a.order - b.order);
	contextProviders.sort((a, b) => a.order - b.order);
	for (const hookId in actionHookRegistry) actionHookRegistry[hookId].sort((a, b) => a.order - b.order);
	for (const targetId in componentRegistry) {
		const entries = componentRegistry[targetId];
		const seen = /* @__PURE__ */ new Map();
		for (const entry of entries) {
			const existing = seen.get(entry.order);
			if (existing) logger.warn(`[storefront-next] UITarget "${targetId}": components "${existing}" and "${entry.componentName}" have the same order (${entry.order}). Execution order between them is non-deterministic. Assign distinct order values.`);
			seen.set(entry.order, entry.componentName);
		}
	}
	for (const hookId in actionHookRegistry) {
		const entries = actionHookRegistry[hookId];
		const seen = /* @__PURE__ */ new Map();
		for (const entry of entries) {
			const existing = seen.get(entry.order);
			if (existing) logger.warn(`[storefront-next] Action hook "${hookId}": handlers "${existing}" and "${entry.handlerName}" have the same order (${entry.order}). Execution order between them is non-deterministic. Assign distinct order values.`);
			seen.set(entry.order, entry.handlerName);
		}
	}
	return {
		componentRegistry,
		contextProviders,
		actionHookRegistry
	};
}
const TARGET_ID_PATTERN = /<UITarget[\s][^>]*targetId=["']([^"']+)["']/g;
/**
* Recursively collect all UITarget IDs declared in template source files.
* Excludes extension directories so only "real" UITarget placements are counted.
*/
function collectUITargetIds(sourceDir) {
	const result = /* @__PURE__ */ new Set();
	function walk(dir) {
		const entries = fs.readdirSync(dir, { withFileTypes: true });
		for (const entry of entries) {
			const fullPath = path$1.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (entry.name === "extensions") continue;
				walk(fullPath);
			} else if (entry.isFile() && /\.(tsx?|jsx?)$/.test(entry.name) && !/\.test\.(tsx?|jsx?)$/.test(entry.name)) {
				const content = fs.readFileSync(fullPath, "utf-8");
				TARGET_ID_PATTERN.lastIndex = 0;
				let match;
				while ((match = TARGET_ID_PATTERN.exec(content)) !== null) result.add(match[1]);
			}
		}
	}
	walk(sourceDir);
	return result;
}
/**
* Validate that all targetIds in the component registry correspond to
* UITarget declarations in the template source. Returns orphaned entries.
*/
function validateTargetRegistry(componentRegistry, declaredTargetIds) {
	const orphaned = [];
	for (const targetId in componentRegistry) if (!declaredTargetIds.has(targetId)) for (const entry of componentRegistry[targetId]) orphaned.push({
		targetId,
		extension: entry.namespace,
		componentPath: entry.path
	});
	return orphaned;
}

//#endregion
//#region src/plugins/transformTargets.ts
function transformTargetPlaceholderPlugin() {
	let componentRegistry;
	let contextProviders;
	let sourceDir;
	let isProduction = false;
	return {
		name: "storefront-next:transform-target-placeholder",
		enforce: "pre",
		configResolved(config) {
			sourceDir = config.resolve.alias.find((alias) => alias.find === "@")?.replacement || path$1.resolve(__dirname, "./src");
			isProduction = config.mode === "production";
		},
		buildStart() {
			({componentRegistry, contextProviders} = buildTargetRegistry(sourceDir, { isProduction }));
			const declaredTargetIds = collectUITargetIds(sourceDir);
			const orphaned = validateTargetRegistry(componentRegistry, declaredTargetIds);
			if (orphaned.length > 0) {
				const lines = orphaned.map((o) => `  • "${o.targetId}" (extension: ${o.extension}, component: ${o.componentPath})`);
				throw new Error(`[storefront-next] ${orphaned.length} extension component(s) target UITarget IDs that do not exist in the template:\n${lines.join("\n")}\n\nEither add a <UITarget targetId="..."> to the template or remove/disable the component in target-config.json.`);
			}
		},
		transform(code, id) {
			try {
				const transformedCode = transformTargets(code, componentRegistry, contextProviders);
				if (transformedCode) return {
					code: transformedCode,
					map: null
				};
				return null;
			} catch (err) {
				logger.error(`UITarget replace ERROR in ${id}: ${err instanceof Error ? err.stack : String(err)}`);
				throw err;
			}
		}
	};
}

//#endregion
//#region src/plugins/actionHooks.ts
const ACTION_HOOKS_VIRTUAL_ID = "virtual:action-hooks";
const ACTION_HOOKS_RESOLVED_ID = `\0${ACTION_HOOKS_VIRTUAL_ID}`;
/**
* Generate the virtual module code for the action hook registry.
*
* The generated module exports a `hookRegistry` map of hookId → handler[],
* and a `runHook` function that executes registered handlers in order.
*/
function generateActionHooksModule(actionHookRegistry) {
	const imports = [];
	const registryEntries = [];
	for (const [hookId, handlers] of Object.entries(actionHookRegistry)) {
		const handlerNames = [];
		for (const handler of handlers) {
			const importPath = `@/${handler.path.replace(/\.(ts|tsx|js|jsx)$/, "")}`;
			imports.push(`import ${handler.handlerName} from '${importPath}';`);
			handlerNames.push(handler.handlerName);
		}
		registryEntries.push(`  '${hookId}': [${handlerNames.join(", ")}]`);
	}
	return `${imports.join("\n")}

const HANDLER_TIMEOUT_MS = 5000;

const hookRegistry = {
${registryEntries.join(",\n")}
};

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(\`Action hook handler timed out after \${ms}ms: \${label}\`)), ms)
    ),
  ]);
}

export async function runHook(hookId, context, options = {}) {
  const handlers = hookRegistry[hookId];
  if (!handlers || handlers.length === 0) {
    return context;
  }
  let currentContext = context;
  for (const handler of handlers) {
    try {
      const result = await withTimeout(handler(currentContext), HANDLER_TIMEOUT_MS, hookId);
      currentContext = result ?? currentContext;
    } catch (error) {
      if (error && error.name === 'ActionHookError') {
        throw error;
      }
      if (options.blocking) {
        throw error;
      }
      console.error(\`[action-hooks] handler for "\${hookId}" failed, skipping to next handler\`, error);
    }
  }
  return currentContext;
}
`;
}
/**
* Vite plugin that resolves `virtual:action-hooks` to a generated module
* mapping hookIds to their registered handlers.
*/
function actionHooksPlugin() {
	let actionHookRegistry;
	let sourceDir;
	let isProduction = false;
	return {
		name: "storefront-next:action-hooks",
		enforce: "pre",
		configResolved(config) {
			sourceDir = config.resolve.alias.find((alias) => alias.find === "@")?.replacement || path$1.resolve(__dirname, "./src");
			isProduction = config.mode === "production";
		},
		buildStart() {
			actionHookRegistry = buildTargetRegistry(sourceDir, { isProduction }).actionHookRegistry;
		},
		resolveId(id) {
			if (id === ACTION_HOOKS_VIRTUAL_ID) return ACTION_HOOKS_RESOLVED_ID;
		},
		load(id) {
			if (id === ACTION_HOOKS_RESOLVED_ID) return generateActionHooksModule(actionHookRegistry);
		}
	};
}

//#endregion
//#region src/plugins/watchConfigFiles.ts
const watchConfigFilesPlugin = () => {
	let viteConfig;
	return {
		name: "storefront-next:watch-config-files",
		configResolved(config) {
			viteConfig = config;
		},
		configureServer(server) {
			const aliases = viteConfig.resolve.alias;
			const root = Object.values(aliases).find((alias) => alias.find === "@")?.replacement || "src";
			const glob$1 = path$1.posix.join(root, "extensions", "**", "target-config.json");
			server.watcher.add(glob$1);
			const vertical = process.env.VERTICAL;
			if (vertical && /^[\w-]+$/.test(vertical)) server.watcher.add(path$1.posix.join(root, "verticals", vertical, "extensions", "**", "target-config.json"));
			const onChange = (file) => {
				if (file.endsWith("target-config.json")) {
					logger.debug(`🔁 target-config.json changed: ${file}`);
					server.restart();
				}
			};
			server.watcher.on("add", onChange);
			server.watcher.on("change", onChange);
			server.watcher.on("unlink", onChange);
		}
	};
};

//#endregion
//#region src/extensibility/constants.ts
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
* Names of the generated barrel directories under `src/extensions/`. Each aggregator writes
* into one (`locales/`, `config/`) and both must skip both during discovery, so neither
* treats the other's output — or its own — as an extension. Shared here so the skip lists in
* the locale and config aggregators can't drift apart.
*/
const GENERATED_EXTENSION_DIRS = {
	locales: "locales",
	config: "config"
};

//#endregion
//#region src/config/aggregate-extension-config.ts
/** Apache License 2.0 header text for generated files. Inlined to avoid path resolution issues in standalone projects. */
const APACHE_LICENSE_HEADER$1 = [
	`Copyright ${(/* @__PURE__ */ new Date()).getFullYear()} Salesforce, Inc.`,
	"",
	"Licensed under the Apache License, Version 2.0 (the \"License\");",
	"you may not use this file except in compliance with the License.",
	"You may obtain a copy of the License at",
	"",
	"    http://www.apache.org/licenses/LICENSE-2.0",
	"",
	"Unless required by applicable law or agreed to in writing, software",
	"distributed under the License is distributed on an \"AS IS\" BASIS,",
	"WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.",
	"See the License for the specific language governing permissions and",
	"limitations under the License."
].join("\n");
const OUTPUT_DIR_NAME = GENERATED_EXTENSION_DIRS.config;
const LOCALES_DIR_NAME = GENERATED_EXTENSION_DIRS.locales;
/**
* A camelCased folder name is only usable as a config key if it is also a plain JS identifier:
* a leading letter followed by letters or digits. Folder names that camelCase to anything else
* (a dot, a leading digit, an empty string) would emit a barrel that fails to parse.
*/
const VALID_CONFIG_KEY = /^[a-zA-Z][a-zA-Z0-9]*$/;
const CLIENT_MODE = {
	sourceFileName: "config.ts",
	outputFileName: "index.ts",
	barrelFooterComment: [
		"// Each extension's config.ts default export is namespaced by the camelCase of its folder",
		"// name (e.g. loqate-address-verification -> loqateAddressVerification), making it available",
		"// at config.app.extension.<key> and overridable via PUBLIC__app__extension__<key>__<setting>."
	].join("\n")
};
const SERVER_MODE = {
	sourceFileName: "server-config.ts",
	outputFileName: "server.ts",
	barrelFooterComment: [
		"// Each extension's server-config.ts default export is namespaced by the camelCase of its",
		"// folder name (e.g. loqate-address-verification -> loqateAddressVerification), making it",
		"// available at config.app.serverExtension.<key> on the server only. Values never reach the",
		"// browser: the client extractor strips app.serverExtension before window.__APP_CONFIG__,",
		"// and a Vite plugin fails the build if any client chunk imports this barrel. There is no",
		"// PUBLIC__ override path by design — the AST validator forbids process.env, so server-only",
		"// secrets must be read from process.env in a route handler instead."
	].join("\n")
};
function getDefaultDirs$1(projectDirectory) {
	const extensionsDir = join(projectDirectory, "src", "extensions");
	return {
		EXTENSIONS_DIR: extensionsDir,
		OUTPUT_DIR: join(extensionsDir, OUTPUT_DIR_NAME)
	};
}
/** Convert kebab-case to PascalCase (e.g. `store-locator` → `StoreLocator`). */
function toPascalCase$1(str) {
	return str.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
}
/**
* Convert a kebab-case extension folder name to the camelCase key it occupies under
* `app.extension` (e.g. `loqate-address-verification` → `loqateAddressVerification`). This
* is the key merchants reference as `PUBLIC__app__extension__<key>__<setting>`.
*/
function toCamelCase$1(str) {
	const pascal = toPascalCase$1(str);
	return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}
/** Value node types allowed inside a config object: static data only, no computed expressions. */
const STATIC_VALUE_TYPES = new Set([
	"StringLiteral",
	"NumericLiteral",
	"BooleanLiteral",
	"NullLiteral",
	"ArrayExpression",
	"ObjectExpression",
	"TSAsExpression"
]);
/**
* Assert an extension's config module is a static, default-exported object literal — and nothing
* more. Generated barrels import each module as a live ES module, evaluated at build, typegen,
* `pnpm dev`, and server startup; since extensions are third-party and distributable, any
* top-level statement (an import, a `fetch`, a `process.env` read) would run arbitrary vendor
* code in those contexts and could leak secrets into the client bundle. Validating the shape
* at discovery time turns that supply-chain risk into a clear build-time error. The same rule
* applies to both client `config.ts` and server `server-config.ts` — the server barrel is
* structurally fenced from the client, but a vendor calling out to a network or reading env
* at module-eval time is still a build-time hazard we don't want to inherit.
*/
function assertStaticConfigModule(filePath, source$1) {
	const reject = (reason) => {
		throw new Error(`Extension config "${filePath}" must default-export a plain object of static values. ${reason} Config files are imported as live modules at build and server startup, so they may not import, call functions, or read process.env. Move dynamic/server-only values to a route handler.`);
	};
	const ast = parse(source$1, {
		sourceType: "module",
		plugins: ["typescript"]
	});
	let declaration;
	for (const node of ast.program.body) if (node.type === "ExportDefaultDeclaration") declaration = node.declaration;
	else if (node.type !== "EmptyStatement") reject(`Found a top-level \`${node.type}\` (only \`export default { … }\` is allowed).`);
	if (!declaration) {
		reject("No default export found.");
		return;
	}
	const unwrap = (n) => n.type === "TSAsExpression" && n.expression ? n.expression : n;
	const assertStaticValue = (node) => {
		const v = unwrap(node);
		if (!STATIC_VALUE_TYPES.has(v.type)) reject(`Found a non-static \`${v.type}\` value.`);
		if (v.type === "ObjectExpression") for (const prop of v.properties ?? []) {
			if (prop.type !== "ObjectProperty") reject(`Found a \`${prop.type}\` (spreads and methods are not allowed).`);
			if (prop.value) assertStaticValue(prop.value);
		}
		else if (v.type === "ArrayExpression") {
			for (const el of v.elements ?? []) if (el) assertStaticValue(el);
		}
	};
	assertStaticValue(unwrap(declaration));
}
/**
* Find every extension folder that ships the mode's source file. The output `config/`
* directory and the locale aggregator's `locales/` directory are siblings of real
* extensions, so both are skipped. Each discovered file is validated as a static object
* literal before it joins the list (see `assertStaticConfigModule`). Results are sorted
* by folder name for stable output.
*
* Imports in the generated barrel target the source file's basename without extension —
* `../<ext>/config` for client, `../<ext>/server-config` for server. The server barrel
* sits alongside the client barrel in `src/extensions/config/`, so both barrels resolve
* extension paths through the same `../` parent.
*/
async function findExtensionsWithConfigByMode(extensionsDir, mode) {
	const extensions = [];
	const importBasename = mode.sourceFileName.replace(/\.ts$/, "");
	try {
		const registry = await readExtensionRegistry(extensionsDir);
		const entries = await readdir(extensionsDir, { withFileTypes: true });
		for (const entry of entries) {
			if (!entry.isDirectory() || entry.name === OUTPUT_DIR_NAME || entry.name === LOCALES_DIR_NAME) continue;
			if (!isExtensionFolderEnabled(registry, entry.name)) continue;
			const sourcePath = join(extensionsDir, entry.name, mode.sourceFileName);
			if (existsSync(sourcePath)) {
				assertStaticConfigModule(`${entry.name}/${mode.sourceFileName}`, await readFile(sourcePath, "utf8"));
				extensions.push({
					name: entry.name,
					path: `../${entry.name}/${importBasename}`
				});
			}
		}
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	return extensions.sort((a, b) => a.name.localeCompare(b.name));
}
/**
* Build the barrel that re-exports each extension's config default under its camelCase key.
* Imports are widened (no `as const`) so the merged `app.extension` / `app.serverExtension`
* type stays mutable and a value like `apiKey: ''` types as `string`, not the literal `''`.
*
* Throws if two folders collapse to the same camelCase key — config feeds runtime values
* like API keys, so a silent last-wins could route a setting to the wrong extension.
*/
function generateBarrelByMode(extensions, mode) {
	const header = `${`/**\n${APACHE_LICENSE_HEADER$1.split("\n").map((line) => line ? ` * ${line}` : " *").join("\n")}\n */`}

// NOTE: This file is auto-generated. Do not edit manually.
// Run 'pnpm config:aggregate-extensions' to regenerate this file.

`;
	if (extensions.length === 0) return `${header}// No extension config files found\nexport default {};\n`;
	const keyByExtension = /* @__PURE__ */ new Map();
	for (const ext of extensions) {
		const key = toCamelCase$1(ext.name);
		if (ext.name.includes("_")) throw new Error(`Extension folder "${ext.name}" uses underscores. Use hyphens so the name camelCases to the expected config key (e.g. "store-locator" → "storeLocator", not "store_locator").`);
		if (!VALID_CONFIG_KEY.test(key)) throw new Error(`Extension folder "${ext.name}" maps to an invalid config key "${key}". Use a folder name of letters, digits, and hyphens that starts with a letter (e.g. "loqate-address-verification" → "loqateAddressVerification").`);
		const existing = keyByExtension.get(key);
		if (existing) throw new Error(`Extension config key collision: "${existing}" and "${ext.name}" both map to "${key}". Rename one extension folder so each resolves to a distinct config namespace.`);
		keyByExtension.set(key, ext.name);
	}
	const imports = extensions.map((ext) => `import ${toCamelCase$1(ext.name)}Config from '${ext.path}';`).join("\n");
	const exports = extensions.map((ext) => {
		const key = toCamelCase$1(ext.name);
		return `    ${key}: ${key}Config,`;
	}).join("\n");
	return `${header}${imports}

${mode.barrelFooterComment}
export default {
${exports}
};
`;
}
/**
* Discover every extension's source file under the given mode and write the matching barrel
* if its content has changed. Skipping the write when content is unchanged keeps the Vite
* watcher quiet — a no-op rewrite would touch the file's mtime and trigger a self-induced
* reload loop on every `pnpm dev` prestep.
*/
async function aggregateByMode(options, mode) {
	const { projectDirectory = process.cwd(), silent = false } = options;
	const { OUTPUT_DIR, EXTENSIONS_DIR } = options.dirs ?? getDefaultDirs$1(projectDirectory);
	const log = (message, ...args) => {
		if (!silent) logger.debug(message, ...args);
	};
	try {
		log(`🔍 Scanning for extension ${mode.sourceFileName} files...`);
		const extensions = await findExtensionsWithConfigByMode(EXTENSIONS_DIR, mode);
		const content = generateBarrelByMode(extensions, mode);
		await mkdir(OUTPUT_DIR, { recursive: true });
		const filePath = join(OUTPUT_DIR, mode.outputFileName);
		if (await readFile(filePath, "utf8").catch(() => null) !== content) await writeFile(filePath, content, "utf8");
		log(`✅ Generated: src/extensions/config/${mode.outputFileName} (${extensions.length} extension(s))`);
		return {
			extensions: extensions.map((ext) => toCamelCase$1(ext.name)),
			filePath
		};
	} catch (error) {
		if (!silent) logger.error(`❌ Error generating extension ${mode.outputFileName}: ${String(error)}`);
		throw error;
	}
}
/**
* Discover every extension's `config.ts` AND `server-config.ts` and regenerate both barrels:
* `src/extensions/config/index.ts` (merged into `app.extension`, reaches the client) and
* `src/extensions/config/server.ts` (merged into `app.serverExtension`, server-only — the
* loader strips it before React Router serializes the hydration payload, and a Vite plugin
* fails the build if any client chunk imports the server barrel).
*
* Runs both modes in parallel: the source files are distinct (`config.ts` vs
* `server-config.ts`), the output files are distinct (`index.ts` vs `server.ts`), and each
* mode does its own mtime-aware write — there's no shared state between them. Folding both
* into one CLI invocation closes a class of footgun where a contributor regenerates one
* barrel but not the other and ships an inconsistent `app.extension` / `app.serverExtension`
* pair (see PR #1964 review).
*
* Used as the `sfnext config aggregate-extensions` build prestep (mirrors `sfnext locales
* aggregate-extensions`).
*/
async function aggregateExtensionConfig(options = {}) {
	const [client, server] = await Promise.all([aggregateByMode(options, CLIENT_MODE), aggregateByMode(options, SERVER_MODE)]);
	return {
		client,
		server
	};
}

//#endregion
//#region src/i18n/aggregate-extension-locales.ts
/** Apache License 2.0 header text for generated files. Inlined to avoid path resolution issues in standalone projects. */
const APACHE_LICENSE_HEADER = [
	`Copyright ${(/* @__PURE__ */ new Date()).getFullYear()} Salesforce, Inc.`,
	"",
	"Licensed under the Apache License, Version 2.0 (the \"License\");",
	"you may not use this file except in compliance with the License.",
	"You may obtain a copy of the License at",
	"",
	"    http://www.apache.org/licenses/LICENSE-2.0",
	"",
	"Unless required by applicable law or agreed to in writing, software",
	"distributed under the License is distributed on an \"AS IS\" BASIS,",
	"WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.",
	"See the License for the specific language governing permissions and",
	"limitations under the License."
].join("\n");
function getDefaultDirs(projectDirectory) {
	const srcDir = join(projectDirectory, "src");
	return {
		SRC_DIR: srcDir,
		EXTENSIONS_DIR: join(srcDir, "extensions"),
		OUTPUT_DIR: join(srcDir, "extensions", "locales")
	};
}
/** Convert kebab-case to PascalCase (e.g. `store-locator` → `StoreLocator`). */
function toPascalCase(str) {
	return str.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
}
/** Convert kebab-case to camelCase for variable names (e.g. `store-locator` → `storeLocator`). */
function toCamelCase(str) {
	const pascal = toPascalCase(str);
	return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}
/**
* The `selectedExtensions` option for a project's extension registry: the folders of the registered extensions.
* Without a registry nothing is selected, so every extension folder counts.
*
* Extensions that are disabled are left out.
*
* @param registry - The project's registry
*/
function selectExtensions(registry) {
	if (!registry) return {};
	const selected = Object.entries(registry.extensions).filter(([, extension]) => extension.folder && isExtensionEnabled(extension));
	return { selectedExtensions: Object.fromEntries(selected.map(([, extension]) => [extension.folder, true])) };
}
/** Scan main app and extension directories to find all available locale codes. */
async function discoverLocales(dirs) {
	const { SRC_DIR, EXTENSIONS_DIR } = dirs;
	const locales = /* @__PURE__ */ new Set();
	const mainLocalesPath = join(SRC_DIR, "locales");
	if (existsSync(mainLocalesPath)) try {
		const mainLocaleEntries = await readdir(mainLocalesPath, { withFileTypes: true });
		for (const entry of mainLocaleEntries) if (entry.isDirectory()) locales.add(entry.name);
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	try {
		const extensions = await readdir(EXTENSIONS_DIR, { withFileTypes: true });
		for (const extension of extensions) {
			if (!extension.isDirectory() || extension.name === GENERATED_EXTENSION_DIRS.locales || extension.name === GENERATED_EXTENSION_DIRS.config) continue;
			const localesPath = join(EXTENSIONS_DIR, extension.name, "locales");
			if (!existsSync(localesPath)) continue;
			const localeEntries = await readdir(localesPath, { withFileTypes: true });
			for (const localeEntry of localeEntries) if (localeEntry.isDirectory()) locales.add(localeEntry.name);
		}
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	return locales;
}
/** Find all extensions (NOT main app) that have a `translations.json` for the given locale. */
async function findExtensionsWithLocale(locale, extensionsDir, selectedExtensions) {
	const extensions = [];
	try {
		const extensionEntries = await readdir(extensionsDir, { withFileTypes: true });
		for (const entry of extensionEntries) {
			if (!entry.isDirectory() || entry.name === GENERATED_EXTENSION_DIRS.locales || entry.name === GENERATED_EXTENSION_DIRS.config) continue;
			if (selectedExtensions && selectedExtensions[entry.name] !== true) continue;
			if (existsSync(join(extensionsDir, entry.name, "locales", locale, "translations.json"))) extensions.push({
				name: entry.name,
				path: `@/extensions/${entry.name}/locales/${locale}/translations.json`
			});
		}
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	return extensions.sort((a, b) => a.name.localeCompare(b.name));
}
/** Generate the locale index file content that re-exports extension translations under `extPascalCase` namespaces. */
function generateLocaleFile(extensions) {
	const header = `${`/**\n${APACHE_LICENSE_HEADER.split("\n").map((line) => line ? ` * ${line}` : " *").join("\n")}\n */`}

// NOTE: This file is auto-generated. Do not edit manually.
// Run 'pnpm locales:aggregate-extensions' to regenerate this file.

`;
	if (extensions.length === 0) return `${header}// No extension translations found for this locale\nexport default {};\n`;
	return `${header}${extensions.map((ext) => {
		return `import ${`${toCamelCase(ext.name)}Translations`} from '${ext.path}';`;
	}).join("\n")}

// Namespace is based on the following convention: extPascalCase, and it's the pascal case of the folder name (e.g. store-locator -> extStoreLocator)
export default {
${extensions.map((ext) => {
		return `    ${`ext${toPascalCase(ext.name)}`}: ${`${toCamelCase(ext.name)}Translations`},`;
	}).join("\n")}
};
`;
}
/**
* Generate aggregation files for extension translations only.
* Main app translations in `/src/locales/` are NOT aggregated — only per-extension `translations.json` files.
*/
async function aggregateExtensionLocales(options = {}) {
	const { projectDirectory = process.cwd(), silent = false, selectedExtensions } = options;
	const dirs = options.dirs ?? getDefaultDirs(projectDirectory);
	const { OUTPUT_DIR, EXTENSIONS_DIR } = dirs;
	const log = (message, ...args) => {
		if (!silent) logger.debug(message, ...args);
	};
	try {
		log("🔍 Scanning for extension translation files...");
		const locales = await discoverLocales(dirs);
		if (locales.size === 0) {
			log("📝 No locales found in extensions. Nothing to generate.");
			return {
				generated: 0,
				locales: []
			};
		}
		log(`📝 Found ${locales.size} locale(s): ${Array.from(locales).join(", ")}`);
		await mkdir(OUTPUT_DIR, { recursive: true });
		const results = [];
		for (const locale of locales) {
			const extensions = await findExtensionsWithLocale(locale, EXTENSIONS_DIR, selectedExtensions);
			const content = generateLocaleFile(extensions);
			const outputPath = join(OUTPUT_DIR, locale);
			await mkdir(outputPath, { recursive: true });
			const filePath = join(outputPath, "index.ts");
			await writeFile(filePath, content, "utf8");
			log(`✅ Generated: src/extensions/locales/${locale}/index.ts (${extensions.length} extension(s))`);
			results.push({
				locale,
				extensionCount: extensions.length,
				filePath
			});
		}
		log("✨ Extension locale generation complete!");
		return {
			generated: results.length,
			locales: results
		};
	} catch (error) {
		if (!silent) logger.error(`❌ Error generating extension locales: ${String(error)}`);
		throw error;
	}
}
/**
* Aggregates the translations of the extensions the registry of a project (`src/extensions/config.json`) enables. In
* the monorepo source tree the flags of the vertical named by `VERTICAL` apply (see `readExtensionRegistry`).
*
* Environment variables:
* - `VERTICAL` (optional, e.g. `grocery`): read in the monorepo source tree only.
*
* @param options.projectDirectory - Project root that holds `src/`.
* @param options.silent - Suppress output.
*/
async function aggregateProjectExtensionLocales({ projectDirectory, silent = false }) {
	const { selectedExtensions } = selectExtensions(await readExtensionRegistry(join(projectDirectory, "src", "extensions")));
	return aggregateExtensionLocales({
		projectDirectory,
		selectedExtensions,
		silent
	});
}

//#endregion
//#region src/extensibility/dependency-utils.ts
/**
* Resolve full transitive dependency chain in topological order (dependencies first).
* Example: resolveDependencies('BOPIS', config) → ['Store Locator', 'BOPIS']
*
* @param extensionKey - The extension key to resolve dependencies for
* @param config - The extension configuration
* @returns Array of extension keys in topological order (dependencies first, then the extension itself)
*/
function resolveDependencies(extensionKey, config) {
	const visited = /* @__PURE__ */ new Set();
	const result = [];
	function visit(key) {
		if (visited.has(key)) return;
		visited.add(key);
		const extension = config.extensions[key];
		if (!extension) return;
		const dependencies = extension.dependencies || [];
		for (const dep of dependencies) visit(dep);
		result.push(key);
	}
	visit(extensionKey);
	return result;
}
/**
* Reject registries where one extension key contains another. The trimmer matches markers by
* substring, so a marker for `SFDC_EXT_STORE_LOCATOR` would also match a key `SFDC_EXT_STORE`.
*
* @param config - The extension configuration to validate
* @throws Error naming the first pair of overlapping keys
*/
function validateNoOverlappingKeys(config) {
	const keys = Object.keys(config.extensions);
	for (const key of keys) {
		const other = keys.find((candidate) => candidate !== key && candidate.includes(key));
		if (other) throw new Error(`Extension key ${key} is contained in ${other}; markers are matched by substring, so keys must not overlap`);
	}
}

//#endregion
//#region src/extensibility/required-extensions.ts
/**
* Throw when the selection does not meet the registry's `required` field. Every entry point that changes the
* selection (project creation, trimming, uninstalling) calls this before it changes anything, so a project can never
* reach a state that violates it.
*
* - A number is the fewest extensions that may stay enabled.
* - A list holds the keys of extensions that must stay enabled; any selection that leaves one out is refused.
*
* @param selected - Keys of the extensions that stay enabled
* @param required - Registry field `required`; `undefined` means nothing is required
*/
function assertRequiredExtensions(selected, required) {
	if (required === void 0) return;
	if (Array.isArray(required)) {
		if (!required.every((key) => typeof key === "string" && key !== "")) throw new Error(`Invalid required in the extension registry: ${JSON.stringify(required)}`);
		const missing = required.filter((key) => !selected.includes(key));
		if (missing.length > 0) {
			const noun = missing.length === 1 ? "extension" : "extensions";
			throw new Error(`This project requires the ${noun} ${missing.join(", ")}, which cannot be removed or left out.`);
		}
		return;
	}
	if (typeof required !== "number" || !Number.isInteger(required) || required < 0) throw new Error(`Invalid required in the extension registry: ${String(required)}`);
	if (selected.length < required) {
		const noun = required === 1 ? "extension" : "extensions";
		throw new Error(`This project requires at least ${required} ${noun}, but ${selected.length} selected. Select at least ${required} ${noun}.`);
	}
}

//#endregion
//#region src/extensibility/extension-states.ts
/**
* Throw when the enabled/disabled states of a registry contradict each other: an enabled extension that needs a
* disabled one, or a selection that misses the registry's `required` field. Also throws when one extension key is
* contained in another, because markers are matched by substring and would take the state of the wrong extension. A build that runs with such states would
* bundle code whose dependency is missing, so it fails up front and names the extensions involved.
*
* @param config - The extension registry (`src/extensions/config.json`)
*/
function assertConsistentExtensionStates(config) {
	validateNoOverlappingKeys(config);
	const states = resolveExtensionStates(config);
	for (const key of getEnabledExtensionKeys(states)) {
		const disabled = resolveDependencies(key, config).find((dependency) => states[dependency] === false);
		if (disabled) throw new Error(`Extension ${key} is enabled, but needs ${disabled}, which is disabled.`);
	}
	assertRequiredExtensions(getEnabledExtensionKeys(states), config.required);
}

//#endregion
//#region src/plugins/scanSource.ts
const NAME = "storefront-next:scan-source";
/**
* Vite's dependency scanner reads source with esbuild and skips transform hooks, so plugins that remove code in
* `transform` must also remove it for the scan, or the scan follows imports the build never makes. esbuild gives each
* file to the first `onLoad` callback that returns contents, so one callback has to apply every plugin's selection.
* Each plugin that needs it adds this esbuild plugin; only the first copy acts, and it applies the `selectScanSource`
* of every plugin in `getPlugins()`, in Vite plugin order (the order their transforms run in).
*/
function scanSourcePlugin(getPlugins) {
	const plugin = {
		name: NAME,
		setup(build) {
			if (build.initialOptions.plugins?.find((candidate) => candidate.name === NAME) !== plugin) return;
			build.onLoad({
				filter: /\.tsx?$/,
				namespace: "file"
			}, ({ path: file }) => {
				if (file.split(/[\\/]/).includes("node_modules")) return;
				const selectors = (getPlugins() ?? []).map((candidate) => candidate.api?.selectScanSource).filter((select) => typeof select === "function");
				if (selectors.length === 0) return;
				const source$1 = readFileSync(file, "utf8");
				const selected = selectors.reduce((current, select) => select(current, file), source$1);
				if (selected === source$1) return;
				return {
					contents: selected,
					loader: file.endsWith(".tsx") ? "tsx" : "ts",
					resolveDir: dirname(file)
				};
			});
		}
	};
	return plugin;
}

//#endregion
//#region src/plugins/extensionGate.ts
/**
* Keeps disabled extensions out of the build. The registry (`src/extensions/config.json`) says which extensions are
* enabled; for a disabled one the plugin applies the same marker rules `sfnext create-storefront` applies when it
* trims a project (`@sfdc-extension-line`, `-block-start`/`-end`, `-file`), but to each module as the bundler loads
* it, so a clone of the template needs no trim step. It fails the build when the enabled/disabled states contradict
* each other (an enabled extension that needs a disabled one, or too few enabled extensions for the registry's
* `required` field), and when a module carrying an `@sfdc-extension-file` marker of a disabled extension is still imported.
*
* Inactive when the project has no registry or every extension is enabled.
*
* Environment variables (read by `readExtensionRegistrySync`, which supplies the registry):
* - `VERTICAL` (optional, e.g. `grocery`): in the monorepo source tree, the vertical whose registry flags apply; the dev
*   server watches that vertical's registry as well.
* - `VITEST` (set by Vitest, `true`): every extension reads as enabled, so no module is trimmed in a test run.
*/
function extensionGatePlugin() {
	let projectDirectory = "";
	let extensionsDirectory = "";
	let states = {};
	let hasDisabled = false;
	let loaded = false;
	let plugins;
	const loadStates = () => {
		loaded = true;
		const registry = readExtensionRegistrySync(extensionsDirectory);
		states = {};
		hasDisabled = false;
		if (!registry) return;
		assertConsistentExtensionStates(registry);
		states = resolveExtensionStates(registry);
		hasDisabled = Object.values(states).some((enabled) => !enabled);
		if (hasDisabled) {
			const disabled = Object.keys(states).filter((key) => !states[key]);
			logger.debug(`Extensions kept out of the build: ${disabled.join(", ")}`);
		}
	};
	return {
		name: "storefront-next:extension-gate",
		enforce: "pre",
		api: { selectScanSource(source$1, file) {
			if (!loaded) loadStates();
			if (!hasDisabled || !source$1.includes(EXTENSION_MARKER)) return source$1;
			const trimmed = trimSource(source$1, states, file);
			return trimmed.removed ? source$1 : trimmed.source;
		} },
		config() {
			return { optimizeDeps: { esbuildOptions: { plugins: [scanSourcePlugin(() => plugins)] } } };
		},
		configResolved(config) {
			plugins = config.plugins;
			loaded = false;
			projectDirectory = config.root;
			const sourceDirectory = config.resolve.alias.find((alias) => alias.find === "@")?.replacement || path.resolve(config.root, "src");
			extensionsDirectory = path.join(sourceDirectory, "extensions");
		},
		buildStart() {
			loadStates();
		},
		configureServer(server) {
			const registryFiles = getExtensionRegistryFiles(extensionsDirectory);
			server.watcher.add(registryFiles);
			let running;
			let changedSinceStart = false;
			const regenerate = async () => {
				const results = await Promise.allSettled([aggregateProjectExtensionLocales({
					projectDirectory,
					silent: true
				}), aggregateExtensionConfig({
					projectDirectory,
					silent: true
				})]);
				for (const result of results) if (result.status === "rejected") {
					const { reason } = result;
					logger.warn(`Could not regenerate the extension locale and config barrels: ${reason instanceof Error ? reason.message : String(reason)}`);
				}
			};
			const regenerateAndRestart = async () => {
				do {
					changedSinceStart = false;
					await regenerate();
				} while (changedSinceStart);
				await server.restart();
			};
			const onChange = (file) => {
				if (!registryFiles.includes(path.resolve(file))) return;
				logger.debug(`🔁 Extension registry changed: ${file}`);
				changedSinceStart = true;
				running ??= regenerateAndRestart().finally(() => {
					running = void 0;
				});
			};
			server.watcher.on("add", onChange);
			server.watcher.on("change", onChange);
			server.watcher.on("unlink", onChange);
		},
		transform(code, id) {
			if (!hasDisabled || id.startsWith("\0") || id.includes("/node_modules/")) return null;
			if (!code.includes(EXTENSION_MARKER)) return null;
			const file = id.split("?")[0];
			const trimmed = trimSource(code, states, file, {
				preserveLines: true,
				warn: (message) => logger.warn(message)
			});
			if (trimmed.removed) this.error(`${file} belongs to the disabled extension ${trimmed.extension}, but the build still imports it. Guard the import with an @sfdc-extension marker, or enable ${trimmed.extension} in src/extensions/config.json.`);
			return trimmed.source === code ? null : {
				code: trimmed.source,
				map: null
			};
		}
	};
}

//#endregion
//#region src/utils/format-with-project-biome.ts
/** This module's own path — the resolution root for the SDK-bundled Biome fallback. */
const HERE = fileURLToPath(import.meta.url);
/**
* Format generated file content with the *consuming project's* Biome so the written file
* matches what the project's own `biome format` / `pnpm lint:fix` would produce.
*
* The SDK generates two kinds of files into a customer project — the extension `config.json`
* (`trim-extensions.ts`) and the static component registry (`staticRegistry.ts`). Both must
* be emitted in the exact byte shape the project's formatter produces, or the generated file
* fails `pnpm lint` on a fresh project / churns on every `biome format --write` (W-23074938).
*
* Biome is preferred from the target file's own location — i.e. the consuming project's
* `node_modules` — so it's the project's Biome version whose output is matched. When that
* isn't installed yet (e.g. `create-storefront` runs `trim-extensions` BEFORE the generated
* project's first `pnpm install`), we fall back to the SDK-bundled `@biomejs/biome` (a hard
* dependency of this package, pinned to the template's version). Either way the file's
* committed `biome.json` governs the output: Biome discovers its config by walking up from
* the working directory, so we spawn it with `cwd` set to the file's directory and pass the
* file's basename via `--stdin-file-path` (which drives both parser selection and formatting).
*
* Returns the content unchanged when no Biome can be resolved at all or the format fails, so
* generation never breaks over formatting. A genuine format error is logged but non-fatal —
* an unformatted-but-valid file is recoverable by the customer running `biome format --write`.
*
* @param content - The serialized file content to format.
* @param filePath - The file's path (drives parser selection + config resolution + cwd).
* @returns The Biome-formatted content, or the original content if Biome is unavailable.
*/
function formatWithProjectBiome(content, filePath) {
	const biomeBin = resolveBiomeBin(filePath);
	if (!biomeBin) {
		logger.warn(`⚠️  Biome could not be resolved; ${basename$1(filePath)} will be written unformatted.`);
		return content;
	}
	const result = spawnSync(process.execPath, [
		biomeBin,
		"format",
		`--stdin-file-path=${basename$1(filePath)}`
	], {
		cwd: dirname$1(filePath),
		input: content,
		encoding: "utf8"
	});
	if (result.status !== 0 || typeof result.stdout !== "string") {
		const detail = result.stderr?.trim() || `exit code ${result.status}`;
		logger.warn(`⚠️  Skipping Biome formatting for ${basename$1(filePath)}: ${detail}`);
		return content;
	}
	return result.stdout;
}
/**
* Resolve a Biome CLI binary path, preferring the consuming project's install and falling back
* to the SDK-bundled copy (available pre-install). Returns null when neither resolves.
*/
function resolveBiomeBin(filePath) {
	for (const fromPath of [filePath, HERE]) try {
		const req = createRequire$1(fromPath);
		const biomePkgJson = req.resolve("@biomejs/biome/package.json");
		const { bin } = req(biomePkgJson);
		return join$1(dirname$1(biomePkgJson), bin.biome);
	} catch {}
	return null;
}

//#endregion
//#region src/plugins/pageDesignerPreloadManifest.ts
const PAGE_DESIGNER_PRELOAD_MANIFEST_ID = "virtual:storefront-next/page-designer-preload-manifest";
const RESOLVED_PAGE_DESIGNER_PRELOAD_MANIFEST_ID = `\0${PAGE_DESIGNER_PRELOAD_MANIFEST_ID}`;
function correlateComponentRecords(source$1, viteManifest, bundle, projectRoot) {
	const directMatches = Object.entries(viteManifest).filter(([key, record]) => normalizeSourceId(projectRoot, key) === source$1 || normalizeSourceId(projectRoot, record.src ?? "") === source$1);
	if (directMatches.length > 0) return directMatches;
	const containingFiles = new Set(Object.values(bundle).filter((output) => output.type === "chunk" && Object.keys(output.modules ?? {}).some((moduleId) => normalizeSourceId(projectRoot, moduleId) === source$1)).map((chunk) => chunk.fileName));
	return Object.entries(viteManifest).filter(([, record]) => containingFiles.has(record.file)).map(([key, record]) => [key, {
		...record,
		isDynamicEntry: !record.isEntry
	}]);
}
function assertViteManifestStructure(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid standard Vite manifest: expected a top-level object");
	for (const [key, record] of Object.entries(value)) {
		if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error(`Invalid standard Vite manifest: record "${key}" must be an object`);
		if (!("file" in record) || typeof record.file !== "string" || record.file.length === 0) throw new Error(`Invalid standard Vite manifest: record "${key}" must have a non-empty string "file"`);
	}
}
function normalizePageDesignerPreloadManifestConfig(config) {
	const options = typeof config === "object" ? config : {};
	return {
		path: options.path ?? "page-designer-preload-manifest.json",
		requiredTypeIds: [...new Set(options.requiredTypeIds ?? [])].sort()
	};
}
function createEmptyPageDesignerPreloadManifest() {
	return {
		resources: [],
		components: {}
	};
}
function normalizeSourceId(projectRoot, id) {
	const withoutQuery = id.split("?", 1)[0].replace(/\\/g, "/");
	const normalizedRoot = projectRoot.replace(/\\/g, "/").replace(/\/$/, "");
	if (withoutQuery === normalizedRoot) return "";
	if (withoutQuery.startsWith(`${normalizedRoot}/`)) return withoutQuery.slice(normalizedRoot.length + 1);
	return withoutQuery.startsWith("/") ? relative(projectRoot, withoutQuery).replace(/\\/g, "/") : withoutQuery;
}
function describeResource(file, kind, bundle) {
	if (!bundle[file]) throw new Error(`Vite manifest references missing emitted resource "${file}"`);
	return {
		file,
		kind
	};
}
function assertUniqueTypeIds(components) {
	const seen = /* @__PURE__ */ new Map();
	for (const component of components) {
		const previous = seen.get(component.id);
		if (previous) throw new Error(`Duplicate Page Designer typeId "${component.id}" found in "${previous}" and "${component.filePath}"`);
		seen.set(component.id, component.filePath);
	}
}
function buildPageDesignerPreloadManifest(components, viteManifest, bundle, projectRoot, config, warn) {
	assertUniqueTypeIds(components);
	const required = new Set(config.requiredTypeIds);
	const componentFiles = {};
	const resourceKinds = /* @__PURE__ */ new Map();
	const addResource = (file, kind) => {
		const existingKind = resourceKinds.get(file);
		if (existingKind && existingKind !== kind) throw new Error(`Emitted resource "${file}" was classified as both ${existingKind} and ${kind}`);
		resourceKinds.set(file, kind);
	};
	for (const component of [...components].sort((a, b) => a.id.localeCompare(b.id))) {
		const source$1 = normalizeSourceId(projectRoot, component.filePath);
		const matches = correlateComponentRecords(source$1, viteManifest, bundle, projectRoot);
		if (matches.length > 1) throw new Error(`Ambiguous Vite manifest correlation for Page Designer typeId "${component.id}" (${source$1}): ${matches.map(([key]) => key).join(", ")}`);
		if (matches.length === 0) {
			const message = `No Vite manifest record found for Page Designer typeId "${component.id}" (${source$1})`;
			if (required.has(component.id)) throw new Error(`${message}; it is listed in preloadManifest.requiredTypeIds`);
			warn(message);
			continue;
		}
		const [, entryRecord] = matches[0];
		if (!entryRecord.isDynamicEntry) {
			componentFiles[component.id] = {};
			continue;
		}
		const visited = /* @__PURE__ */ new Set();
		const scripts = /* @__PURE__ */ new Map();
		const styles = /* @__PURE__ */ new Set();
		const visit = (record, isComponentEntry) => {
			if (visited.has(record.file)) return;
			visited.add(record.file);
			scripts.set(record.file, isComponentEntry ? "entry" : "dependency");
			for (const importedKey of record.imports ?? []) {
				const imported = viteManifest[importedKey];
				if (!imported) throw new Error(`Vite manifest record "${record.file}" imports missing record "${importedKey}"`);
				visit(imported, false);
			}
			for (const css of record.css ?? []) styles.add(css);
		};
		visit(entryRecord, true);
		const styleFiles = [...styles];
		const entryFiles = [...scripts].filter(([, role]) => role === "entry").map(([file]) => file).sort();
		const dependencyFiles = [...scripts].filter(([, role]) => role === "dependency").map(([file]) => file).sort();
		for (const file of styleFiles) addResource(file, "style");
		for (const file of [...entryFiles, ...dependencyFiles]) addResource(file, "module");
		componentFiles[component.id] = {
			...styleFiles.length > 0 ? { styles: styleFiles } : {},
			entries: entryFiles,
			...dependencyFiles.length > 0 ? { dependencies: dependencyFiles } : {}
		};
	}
	for (const typeId of required) if (!(typeId in componentFiles)) throw new Error(`Required Page Designer typeId "${typeId}" was not discovered by the static registry scan`);
	const resourceFiles = [...resourceKinds.keys()].sort();
	const resourceIndices = Object.fromEntries(resourceFiles.map((file, index) => [file, index]));
	const toIndices = (files) => files.map((file) => resourceIndices[file]);
	return {
		resources: resourceFiles.map((file) => describeResource(file, resourceKinds.get(file), bundle)),
		components: Object.fromEntries(Object.entries(componentFiles).map(([typeId, files]) => [typeId, {
			...files.styles ? { styles: toIndices(files.styles) } : {},
			...files.entries ? { entries: toIndices(files.entries) } : {},
			...files.dependencies ? { dependencies: toIndices(files.dependencies) } : {}
		}]))
	};
}
function parseViteManifestAsset(bundle) {
	const candidates = Object.values(bundle).filter((output) => output.type === "asset" && /(^|\/)manifest\.json$/.test(output.fileName));
	if (candidates.length !== 1) throw new Error(`Expected exactly one standard Vite manifest asset, found ${candidates.length}`);
	let parsed;
	try {
		parsed = JSON.parse(String(candidates[0].source));
	} catch (error) {
		throw new Error(`Could not parse the standard Vite manifest: ${error.message}`);
	}
	assertViteManifestStructure(parsed);
	return parsed;
}
function validateEmbeddedPageDesignerPreloadManifest(value) {
	if (!value || typeof value !== "object") throw new Error("Page Designer preload manifest is missing or malformed");
	const candidate = value;
	if (!Array.isArray(candidate.resources) || !candidate.components || typeof candidate.components !== "object") throw new Error("Page Designer preload manifest is incomplete");
}

//#endregion
//#region src/plugins/staticRegistry.ts
const DEFAULT_COMPONENT_GROUP = "storefrontnext_base";
/**
* Extracts component ID and group from @Component decorator using ts-morph AST parsing
*/
function extractComponentInfo(decorator) {
	const callExpression = decorator.getCallExpression();
	if (!callExpression) return null;
	const args = callExpression.getArguments();
	if (args.length === 0) return null;
	const firstArg = args[0];
	let baseComponentId;
	if (Node.isStringLiteral(firstArg)) baseComponentId = firstArg.getLiteralValue();
	else if (Node.isNoSubstitutionTemplateLiteral(firstArg)) baseComponentId = firstArg.getText().slice(1, -1);
	else if (Node.isTemplateExpression(firstArg)) throw new Error(`@Component id must be a simple string literal or backtick string without interpolation. Found: ${firstArg.getText()}`);
	else return null;
	let group = DEFAULT_COMPONENT_GROUP;
	if (args.length > 1) {
		const secondArg = args[1];
		if (Node.isObjectLiteralExpression(secondArg)) {
			const groupProperty = secondArg.getProperty("group");
			if (groupProperty && Node.isPropertyAssignment(groupProperty)) {
				const initializer = groupProperty.getInitializer();
				if (initializer && Node.isStringLiteral(initializer)) group = initializer.getLiteralValue();
			}
		}
	}
	return {
		id: `${group}.${baseComponentId}`,
		group
	};
}
/**
* Checks if a source file has a specific named export using ts-morph AST parsing
*/
function hasNamedExport(sourceFile, exportName) {
	if (sourceFile.getFunctions().filter((func) => func.hasExportKeyword() && func.getName() === exportName).length > 0) return true;
	const variableStatements = sourceFile.getVariableStatements().filter((stmt) => stmt.hasExportKeyword());
	for (const stmt of variableStatements) {
		const declarations = stmt.getDeclarations();
		for (const decl of declarations) if (decl.getName() === exportName) return true;
	}
	const exportDeclarations = sourceFile.getExportDeclarations();
	for (const exportDecl of exportDeclarations) {
		const namedExports = exportDecl.getNamedExports();
		for (const namedExport of namedExports) {
			const localName = namedExport.getName();
			const aliasName = namedExport.getAliasNode()?.getText();
			if (localName === exportName || aliasName === exportName) return true;
		}
	}
	return false;
}
/**
* Checks if a source file has a fallback export (including default exports with 'fallback' in name)
*/
function hasFallbackExport(sourceFile) {
	if (hasNamedExport(sourceFile, "fallback")) return true;
	const functions = sourceFile.getFunctions().filter((func) => func.hasExportKeyword() && func.hasDefaultKeyword());
	for (const func of functions) {
		const name = func.getName();
		if (name && name.toLowerCase().includes("fallback")) return true;
	}
	return false;
}
/**
* Scans all files in the component directory for @Component decorators and extracts metadata using ts-morph
*/
async function scanComponents(project, projectRoot, componentPath, registryPath) {
	const componentFiles = await glob(`${componentPath}/**/*.{ts,tsx}`, {
		cwd: projectRoot,
		absolute: true
	});
	logger.debug(`🔍 Scanning ${componentFiles.length} files in ${componentPath}...`);
	const components = [];
	const registryDir = dirname$1(resolve$1(projectRoot, registryPath));
	for (const filePath of componentFiles) try {
		const content = readFileSync$1(filePath, "utf-8");
		const sourceFile = project.createSourceFile(filePath, content, { overwrite: true });
		const classes = sourceFile.getClasses();
		for (const classDeclaration of classes) {
			const decorators = classDeclaration.getDecorators();
			for (const decorator of decorators) if (decorator.getName() === "Component") {
				const componentInfo = extractComponentInfo(decorator);
				if (componentInfo) {
					let relativePath = relative$1(registryDir, filePath).replace(/\\/g, "/").replace(/\.(ts|tsx)$/, "");
					if (!relativePath.startsWith(".")) relativePath = `./${relativePath}`;
					const hasLoaderExport = hasNamedExport(sourceFile, "loader");
					const hasClientLoaderExport = hasNamedExport(sourceFile, "clientLoader");
					const hasFallback = hasFallbackExport(sourceFile);
					components.push({
						id: componentInfo.id,
						filePath,
						relativePath,
						hasLoader: hasLoaderExport,
						hasClientLoader: hasClientLoaderExport,
						hasFallback
					});
					const exports = [];
					if (hasLoaderExport) exports.push("loader");
					if (hasClientLoaderExport) exports.push("clientLoader");
					if (hasFallback) exports.push("fallback");
					const exportsText = exports.length > 0 ? ` (with ${exports.join(", ")})` : "";
					logger.debug(`  ✅ Found component: ${componentInfo.id} → ${relativePath}${exportsText}`);
				}
			}
		}
	} catch (error) {
		logger.warn(`⚠️  Could not process ${filePath}: ${error.message}`);
	}
	return components;
}
/**
* Generates the initializeRegistry function code
*/
function generateRegistryCode(components, registryIdentifier = "registry") {
	const sorted = [...components].sort((a, b) => a.id.localeCompare(b.id) || a.relativePath.localeCompare(b.relativePath));
	if (sorted.length === 0) return `
/**
 * Initialize the static component registry.
 * This function is auto-generated by the staticRegistry Vite plugin.
 *
 * DO NOT EDIT THIS FUNCTION MANUALLY - it will be overwritten on next build.
 */
export function initializeRegistry(targetRegistry = ${registryIdentifier}): void {
    // No components found with @Component decorators
}
`;
	const importers = sorted.map(({ relativePath }) => `    () => import('${relativePath}'),`).join("\n");
	const registrations = sorted.map(({ id, hasLoader, hasClientLoader, hasFallback }, index) => {
		if (hasLoader || hasClientLoader || hasFallback) {
			const metadata = [];
			if (hasLoader) metadata.push(`loader: 'loader'`);
			if (hasClientLoader) metadata.push(`clientLoader: 'clientLoader'`);
			if (hasFallback) metadata.push(`fallback: 'fallback'`);
			return `    targetRegistry.registerImporter('${id}', staticRegistryImporters[${index}], { ${metadata.join(", ")} });`;
		} else return `    targetRegistry.registerImporter('${id}', staticRegistryImporters[${index}]);`;
	}).join("\n");
	return `
const staticRegistryImporters = [
${importers}
] as const;

/**
 * Initialize the static component registry.
 * This function is auto-generated by the staticRegistry Vite plugin.
 *
 * DO NOT EDIT THIS FUNCTION MANUALLY - it will be overwritten on next build.
 *
 * Components registered: ${sorted.map((c) => c.id).join(", ")}
 */
export function initializeRegistry(targetRegistry = ${registryIdentifier}): void {
${registrations}
}
`;
}
/**
* Updates the registry.ts file with the generated code
*/
function updateRegistryFile(registryFilePath, generatedCode) {
	let existingContent;
	if (!existsSync$1(registryFilePath)) {
		logger.debug("📝 Creating new registry file...");
		const basicRegistryContent = `import { ComponentRegistry } from '@/lib/component-registry';

// Create the component registry instance
export const registry = new ComponentRegistry();

// STATIC_REGISTRY_START
// Generated content will be inserted here by the static registry plugin
// STATIC_REGISTRY_END
`;
		writeFileSync$1(registryFilePath, basicRegistryContent, "utf-8");
		existingContent = basicRegistryContent;
	} else try {
		existingContent = readFileSync$1(registryFilePath, "utf-8");
	} catch (error) {
		throw new Error(`Failed to read registry file: ${error.message}`);
	}
	const startMarker = "// STATIC_REGISTRY_START";
	const endMarker = "// STATIC_REGISTRY_END";
	const startIndex = existingContent.indexOf(startMarker);
	const endIndex = existingContent.indexOf(endMarker);
	if (startIndex === -1 || endIndex === -1) throw new Error(`Registry file ${registryFilePath} is missing static registry markers. Please add "${startMarker}" and "${endMarker}" markers to define the generated content area.`);
	const updatedContent = formatWithProjectBiome(`${existingContent.slice(0, startIndex + 24)}\n${generatedCode}\n${existingContent.slice(endIndex)}`, registryFilePath);
	if (updatedContent === existingContent) {
		logger.debug(`⏭️  Registry unchanged, skipping write: ${registryFilePath}`);
		return false;
	}
	try {
		writeFileSync$1(registryFilePath, updatedContent, "utf-8");
		logger.debug(`💾 Updated registry file: ${registryFilePath}`);
		return true;
	} catch (error) {
		throw new Error(`Failed to write registry file: ${error.message}`);
	}
}
/**
* Vite plugin that generates static component registry based on @Component decorators.
*
* This plugin scans component files for @Component decorators and automatically generates
* a static registry function that pre-registers all components with their import paths.
* This eliminates the need for manual component registration and provides build-time
* optimization for component discovery.
*
* @param config - Configuration options for the plugin
* @returns A Vite plugin that generates static component registrations
*
* @example
* // In vite.config.ts
* export default defineConfig({
*   plugins: [
*     staticRegistryPlugin({
*       componentPath: 'src/components',
*       registryPath: 'src/lib/registry.ts',
*       verbose: true
*     })
*   ]
* })
*/
const staticRegistryPlugin = (config = {}) => {
	const { componentPath = "src/components", registryPath = "src/lib/static-registry.ts", registryIdentifier = "registry", failOnError = true, preloadManifest = false } = config;
	let projectRoot;
	let isProductionBuild = false;
	let components = [];
	let embeddedManifest;
	let intermediateManifestPath;
	const normalizedPreloadConfig = preloadManifest ? normalizePageDesignerPreloadManifestConfig(preloadManifest) : void 0;
	const runRegistryGeneration = async () => {
		logger.debug("🚀 Starting static registry generation...");
		components = await scanComponents(new Project({ compilerOptions: {
			target: ts.ScriptTarget.Latest,
			module: ts.ModuleKind.ESNext,
			jsx: ts.JsxEmit.ReactJSX,
			allowJs: true,
			skipLibCheck: true,
			noEmit: true
		} }), projectRoot, componentPath, registryPath);
		logger.debug(`📦 Found ${components.length} components with @Component decorators`);
		const generatedCode = generateRegistryCode(components, registryIdentifier);
		const registryFilePath = resolve$1(projectRoot, registryPath);
		const changed = updateRegistryFile(registryFilePath, generatedCode);
		logger.debug("✅ Static registry generation complete!");
		return {
			registryFilePath,
			changed
		};
	};
	return {
		name: "storefrontnext:static-registry",
		config(_userConfig, env) {
			isProductionBuild = env.command === "build" && env.mode === "production";
		},
		configEnvironment(name) {
			if (normalizedPreloadConfig && name === "client") return { build: { manifest: true } };
		},
		configResolved(resolvedConfig) {
			projectRoot = resolvedConfig.root;
		},
		resolveId(id) {
			if (normalizedPreloadConfig && id === PAGE_DESIGNER_PRELOAD_MANIFEST_ID) return RESOLVED_PAGE_DESIGNER_PRELOAD_MANIFEST_ID;
		},
		load(id) {
			if (!normalizedPreloadConfig || id !== RESOLVED_PAGE_DESIGNER_PRELOAD_MANIFEST_ID) return;
			if (!isProductionBuild) return `export default ${JSON.stringify(createEmptyPageDesignerPreloadManifest())};`;
			if (this.environment?.name === "client") return `export default ${JSON.stringify(createEmptyPageDesignerPreloadManifest())};`;
			validateEmbeddedPageDesignerPreloadManifest(embeddedManifest);
			return `export default ${JSON.stringify(embeddedManifest)};`;
		},
		async buildStart() {
			try {
				await runRegistryGeneration();
			} catch (error) {
				logger.error(`❌ Static registry generation failed: ${error.message}`);
				if (failOnError) throw error;
				logger.warn("⚠️  Continuing build without static registry...");
			}
		},
		writeBundle(options, bundle) {
			if (!normalizedPreloadConfig) return;
			if (this.environment?.name !== "client") return;
			const viteManifest = parseViteManifestAsset(bundle);
			embeddedManifest = buildPageDesignerPreloadManifest(components, viteManifest, bundle, projectRoot, normalizedPreloadConfig, (message) => this.warn(message));
			validateEmbeddedPageDesignerPreloadManifest(embeddedManifest);
			intermediateManifestPath = resolve$1(options.dir ?? resolve$1(projectRoot, "dist"), normalizedPreloadConfig.path);
			mkdirSync$1(dirname$1(intermediateManifestPath), { recursive: true });
			writeFileSync$1(intermediateManifestPath, `${JSON.stringify(embeddedManifest, null, 2)}\n`, "utf8");
		},
		buildApp: normalizedPreloadConfig ? {
			order: "post",
			handler() {
				if (intermediateManifestPath && existsSync$1(intermediateManifestPath)) unlinkSync(intermediateManifestPath);
				return Promise.resolve();
			}
		} : void 0,
		async handleHotUpdate({ file, server }) {
			const normalizedComponentPath = componentPath.replace(/\\/g, "/");
			const normalizedFile = file.replace(/\\/g, "/");
			if (normalizedFile.includes(`/${normalizedComponentPath}/`) && (normalizedFile.endsWith(".ts") || normalizedFile.endsWith(".tsx"))) {
				logger.debug(`🔄 Component file changed: ${file}, regenerating registry...`);
				try {
					const { registryFilePath, changed } = await runRegistryGeneration();
					if (changed) {
						const registryModule = server.moduleGraph.getModuleById(registryFilePath);
						if (registryModule) await server.reloadModule(registryModule);
						logger.debug("✅ Registry regenerated successfully!");
					} else logger.debug("⏭️  Registry unchanged, skipping reload");
				} catch (error) {
					logger.error(`❌ Failed to regenerate registry: ${error.message}`);
				}
				return [];
			}
		}
	};
};

//#endregion
//#region src/server/ts-import.ts
/**
* Parse TypeScript paths from tsconfig.json and convert to jiti alias format.
*
* @param tsconfigPath - Path to tsconfig.json
* @param projectDirectory - Project root directory for resolving relative paths
* @returns Record of alias mappings for jiti
*
* @example
* // tsconfig.json: { "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }
* // Returns: { "@/": "/absolute/path/to/src/" }
*/
function parseTsconfigPaths(tsconfigPath, projectDirectory) {
	const alias = {};
	if (!existsSync(tsconfigPath)) return alias;
	try {
		const tsconfigContent = readFileSync(tsconfigPath, "utf-8");
		const tsconfig = JSON.parse(tsconfigContent);
		const paths = tsconfig.compilerOptions?.paths;
		const baseUrl = tsconfig.compilerOptions?.baseUrl || ".";
		if (paths) {
			for (const [key, values] of Object.entries(paths)) if (values && values.length > 0) {
				const aliasKey = key.replace(/\/\*$/, "/");
				alias[aliasKey] = resolve(projectDirectory, baseUrl, values[0].replace(/\/\*$/, "/").replace(/^\.\//, ""));
			}
		}
	} catch {}
	const sortedAlias = {};
	Object.keys(alias).sort((a, b) => b.length - a.length).forEach((key) => {
		sortedAlias[key] = alias[key];
	});
	return sortedAlias;
}
/**
* Import a TypeScript file using jiti with proper path alias resolution.
* This is a cross-platform alternative to tsx that works on Windows.
*
* @param filePath - Absolute path to the TypeScript file to import
* @param options - Import options including project directory
* @returns The imported module
*/
async function importTypescript(filePath, options) {
	const { projectDirectory, tsconfigPath = resolve(projectDirectory, "tsconfig.json") } = options;
	const { createJiti } = await import("jiti");
	const alias = parseTsconfigPaths(tsconfigPath, projectDirectory);
	return importWithExtensionStates(createJiti(import.meta.url, {
		fsCache: false,
		interopDefault: true,
		alias
	}), filePath, projectDirectory);
}

//#endregion
//#region src/plugins/configLoader.ts
/**
* Load the engagement config from config.server.ts
*/
async function loadEngagementConfig(projectRoot, configPath) {
	const absoluteConfigPath = resolve$1(projectRoot, configPath);
	try {
		const config = (await importTypescript(absoluteConfigPath, { projectDirectory: projectRoot })).default;
		logger.debug(`📄 Loaded config from ${configPath}`);
		const engagement = config?.app?.engagement;
		if (!engagement) {
			logger.debug(`⚠️  No engagement config found in ${configPath}`);
			return null;
		}
		return engagement;
	} catch (error) {
		logger.warn(`⚠️  Could not load config from ${configPath}: ${error.message}`);
		return null;
	}
}

//#endregion
//#region src/plugins/eventInstrumentationValidator.ts
/**
* Extract all trackEvent calls from source files and return the event types found
*/
async function scanForInstrumentedEvents(projectRoot, scanPaths) {
	const instrumentedEvents = /* @__PURE__ */ new Set();
	const trackEventPattern = /trackEvent\s*\(\s*(?:[^,'"]+,\s*){3,}['"]([^'"]+)['"]/g;
	const sendViewPagePattern = /sendViewPageEvent\s*\(/g;
	const createEventPattern = /createEvent\s*\(\s*['"]([^'"]+)['"]/g;
	for (const scanPath of scanPaths) {
		const files = await glob(join$1(resolve$1(projectRoot, scanPath), "**/*.{ts,tsx}"), { ignore: [
			"**/*.test.ts",
			"**/*.test.tsx",
			"**/*.spec.ts",
			"**/*.spec.tsx",
			"**/node_modules/**"
		] });
		logger.debug(`📂 Scanning ${files.length} files in ${scanPath}...`);
		for (const file of files) try {
			const content = readFileSync$1(file, "utf-8");
			let match;
			while ((match = trackEventPattern.exec(content)) !== null) {
				const eventType = match[1];
				instrumentedEvents.add(eventType);
				logger.debug(`  ✓ Found trackEvent('${eventType}') in ${file}`);
			}
			if (sendViewPagePattern.test(content)) {
				instrumentedEvents.add("view_page");
				logger.debug(`  ✓ Found sendViewPageEvent() in ${file}`);
			}
			while ((match = createEventPattern.exec(content)) !== null) {
				const eventType = match[1];
				instrumentedEvents.add(eventType);
				logger.debug(`  ✓ Found createEvent('${eventType}') in ${file}`);
			}
			trackEventPattern.lastIndex = 0;
			sendViewPagePattern.lastIndex = 0;
			createEventPattern.lastIndex = 0;
		} catch (error) {
			logger.warn(`⚠️  Could not read ${file}: ${error.message}`);
		}
	}
	return instrumentedEvents;
}
/**
* Extract enabled event toggles per adapter
* Dynamically iterates over all keys in eventToggles - supports custom event types
*/
function extractEnabledEvents(engagement) {
	const adapterEvents = /* @__PURE__ */ new Map();
	if (!engagement.adapters) return adapterEvents;
	for (const [adapterName, adapterConfig] of Object.entries(engagement.adapters)) {
		if (!adapterConfig.enabled) continue;
		const enabledEvents = /* @__PURE__ */ new Set();
		if (adapterConfig.eventToggles) {
			for (const [eventType, isEnabled] of Object.entries(adapterConfig.eventToggles)) if (isEnabled === true) enabledEvents.add(eventType);
		}
		if (enabledEvents.size > 0) adapterEvents.set(adapterName, enabledEvents);
	}
	return adapterEvents;
}
/**
* Vite plugin that validates event instrumentation at build time.
*
* This plugin scans source files for trackEvent() calls and validates that
* all enabled event toggles in config.server.ts have corresponding instrumentation.
*
* @param config - Configuration options for the plugin
* @returns A Vite plugin that validates event instrumentation
*
* @example
* // In vite.config.ts
* export default defineConfig({
*   plugins: [
*     eventInstrumentationValidatorPlugin({
*       configPath: 'config.server.ts',
*       scanPaths: ['src'],
*       verbose: true
*     })
*   ]
* })
*/
const eventInstrumentationValidatorPlugin = (config = {}) => {
	const { configPath = "config.server.ts", scanPaths = ["src"], failOnMissing = false } = config;
	let resolvedConfig;
	return {
		name: "storefrontnext:event-instrumentation-validator",
		apply: "build",
		configResolved(viteConfig) {
			resolvedConfig = viteConfig;
		},
		async buildStart() {
			const projectRoot = resolvedConfig.root;
			logger.debug("🔍 Validating event instrumentation...");
			const engagement = await loadEngagementConfig(projectRoot, configPath);
			if (!engagement) {
				logger.debug("ℹ️  Skipping validation - no engagement config found");
				return;
			}
			const adapterEvents = extractEnabledEvents(engagement);
			if (adapterEvents.size === 0) {
				logger.debug("ℹ️  No enabled adapters with event toggles found");
				return;
			}
			const instrumentedEvents = await scanForInstrumentedEvents(projectRoot, scanPaths);
			logger.debug(`🔎 Found ${instrumentedEvents.size} instrumented event types: ${[...instrumentedEvents].join(", ")}`);
			const missingInstrumentation = [];
			for (const [adapterName, enabledEvents] of adapterEvents) for (const eventType of enabledEvents) if (!instrumentedEvents.has(eventType)) missingInstrumentation.push({
				adapter: adapterName,
				event: eventType
			});
			if (missingInstrumentation.length === 0) {
				logger.debug("✅ All enabled events are instrumented");
				return;
			}
			for (const { adapter, event } of missingInstrumentation) logger.warn(`⚠️  ${adapter}.${event} is enabled but '${event}' is never instrumented`);
			if (failOnMissing) throw new Error(`[event-instrumentation] ${missingInstrumentation.length} event(s) are enabled but not instrumented. Either add instrumentation or disable the event toggles in config.server.ts.`);
		}
	};
};

//#endregion
//#region src/plugins/buildMiddlewareRegistry.ts
/** Source filename for the middleware registry (project source). */
const MIDDLEWARE_REGISTRY_SOURCE_FILE = "middleware-registry.ts";
/** Subdirectory under build output where the compiled registry is written (must match server/index.ts expectations). */
const SERVER_OUT_SUBDIR = "server";
/**
* Vite plugin that builds the middleware registry file for production.
*
* This plugin reads the template's middleware registry from the app's server directory
* (e.g. `src/server/middleware-registry.ts` when appDirectory is `./src`) and compiles it
* into the build output's server directory so the production server (Managed Runtime)
* can load the custom Express middlewares.
*
* Compilation uses tsdown (single TypeScript file → ESM) instead of a full Vite build.
* Paths are derived from the React Router plugin context (appDirectory, buildDirectory)
* when available; there are no env vars for these paths in this package.
*
* If the middleware registry file does not exist, the plugin silently skips the build step.
*
* @returns {Plugin} A Vite plugin that compiles the middleware registry for production
*
* @example
* // In vite.config.ts
* export default defineConfig({
*   plugins: [
*     buildMiddlewareRegistryPlugin()
*   ]
* })
*/
const buildMiddlewareRegistryPlugin = () => {
	let resolvedConfig;
	let buildDirectory;
	/** App source directory (e.g. 'src' or './src') from React Router config. */
	let appDirectory;
	return {
		name: "storefront-next:build-middleware-registry",
		apply: "build",
		configResolved(config) {
			resolvedConfig = config;
			const rr = config.__reactRouterPluginContext?.reactRouterConfig ?? {};
			buildDirectory = rr.buildDirectory ?? resolve$1(config.root, "build");
			appDirectory = rr.appDirectory ?? "src";
		},
		buildApp: {
			order: "post",
			handler: async () => {
				const projectRoot = resolvedConfig.root;
				const middlewareRegistryPath = resolve$1(projectRoot, appDirectory, SERVER_OUT_SUBDIR, MIDDLEWARE_REGISTRY_SOURCE_FILE);
				if (!existsSync$1(middlewareRegistryPath)) return;
				const { build } = await import("tsdown");
				const serverOutDir = resolve$1(projectRoot, buildDirectory, SERVER_OUT_SUBDIR);
				await build({
					cwd: projectRoot,
					entry: { [MIDDLEWARE_REGISTRY_SOURCE_FILE.replace(/\.ts$/, "")]: middlewareRegistryPath },
					outDir: serverOutDir,
					format: ["esm"],
					platform: "node",
					outExtensions: () => ({
						js: ".mjs",
						dts: ".d.ts"
					}),
					dts: false,
					clean: false,
					hash: false,
					noExternal: [/.*/],
					external: [/^node:/]
				});
			}
		}
	};
};

//#endregion
//#region src/plugins/platformEntry.ts
/**
* File extensions to search when detecting ejected entry files.
* Matches React Router's `entryExts` in its findEntry function.
*/
const ENTRY_EXTENSIONS = [
	".js",
	".jsx",
	".ts",
	".tsx",
	".mjs",
	".mts"
];
/**
* Query parameter appended to imports of ejected entry files within the
* generated composition code. This creates a distinct module ID so Vite
* treats it as a separate module from the one we intercept in `load`,
* breaking what would otherwise be a circular import.
*
* Vite natively handles query parameters on file imports — it strips the
* query for filesystem access but keeps it in the module ID for deduplication.
*/
const PASSTHROUGH_QUERY = "?platform-passthrough";
/**
* Finds a user-ejected entry file in the app directory.
* Returns the absolute path if found, undefined otherwise.
*/
function findUserEntry(appDirectory, basename$2) {
	for (const ext of ENTRY_EXTENSIONS) {
		const filePath = path.resolve(appDirectory, basename$2 + ext);
		if (fs$1.existsSync(filePath)) return filePath;
	}
}
/**
* Generates the virtual module code for the composed server entry.
*
* The generated module imports the app's entry (user-ejected or SDK default),
* passes it through composeServerEntry(), and re-exports all ServerEntryModule
* fields. This ensures platform features are always applied.
*
* For a runtime other than `mrt`, the module also registers that runtime's descriptor at module
* evaluation. ES imports are hoisted, so the app entry's module graph is evaluated first: capability
* checks must run at request time, never at import time.
*/
function generateServerEntryCode(appEntryImportPath, runtime) {
	const importPath = JSON.stringify(toPosixPath(appEntryImportPath));
	const registersRuntime = runtime !== void 0 && runtime !== Runtime.MRT;
	return `
${registersRuntime ? "import { registerRuntime } from '@salesforce/storefront-next-runtime/runtime';\n" : ""}import * as _app from ${importPath};
import { composeServerEntry } from '@salesforce/storefront-next-dev/entry/server';

${registersRuntime ? `registerRuntime(${JSON.stringify(runtime)});\n\n` : ""}const _composed = composeServerEntry(_app);

// Forward all named exports from the app entry so that any future
// React Router exports are passed through without requiring a plugin update.
// Explicit exports below take precedence over star re-exports per ESM spec.
export * from ${importPath};

// Override with composed versions for exports the platform layer enhances.
export default _composed.default;
export const handleDataRequest = _composed.handleDataRequest;
export const handleError = _composed.handleError;
export const instrumentations = _composed.instrumentations;
export const streamTimeout = _composed.streamTimeout;
`.trim();
}
/**
* Generates the virtual module code for the composed client entry.
*
* Imports the platform client setup as a side-effect (runs before the app entry),
* then re-exports everything from the app's client entry.
*/
function generateClientEntryCode(appEntryImportPath) {
	return `
import '@salesforce/storefront-next-dev/entry/client';
export * from ${JSON.stringify(toPosixPath(appEntryImportPath))};
`.trim();
}
/**
* Vite plugin that composes platform-level features into React Router entry files.
*
* This plugin uses the `load` hook to replace entry file contents with generated
* composition code, while preserving the original file path as the module ID.
* This is critical because React Router's post-build manifest lookup uses the
* original entry file paths to find built chunks — changing the module ID (via
* `resolveId`) would break that lookup.
*
* The plugin supports two modes:
* - **Non-ejected:** No entry files in the app directory. The generated code
*   imports the SDK / RR default entry (overridable via
*   {@link PlatformEntryPluginOptions.defaultServerEntry}).
* - **Ejected:** Customer has created their own entry file(s). The generated code
*   imports the customer's file (with a `?platform-passthrough` query to avoid
*   circular imports) and wraps it with the platform layer.
*
* In both cases, the platform composition layer is always present. New platform
* features ship via `npm update` by modifying the composition functions, without
* changes to the plugin or customer code.
*/
function platformEntryPlugin(options = {}) {
	let isTestMode$1 = false;
	let serverEntryFilePath;
	let clientEntryFilePath;
	let appDirectory;
	let userServerEntryPath;
	let userClientEntryPath;
	return {
		name: "storefront-next:platform-entry",
		enforce: "pre",
		config(_config, { mode }) {
			isTestMode$1 = mode === "test";
		},
		configResolved(config) {
			if (isTestMode$1) return;
			const ctx = config.__reactRouterPluginContext;
			if (!ctx) return;
			appDirectory = ctx.reactRouterConfig.appDirectory;
			serverEntryFilePath = ctx.entryServerFilePath;
			clientEntryFilePath = ctx.entryClientFilePath;
			userServerEntryPath = findUserEntry(appDirectory, "entry.server");
			userClientEntryPath = findUserEntry(appDirectory, "entry.client");
		},
		load(id) {
			if (isTestMode$1 || !serverEntryFilePath || !clientEntryFilePath || !appDirectory) return null;
			if (id.includes(PASSTHROUGH_QUERY)) return null;
			const idWithoutQuery = id.split("?")[0];
			if (path.normalize(idWithoutQuery) === path.normalize(serverEntryFilePath)) return generateServerEntryCode((userServerEntryPath ?? options.defaultServerEntry ?? serverEntryFilePath) + PASSTHROUGH_QUERY, options.runtime);
			if (path.normalize(idWithoutQuery) === path.normalize(clientEntryFilePath)) return generateClientEntryCode(userClientEntryPath ? userClientEntryPath + PASSTHROUGH_QUERY : clientEntryFilePath + PASSTHROUGH_QUERY);
			return null;
		},
		configureServer(server) {
			if (isTestMode$1 || !appDirectory) return;
			const appDir = appDirectory;
			const watcher = server.watcher;
			const checkEntryChange = (filePath) => {
				const relative$2 = path.relative(appDir, filePath);
				const basename$2 = path.basename(relative$2, path.extname(relative$2));
				if (path.dirname(relative$2) !== "." || basename$2 !== "entry.server" && basename$2 !== "entry.client") return;
				const ext = path.extname(relative$2);
				if (!ENTRY_EXTENSIONS.includes(ext)) return;
				const nowHasServer = findUserEntry(appDir, "entry.server") !== void 0;
				const nowHasClient = findUserEntry(appDir, "entry.client") !== void 0;
				if (nowHasServer !== (userServerEntryPath !== void 0) || nowHasClient !== (userClientEntryPath !== void 0)) server.restart();
			};
			watcher.on("add", checkEntryChange);
			watcher.on("unlink", checkEntryChange);
		}
	};
}

//#endregion
//#region src/plugins/integrations.ts
/**
* Applies the Vite config contributed by the project's integrations (`runtime.integrations`).
* `config.server.ts` is only loaded when an integration's trigger variables are set.
*/
const integrationsPlugin = () => ({
	name: "storefront-next:integrations",
	async config(config, env) {
		if (!integrationsMayConfigureVite(process.env)) return;
		const runtime = await loadRuntimeConfig(config.root ?? process.cwd());
		let contributed = {};
		for (const integration of resolveIntegrations(runtime?.integrations)) {
			const next = integration.configureVite?.(config, env);
			if (next) contributed = mergeConfig(contributed, next);
		}
		return contributed;
	}
});

//#endregion
//#region src/plugins/componentLoaders.ts
const traverse = traverseModule.default || traverseModule;
const generate$1 = generate.default || generate;
/**
* Names of exports to strip per environment.
*
* - `loader` is server-only → strip from the **client** build
* - `clientLoader` is client-only → strip from the **server** build
*/
const STRIP_FROM_CLIENT = ["loader"];
const STRIP_FROM_SERVER = ["clientLoader"];
/**
* Determines which export names should be stripped for a given Vite environment.
*/
function getExportsToStrip(environmentName) {
	if (environmentName === "client") return STRIP_FROM_CLIENT;
	if (environmentName === "ssr") return STRIP_FROM_SERVER;
	return [];
}
/**
* Returns `true` when the source code contains at least one of the given export names as a quick pre-check before
* running the full AST transform.
*/
function hasExportCandidate(code, names) {
	return names.some((name) => code.includes(name));
}
/**
* Checks whether the AST contains at least one class declaration decorated with `@Component(…)`.
*/
function hasComponentDecorator(ast) {
	let found = false;
	traverse(ast, { ClassDeclaration(path$2) {
		const decorators = path$2.node.decorators;
		if (!decorators) return;
		for (const decorator of decorators) if (decorator.expression.type === "CallExpression" && isIdentifier(decorator.expression.callee) && decorator.expression.callee.name === "Component") {
			found = true;
			path$2.stop();
			return;
		}
	} });
	return found;
}
/**
* Strips the specified named exports from the given source code using a
* Babel AST transform.
*
* The transform handles the following patterns:
*
* 1. `export const loader = …;`
* 2. `export function loader(…) {…}`
* 3. `export class Loader {…}`
* 4. `export { loader }` / `export { foo as loader }`
* 5. `export { loader } from './loaders'`
*
* Destructured exports (`export const { loader } = …` or
* `export const [loader] = …`) cannot be safely removed and will
* throw an error if encountered (matching React Router behaviour).
*
* After removing an export, the transform also:
* - Removes top-level property assignments to the stripped export
*   (e.g. `clientLoader.hydrate = true`)
* - Removes any import declarations that become unused as a result
*
* @see {@link https://github.com/remix-run/react-router/blob/main/packages/react-router-dev/vite/remove-exports.ts React Router remove-exports}
* @returns The transformed source code, or `null` if nothing was changed.
*/
function stripExports(code, exportsToStrip, preParsedAst) {
	const ast = preParsedAst ?? parse(code, {
		sourceType: "module",
		plugins: [
			"typescript",
			"jsx",
			"decorators"
		]
	});
	let changed = false;
	const previouslyReferencedIdentifiers = findReferencedIdentifiers(ast);
	const removedExportLocalNames = /* @__PURE__ */ new Set();
	traverse(ast, { ExportNamedDeclaration(path$2) {
		const { declaration, specifiers } = path$2.node;
		if (declaration && isVariableDeclaration(declaration)) {
			const remaining = declaration.declarations.filter((decl) => {
				if (isIdentifier(decl.id) && exportsToStrip.includes(decl.id.name)) {
					removedExportLocalNames.add(decl.id.name);
					return false;
				}
				if (isArrayPattern(decl.id) || isObjectPattern(decl.id)) validateDestructuredExports(decl.id, exportsToStrip);
				return true;
			});
			if (remaining.length < declaration.declarations.length) {
				changed = true;
				if (remaining.length === 0) {
					removeLeadingEslintDisableComment(path$2);
					path$2.remove();
				} else declaration.declarations = remaining;
			}
			return;
		}
		if (declaration && isFunctionDeclaration(declaration)) {
			if (declaration.id && exportsToStrip.includes(declaration.id.name)) {
				changed = true;
				removedExportLocalNames.add(declaration.id.name);
				removeLeadingEslintDisableComment(path$2);
				path$2.remove();
				return;
			}
		}
		if (declaration && isClassDeclaration(declaration)) {
			if (declaration.id && exportsToStrip.includes(declaration.id.name)) {
				changed = true;
				removedExportLocalNames.add(declaration.id.name);
				removeLeadingEslintDisableComment(path$2);
				path$2.remove();
				return;
			}
		}
		if (specifiers.length > 0) {
			const remaining = specifiers.filter((spec) => {
				if (isExportSpecifier(spec)) {
					const exportedName = isIdentifier(spec.exported) ? spec.exported.name : spec.exported.value;
					if (exportsToStrip.includes(exportedName)) {
						removedExportLocalNames.add(spec.local.name);
						return false;
					}
				}
				return true;
			});
			if (remaining.length < specifiers.length) {
				changed = true;
				if (remaining.length === 0) {
					removeLeadingEslintDisableComment(path$2);
					path$2.remove();
				} else path$2.node.specifiers = remaining;
			}
		}
	} });
	if (changed) traverse(ast, { ExpressionStatement(path$2) {
		if (!path$2.parentPath?.isProgram()) return;
		if (path$2.node.expression.type === "AssignmentExpression") {
			const left = path$2.node.expression.left;
			if (isMemberExpression(left) && isIdentifier(left.object) && (exportsToStrip.includes(left.object.name) || removedExportLocalNames.has(left.object.name))) {
				removeLeadingEslintDisableComment(path$2);
				path$2.remove();
			}
		}
	} });
	if (changed) deadCodeElimination(ast, previouslyReferencedIdentifiers);
	if (!changed) return null;
	return generate$1(ast, { retainLines: true }, code).code;
}
/**
* Validates that no destructured export patterns contain names that should
* be stripped. Destructured exports cannot be safely removed, so we throw
* an error instead (matching React Router behaviour).
*/
function validateDestructuredExports(id, exportsToStrip) {
	if (isArrayPattern(id)) for (const element of id.elements) {
		if (!element) continue;
		if (isIdentifier(element) && exportsToStrip.includes(element.name)) throw new Error(`Cannot remove destructured export "${element.name}"`);
		if (isRestElement(element) && isIdentifier(element.argument) && exportsToStrip.includes(element.argument.name)) throw new Error(`Cannot remove destructured export "${element.argument.name}"`);
		if (isArrayPattern(element) || isObjectPattern(element)) validateDestructuredExports(element, exportsToStrip);
	}
	if (isObjectPattern(id)) for (const property of id.properties) {
		if (!property) continue;
		if (isObjectProperty(property) && isIdentifier(property.key)) {
			if (isIdentifier(property.value) && exportsToStrip.includes(property.value.name)) throw new Error(`Cannot remove destructured export "${property.value.name}"`);
			if (isArrayPattern(property.value) || isObjectPattern(property.value)) validateDestructuredExports(property.value, exportsToStrip);
		}
		if (isRestElement(property) && isIdentifier(property.argument) && exportsToStrip.includes(property.argument.name)) throw new Error(`Cannot remove destructured export "${property.argument.name}"`);
	}
}
/**
* Removes a leading `// eslint-disable-next-line …` comment that sits on
* the line immediately before the given path.
*/
function removeLeadingEslintDisableComment(path$2) {
	const leadingComments = path$2.node.leadingComments;
	if (!leadingComments || leadingComments.length === 0) return;
	const last = leadingComments[leadingComments.length - 1];
	if (last.type === "CommentLine" && last.value.includes("eslint-disable")) leadingComments.pop();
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
function componentLoadersPlugin(config = {}) {
	const { componentPath = "src/components" } = config;
	let isTestMode$1 = false;
	return {
		name: "storefrontnext:component-loaders",
		enforce: "pre",
		configResolved(resolvedConfig) {
			isTestMode$1 = resolvedConfig.mode === "test";
		},
		transform(code, id) {
			if (isTestMode$1) return null;
			if (!id.includes(componentPath)) return null;
			if (!/\.[mc]?[jt]sx?$/.test(id)) return null;
			if (/\.(test|spec|stories)\.[jt]sx?$/.test(id)) return null;
			const environmentName = this.environment?.name;
			if (!environmentName) return null;
			const exportsToStrip = getExportsToStrip(environmentName);
			if (exportsToStrip.length === 0) return null;
			if (!hasExportCandidate(code, exportsToStrip)) return null;
			const ast = parse(code, {
				sourceType: "module",
				plugins: [
					"typescript",
					"jsx",
					"decorators"
				]
			});
			if (!hasComponentDecorator(ast)) return null;
			const transformed = stripExports(code, exportsToStrip, ast);
			if (!transformed) return null;
			return {
				code: transformed,
				map: null
			};
		}
	};
}

//#endregion
//#region src/plugins/ssrSourcemapFix.ts
const INLINE_SOURCEMAP_PREFIX = "//# sourceMappingURL=data:application/json;base64,";
/**
* Vite plugin that fixes SSR sourcemap `sources` to use full module paths
* instead of bare basenames.
*
* **Problem:** When the React Router `v8_viteEnvironmentApi` future flag is
* enabled, SSR modules are evaluated by Vite's Environment API module runner.
* Vite's `ssrTransform` generates inline sourcemaps with
* `sources: [path.basename(url)]` (e.g., `"search.tsx"` or `"index.tsx"`).
* V8's debugger cannot resolve bare basenames back to files on disk, so
* Chrome DevTools (via `--inspect`) displays the wrong source file content
* when pausing at breakpoints — even for files with unique names.
*
* **Why `fetchModule`:** A Vite transform plugin cannot fix this because
* `ssrTransform` runs *after* the plugin transform pipeline and overwrites
* `map.sources` with `[path.basename(url)]`. The only viable interception
* point is `fetchModule` — the public API method on `DevEnvironment` that
* returns the final transformed code (with inline sourcemaps already embedded)
* to the module runner.
*
* **Removable:** If Vite updates `ssrTransform` to use full paths instead of
* `path.basename()`, this plugin can be deleted with no other changes.
*
* Only active in development mode (`configureServer` does not run in build).
*/
function ssrSourcemapFixPlugin() {
	return {
		name: "storefront-next:ssr-sourcemap-fix",
		configureServer(server) {
			const ssrEnv = server.environments.ssr;
			if (!ssrEnv) return;
			const originalFetchModule = ssrEnv.fetchModule.bind(ssrEnv);
			ssrEnv.fetchModule = async (id, importer, options) => {
				const result = await originalFetchModule(id, importer, options);
				if (!result || "externalize" in result || "cache" in result || !("code" in result)) return result;
				const smIndex = result.code.lastIndexOf(INLINE_SOURCEMAP_PREFIX);
				if (smIndex === -1) return result;
				try {
					const base64Start = smIndex + 50;
					const base64End = result.code.indexOf("\n", base64Start);
					const base64Data = base64End === -1 ? result.code.slice(base64Start).trim() : result.code.slice(base64Start, base64End).trim();
					const mapJson = JSON.parse(Buffer.from(base64Data, "base64").toString("utf-8"));
					if (!mapJson.sources || !Array.isArray(mapJson.sources)) return result;
					const fileId = result.file || result.id;
					if (!fileId) return result;
					if (mapJson.sources.length !== 1) return result;
					const source$1 = mapJson.sources[0];
					if (!source$1 || source$1.includes("/")) return result;
					mapJson.sources = [fileId];
					const patchedBase64 = Buffer.from(JSON.stringify(mapJson)).toString("base64");
					result.code = result.code.slice(0, base64Start) + patchedBase64 + (base64End === -1 ? "" : result.code.slice(base64End));
				} catch {}
				return result;
			};
		}
	};
}

//#endregion
//#region src/plugins/i18n.ts
/**
* Vite plugin that splits locale translation files into per-language chunks.
*
* Wraps any existing `manualChunks` configuration so that locale modules are
* assigned to `locales-{lang}` chunks (e.g., `locales-en-GB`) while all other
* module IDs are delegated to the user's original `manualChunks` function or object.
*
* @param config - Optional configuration for custom locale patterns
* @returns A Vite plugin that configures locale-based code splitting
*/
function i18nPlugin(config) {
	const pattern = config?.localePattern ?? /\/src\/locales\/([^/]+)\//;
	return {
		name: "storefront-next:i18n",
		apply: "build",
		config(viteConfig) {
			const wrapManualChunks = (output) => {
				if (Array.isArray(output)) return;
				const existingManualChunks = output?.manualChunks;
				return function(id, meta) {
					const localeMatch = id.match(pattern);
					if (localeMatch) return `locales-${localeMatch[1]}`;
					if (typeof existingManualChunks === "function") return existingManualChunks.call(this, id, meta);
					if (existingManualChunks && typeof existingManualChunks === "object") {
						for (const [name, ids] of Object.entries(existingManualChunks)) if (ids.includes(id)) return name;
					}
				};
			};
			if (viteConfig.environments?.client) {
				const rootOutput = viteConfig.build?.rollupOptions?.output;
				const clientOutput = viteConfig.environments.client.build?.rollupOptions?.output ?? rootOutput;
				const ssrOutput = viteConfig.environments.ssr?.build?.rollupOptions?.output ?? rootOutput;
				const clientManualChunks = wrapManualChunks(clientOutput);
				const ssrManualChunks = wrapManualChunks(ssrOutput);
				if (!clientManualChunks && !ssrManualChunks) return;
				return { environments: {
					...clientManualChunks && { client: { build: { rollupOptions: { output: {
						...clientOutput,
						manualChunks: clientManualChunks
					} } } } },
					...ssrManualChunks && { ssr: { build: { rollupOptions: { output: {
						...ssrOutput,
						manualChunks: ssrManualChunks
					} } } } }
				} };
			}
			const manualChunks = wrapManualChunks(viteConfig.build?.rollupOptions?.output);
			if (!manualChunks) return;
			return { build: { rollupOptions: { output: {
				...viteConfig.build?.rollupOptions?.output,
				manualChunks
			} } } };
		}
	};
}

//#endregion
//#region src/plugins/baseConfig.ts
/**
* Vite plugin contributing the baseline Vite config required by the
* Storefront Next framework. These settings are uniform across every
* customer project and are not intended to be customized.
*
* Additional framework-level Vite defaults should be added here rather
* than in the template's vite.config.ts or in a new single-purpose plugin.
*
* Current defaults:
* - Client entry chunks omit redundant transitive import statements; React Router
*   preloads the SSR dependency graph and Vite preloads dynamic-import dependencies.
* - `resolve.dedupe`: prevents duplicate React / React Router copies on the
*   client. Duplicate React instances cause hooks to throw "Invalid hook call".
* - `optimizeDeps.include`: forces Vite's dep optimizer to pre-bundle
*   `react-router` and its `/internal/react-server-client` entry so the
*   React Router dev plugin resolves a single shared instance on the client.
*   It also pre-bundles the React-importing entry points of the runtime SDK
*   (`/config`, `/security/react`, `/site-context`, `/design/react/core`,
*   `/routing/app-wrapper`, and `/i18n/client` when its optional peers are installed).
*   Without this, Vite optimizes the
*   app's own React first, then *discovers* these SDK subpaths the first time a
*   component imports them at request time, triggers a dep re-optimization, and
*   forces a full-page reload. During that window the SDK's React hooks
*   (`useConfig` → `useContext`) momentarily resolve against a second, freshly
*   optimized React instance — surfacing as "Invalid hook call" / "Cannot read
*   properties of null (reading 'useContext')" until the reload settles.
*   Including them up front means a single first-pass optimization with one
*   shared React, so no mid-session re-optimize and no transient duplicate.
* - `ssr.noExternal`: forces the SDK through Vite's SSR transform pipeline
*   in dev. The SDK exports module-level singletons (router contexts, etc.)
*   whose object identity is load-bearing — they're used as `Map` keys, so
*   reads and writes must reference the same object. In dev SSR, Vite can
*   externalize a package for some import sites (loaded by Node's native
*   ESM resolver) while transforming it for others (loaded by Vite's SSR
*   transform pipeline), producing two distinct module records for the
*   same file on disk. When that happens, the singletons are constructed
*   twice and the keys no longer match — context lookups silently return
*   the default value. `noExternal` collapses both paths into Vite's
*   transform cache so there is exactly one module record. Production
*   builds inline the SDK into the SSR bundle and are unaffected. We
*   don't blanket-`noExternal` every dependency because most third-party
*   packages are identity-agnostic (two copies work fine) and externalizing
*   keeps dev startup fast — only packages exporting identity-sensitive
*   singletons need this treatment.
*
* @returns {Plugin} A Vite plugin contributing the framework's base config.
*/
const baseConfigPlugin = () => ({
	name: "storefront-next:base-config",
	config({ root }) {
		const projectRequire = createRequire(pathToFileURL$1(resolve(root ?? process.cwd(), "package.json")));
		const hasDependency = (name) => {
			try {
				projectRequire.resolve(name);
				return true;
			} catch (err) {
				if (err instanceof Error && "code" in err && err.code === "MODULE_NOT_FOUND") return false;
				throw err;
			}
		};
		const hasI18next = hasDependency("i18next");
		const hasLanguageDetector = hasDependency("i18next-browser-languagedetector");
		const optionalI18n = [];
		if (hasI18next && hasLanguageDetector && hasDependency("react-i18next")) optionalI18n.push("@salesforce/storefront-next-runtime/i18n/client");
		if (hasLanguageDetector) optionalI18n.push("i18next-browser-languagedetector");
		if (hasI18next && hasDependency("remix-i18next/middleware")) optionalI18n.push("remix-i18next/middleware");
		return {
			environments: { client: { build: { rollupOptions: { output: { hoistTransitiveImports: false } } } } },
			resolve: { dedupe: [
				"react",
				"react-dom",
				"react-router"
			] },
			optimizeDeps: { include: [
				"react-router",
				"react-router/internal/react-server-client",
				"@salesforce/storefront-next-runtime/config",
				"@salesforce/storefront-next-runtime/security/react",
				"@salesforce/storefront-next-runtime/site-context",
				"@salesforce/storefront-next-runtime/design/react/core",
				"@salesforce/storefront-next-runtime/routing/app-wrapper",
				...optionalI18n
			] },
			ssr: { noExternal: ["@salesforce/storefront-next-runtime"] }
		};
	}
});

//#endregion
//#region src/plugins/compiledRoutes.ts
const publicId = "virtual:storefront-next/compiled-routes";
const resolvedId = `\0${publicId}`;
const manifestResolvedId = "\0virtual:react-router/server-manifest";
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
/**
* React Router builds one server manifest per server bundle, and the adapter reads exactly one, so it is
* only valid when every route lands in the same bundle. This is the case for a single-bundle setup such as
* the Vercel preset's, and not for a genuine per-route split.
*/
async function assertSingleServerBundle(serverBundles, routes) {
	const branchOf = (route) => {
		const branch = [];
		for (let current = route; current; current = current.parentId ? routes[current.parentId] : void 0) branch.unshift(current);
		return branch;
	};
	if (new Set(await Promise.all(Object.values(routes).map(async (route) => serverBundles({ branch: branchOf(route) })))).size > 1) throw new Error("Storefront Next compiled routes do not support React Router serverBundles that split routes into multiple bundles");
}
/** Expose server-only, semantic compiled metadata across React Router dev and build. */
function compiledRoutesPlugin() {
	let serverBundles;
	let routeEntries = {};
	let routeFiles = /* @__PURE__ */ new Set();
	return {
		name: "storefront-next:compiled-routes",
		configResolved(config) {
			const context = config.__reactRouterPluginContext;
			serverBundles = context?.reactRouterConfig.serverBundles;
			const { appDirectory, routes } = context?.reactRouterConfig ?? {};
			routeEntries = routes ?? {};
			routeFiles = new Set(appDirectory && routes ? Object.values(routes).map((route) => normalizePath(resolve(appDirectory, route.file))) : []);
		},
		async resolveId(id, _importer, options) {
			if (id !== publicId) return;
			if (options?.scan) return {
				id: publicId,
				external: true
			};
			if (typeof serverBundles === "function") await assertSingleServerBundle(serverBundles, routeEntries);
			if (!(options?.ssr || this.environment?.config.consumer === "server")) throw new Error(`${publicId} is server-only`);
			return resolvedId;
		},
		load(id) {
			if (id === resolvedId) return source;
		},
		hotUpdate({ file }) {
			if (this.environment.config.consumer !== "server") return;
			if (!routeFiles.has(file)) return;
			const { moduleGraph, hot } = this.environment;
			const adapter = moduleGraph.getModuleById(resolvedId);
			if (!adapter) return;
			const manifest = moduleGraph.getModuleById(manifestResolvedId);
			if (manifest) moduleGraph.invalidateModule(manifest);
			moduleGraph.invalidateModule(adapter);
			hot.send({ type: "full-reload" });
		}
	};
}

//#endregion
//#region src/runtimes/cloudflare/config-loader.ts
/**
* Pinned compatibility date. Bumped via SDK releases — customers don't
* override this. Internal to this module's own `'build'`- and `'dev'`-
* mode Cloudflare runtime config assembly below; `cloudflare push` no longer builds a
* config payload of its own — the platform it uploads to rejects that
* field outright.
*
* Not authoritative for deployed bundles: the platform's bundle upload
* and shim set the actual deployed compatibility date. This
* constant only ever drives `sfnext cloudflare dev`'s local Cloudflare emulator
* and build-mode's throwaway, never-written-to-disk config (see
* `stripOutputConfigWriters` in `./vite.ts`). Do not change this value
* without the platform team's sign-off.
*/
const COMPATIBILITY_DATE = "2025-04-14";
/**
* Pinned compatibility flags. `nodejs_compat` is required by the Cloudflare
* runtime (SCAPI client + session tooling both pull Node-style shims). With a
* compatibility date of 2025-04-01 or later it also fills `process.env` from string
* bindings, which is how the template reads `COMMERCE_API_SLAS_SECRET`.
* Not authoritative for deployed bundles, for the same reason as
* {@link COMPATIBILITY_DATE}.
*/
const COMPATIBILITY_FLAGS = ["nodejs_compat"];
/**
* Constant config `name` used in `'build'` mode, where no realm
* identity is available (and none is needed — the build-time Cloudflare runtime
* config exists only to satisfy the Cloudflare Vite plugin's static
* analysis, not to describe a specific deployment).
*/
const BUILD_MODE_WORKER_NAME = "sfnext-cloudflare";
/**
* Environment-variable prefixes emitted into the config `vars`. Anything
* not under these prefixes is considered platform-internal and never
* baked into the user Cloudflare bundle.
*
* - `PUBLIC_` / `PUBLIC__` — template config + client-exposed flags.
* - `SCAPI_`               — `SCAPI_PROXY_HOST` full-origin SCAPI/SLAS base URL override.
*/
const ALLOWED_VAR_PREFIXES = [
	"PUBLIC_",
	"PUBLIC__",
	"SCAPI_"
];
/**
* Exact-match allowed env vars (prefix-allowlist would be too broad).
*
* - `DIS_HOST`     — DIS host override.
* - `NODE_ENV`     — runtime env marker.
* - `SFNEXT_GRAPHQL_REMOTE_TARGET` — server-side GraphQL executor target.
*/
const ALLOWED_VAR_EXACT = [
	"DIS_HOST",
	"NODE_ENV",
	"SFNEXT_GRAPHQL_REMOTE_TARGET"
];
const REQUIRED_ENV_VARS = [
	{
		name: "PUBLIC__app__commerce__api__organizationId",
		description: "SFCC organization id — used to derive the realm's unique identifier",
		example: "'f_ecom_acme_001'"
	},
	{
		name: "PUBLIC__app__commerce__api__clientId",
		description: "SLAS public client id",
		example: "'1d763261-6522-4913-9d52-5d947d3b94c4'"
	},
	{
		name: "PUBLIC__app__defaultSiteId",
		description: "default SFCC site id",
		example: "'RefArch'"
	}
];
/**
* SFCC short code — required in `'dev'` mode unless `SCAPI_PROXY_HOST` is
* set. A `SCAPI_PROXY_HOST` origin already stands in for the derived
* `https://<shortCode>.api.commercecloud.salesforce.com` default, so no
* short code is needed in that case. Kept out of {@link REQUIRED_ENV_VARS}
* so `loadWorkerConfig` can apply that conditional check instead of a flat
* presence test.
*/
const SHORT_CODE_VAR = {
	name: "PUBLIC__app__commerce__api__shortCode",
	description: "SFCC short code",
	example: "'zzrf_001'"
};
/**
* Load and assemble the Cloudflare runtime configuration in-memory.
*
* The env vars below are **`'dev'`-mode-only requirements** — `'build'`
* mode (see {@link LoadWorkerConfigOptions.mode}) reads none of them and
* never throws.
*
* @env PUBLIC__app__commerce__api__organizationId — required in `'dev'`
*   mode. Used to derive the config `name` as `sfnext-<realm-slug>` and
*   to populate `vars`. Example: `'f_ecom_acme_001'`.
* @env PUBLIC__app__commerce__api__shortCode — required in `'dev'` mode
*   unless `SCAPI_PROXY_HOST` is set. Echoed into `vars`.
* @env PUBLIC__app__commerce__api__clientId — required in `'dev'` mode. Echoed into `vars`.
* @env PUBLIC__app__defaultSiteId — required in `'dev'` mode. Echoed into `vars`.
* @env SCAPI_PROXY_HOST — optional, `'dev'` mode only. Full SCAPI/SLAS
*   base origin (scheme + host, no path, query, or trailing slash) that
*   stands in for the derived
*   `https://<shortCode>.api.commercecloud.salesforce.com` default. When
*   set, `PUBLIC__app__commerce__api__shortCode` is not required. Echoed
*   into `vars`. Example: `'https://acme-001.api.commercecloud.salesforce.com'`.
* @env DIS_HOST — optional, `'dev'` mode only. DIS image host override. Echoed when set.
* @env NODE_ENV — optional, `'dev'` mode only. Runtime env marker. Echoed when set.
* @env PUBLIC_* / PUBLIC__* / SCAPI_* — `'dev'` mode only. Any additional
*   variables under these prefixes are echoed verbatim into `vars`.
* @env SFNEXT_CLOUDFLARE_DUMP_CONFIG — optional debugging flag, both modes.
*   When truthy, logs the resolved Cloudflare runtime config to stderr before
*   returning.
*
* @throws In `'dev'` mode, if any required env var is missing — including
*   the short code, unless `SCAPI_PROXY_HOST` is set. Never throws in
*   `'build'` mode.
*/
async function loadWorkerConfig(opts) {
	const { cwd, mode } = opts;
	if (mode === "build") {
		const workerConfig$1 = {
			name: BUILD_MODE_WORKER_NAME,
			main: resolveDefaultWorkerEntry(),
			compatibility_date: COMPATIBILITY_DATE,
			compatibility_flags: [...COMPATIBILITY_FLAGS],
			observability: {
				enabled: true,
				head_sampling_rate: 1
			},
			vars: {}
		};
		if (isTruthyEnv(process$1.env.SFNEXT_CLOUDFLARE_DUMP_CONFIG)) {
			const label = `[sfnext-cloudflare] resolved Cloudflare runtime config (mode=${mode}):`;
			process$1.stderr.write(`${label}\n${JSON.stringify(workerConfig$1, null, 2)}\n`);
		}
		return { workerConfig: workerConfig$1 };
	}
	const mergedEnv = { ...await readEnvFile(path.resolve(cwd, ".env")) };
	for (const [k, v] of Object.entries(process$1.env)) if (typeof v === "string") mergedEnv[k] = v;
	const missing = (typeof mergedEnv.SCAPI_PROXY_HOST === "string" && mergedEnv.SCAPI_PROXY_HOST.length > 0 ? REQUIRED_ENV_VARS : [...REQUIRED_ENV_VARS, SHORT_CODE_VAR]).filter((v) => {
		const val = mergedEnv[v.name];
		return typeof val !== "string" || val.length === 0;
	});
	if (missing.length > 0) {
		const lines = missing.map((v) => `  - ${v.name} (${v.description}, e.g. ${v.example})`);
		throw new Error([
			"Missing required environment variables for Cloudflare config:",
			...lines,
			"",
			"Set these in your .env (or export them in your shell) before running `sfnext cloudflare dev` / `sfnext cloudflare push`."
		].join("\n"));
	}
	const orgId = mergedEnv.PUBLIC__app__commerce__api__organizationId;
	const workerName = `sfnext-${realmSlug(orgId)}`;
	const vars = {};
	for (const [k, v] of Object.entries(mergedEnv)) {
		if (!isAllowedVar(k)) continue;
		vars[k] = v;
	}
	for (const [target, source$1] of [["COMMERCE_API_ORG_ID", "PUBLIC__app__commerce__api__organizationId"], ["COMMERCE_API_SHORT_CODE", "PUBLIC__app__commerce__api__shortCode"]]) {
		if (typeof vars[target] === "string" && vars[target]) continue;
		const sourceValue = vars[source$1];
		if (typeof sourceValue === "string" && sourceValue) vars[target] = sourceValue;
	}
	const workerConfig = {
		name: workerName,
		main: resolveDefaultWorkerEntry(),
		compatibility_date: COMPATIBILITY_DATE,
		compatibility_flags: [...COMPATIBILITY_FLAGS],
		observability: {
			enabled: true,
			head_sampling_rate: 1
		},
		vars
	};
	if (isTruthyEnv(process$1.env.SFNEXT_CLOUDFLARE_DUMP_CONFIG)) {
		const label = `[sfnext-cloudflare] resolved Cloudflare runtime config (mode=${mode}):`;
		process$1.stderr.write(`${label}\n${JSON.stringify(workerConfig, null, 2)}\n`);
	}
	return { workerConfig };
}
/**
* Resolve the absolute filesystem path of the SDK-hosted default Cloudflare
* entry. Strategy:
*
*   1. Resolve via `createRequire` so we honor the customer project's
*      `node_modules` layout (pnpm, workspaces, hoisted or nested).
*   2. Walk up from this module's own location for SDK-local dev where
*      the require hook can't resolve a self-import.
*/
function resolveDefaultWorkerEntry() {
	const subpath = "@salesforce/storefront-next-dev/cloudflare/worker/default-entry";
	try {
		return createRequire(import.meta.url).resolve(subpath);
	} catch {}
	let here = path.dirname(fileURLToPath$1(import.meta.url));
	for (let depth = 0; depth < 6; depth++) {
		const dist = path.resolve(here, "dist", "cloudflare", "worker", "default-entry.js");
		if (existsSync(dist)) return dist;
		const src = path.resolve(here, "src", "runtimes", "cloudflare", "worker", "default-entry.ts");
		if (existsSync(src)) return src;
		const parent = path.dirname(here);
		if (parent === here) break;
		here = parent;
	}
	throw new Error(`Unable to resolve SDK default Cloudflare runtime entry "${subpath}". Ensure \`@salesforce/storefront-next-dev\` is installed in the project.`);
}
/**
* Parse a `.env` file with a minimal KEY=VALUE reader. Returns an empty
* object if the file doesn't exist (it's optional). Only entries whose
* keys pass `isAllowedVar()` are returned — the file may contain
* platform-internal vars we don't want baked into the Cloudflare bundle.
*/
async function readEnvFile(filePath) {
	if (!existsSync(filePath)) return {};
	const raw = await readFile$1(filePath, "utf-8");
	const out = {};
	const lines = raw.split(/\r?\n/);
	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (line.length === 0) continue;
		if (line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		if (eq < 1) continue;
		const key = line.slice(0, eq).trim();
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
		if (!isAllowedVar(key)) continue;
		let value = line.slice(eq + 1).trim();
		if (value.startsWith("\"") && value.endsWith("\"") && value.length >= 2 || value.startsWith("'") && value.endsWith("'") && value.length >= 2) value = value.slice(1, -1);
		else {
			const hashIdx = value.indexOf(" #");
			if (hashIdx !== -1) value = value.slice(0, hashIdx).trim();
		}
		out[key] = value;
	}
	return out;
}
/**
* Whether a given env-var key is allowed to surface in the config `vars`.
*/
function isAllowedVar(key) {
	if (ALLOWED_VAR_EXACT.includes(key)) return true;
	return ALLOWED_VAR_PREFIXES.some((p) => key.startsWith(p));
}
/**
* Loose truthy check for env-var strings. `'0'`, `'false'`, `'no'`,
* `'off'`, and the empty string are all falsy; anything else is truthy.
*/
function isTruthyEnv(value) {
	if (typeof value !== "string" || value.length === 0) return false;
	const v = value.trim().toLowerCase();
	return v !== "0" && v !== "false" && v !== "no" && v !== "off";
}
/**
* Derive a DNS-safe realm slug from an SFCC organization id.
*
*   `f_ecom_acme_001`  → `acme-001`
*   `zzrf_001`         → `zzrf-001`
*   `ACME.SomeSite`    → `acme-somesite`
*/
function realmSlug(orgId) {
	let s = orgId.trim();
	if (s.startsWith("f_ecom_")) s = s.slice(7);
	s = s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
	s = s.replace(/-+/g, "-");
	s = s.replace(/^-|-$/g, "");
	return s || "storefront";
}

//#endregion
//#region src/runtimes/cloudflare/vite.ts
/**
* Root URL path the platform serves the uploaded client tree from
* (e.g. `/assets/<file>.js`). Intended to be sourced later from the platform's
* Cloudflare contract entry (`build.assetBasePath`); it is shaped so only the source
* of this value changes.
*/
const ASSET_BASE_PATH = "/";
/**
* `process.env.NODE_ENV` substitution. Without it, library code reading
* `process.env.NODE_ENV` keeps the development branches active, adding
* ~250 KB of React-DOM-dev / React-Router-dev to the cold-start bundle.
*/
function defineFlags(mode) {
	const nodeEnv = mode === "production" ? "production" : mode === "test" ? "test" : "development";
	return {
		__DEV__: `${mode !== "production"}`,
		__TEST__: `${mode === "test"}`,
		"process.env.NODE_ENV": JSON.stringify(nodeEnv),
		__SFNEXT_ASSET_BASE_PATH__: JSON.stringify(ASSET_BASE_PATH)
	};
}
/**
* Aliases the Cloudflare build needs. The customer's `@/*` and `@/config/server`
* mappings flow from their own `tsconfig.json` via `vite-tsconfig-paths`
* — we don't redeclare them here. The only Cloudflare-specific alias is
* the React DOM `server.edge` swap.
*/
function resolveAliases() {
	return { "react-dom/server": "react-dom/server.edge" };
}
/** SSR config block for the Cloudflare build. */
function ssrConfig(noExternal) {
	const conditions = [
		"workerd",
		"worker",
		"production",
		"import",
		"module",
		"default"
	];
	return {
		noExternal: ["@salesforce/storefront-next-runtime", ...noExternal],
		target: "webworker",
		resolve: {
			conditions,
			externalConditions: conditions
		}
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
async function loadVitePlugin(config, persistState) {
	const plugins = (await import(["@cloudflare", "vite-plugin"].join("/"))).cloudflare({
		viteEnvironment: { name: "ssr" },
		config,
		...persistState !== void 0 ? { persistState } : {}
	});
	return [{
		...plugins[0],
		enforce: "pre"
	}, ...plugins.slice(1).map(stripOutputConfigWriters)];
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
function stripOutputConfigWriters(plugin) {
	if (plugin.name !== "vite-plugin-cloudflare:output-config") return plugin;
	return {
		...plugin,
		generateBundle: void 0,
		writeBundle: void 0
	};
}
/**
* Inner config plugin that contributes `define`, `resolve.alias`,
* `optimizeDeps`, `ssr`, `envPrefix`, and `build.sourcemap`.
*
* Lives on the `config()` hook (not `configResolved`) so Vite folds
* these values into its own defaults via `mergeConfig`. `mode` is read
* from the `ConfigEnv` Vite passes the hook.
*/
function cloudflareBaseConfigPlugin(options) {
	const { passthrough } = options;
	const browserAsyncHooks = resolveBrowserAsyncHooksStub();
	return {
		name: "sfnext-cloudflare:base-config",
		enforce: "pre",
		config(_config, env) {
			const { mode } = env;
			return {
				build: { sourcemap: true },
				envPrefix: [
					"VITE_",
					"PUBLIC_",
					"PUBLIC__"
				],
				define: defineFlags(mode),
				resolve: {
					alias: resolveAliases(),
					dedupe: [
						"react",
						"react-dom",
						"react-router"
					]
				},
				optimizeDeps: {
					include: ["react-router"],
					exclude: ["sonner", "lucide-react"]
				},
				ssr: ssrConfig(passthrough)
			};
		},
		resolveId(source$1, _importer, opts) {
			if (source$1 !== "node:async_hooks") return null;
			if (opts?.ssr) return null;
			return browserAsyncHooks;
		}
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
function scrubSsrManualChunks() {
	const stripManualChunks = (output) => {
		if (!output) return;
		if (Array.isArray(output)) {
			for (const o of output) delete o.manualChunks;
			return;
		}
		delete output.manualChunks;
	};
	return {
		name: "sfnext-cloudflare:scrub-ssr-manual-chunks",
		apply: "build",
		configEnvironment(name, envConfig) {
			if (!name.toLowerCase().includes("ssr")) return;
			stripManualChunks(envConfig.build?.rollupOptions?.output);
			envConfig.build = envConfig.build ?? {};
			envConfig.build.rollupOptions = envConfig.build.rollupOptions ?? {};
			envConfig.build.rollupOptions.output = {
				...envConfig.build.rollupOptions.output,
				format: "es",
				inlineDynamicImports: true
			};
		}
	};
}
/**
* Absolute path to the SDK's Cloudflare `entry.server` default, used by
* `platformEntryPlugin` when the customer hasn't ejected. tsdown bundles
* `src/runtimes/cloudflare/vite.ts` into `dist/index.js`; the Cloudflare entry sibling lands
* at `dist/entry/server.cloudflare.js`. Resolved off `import.meta.url` so the
* path tracks the SDK install location wherever pnpm hoists it.
*/
function resolveDefaultServerEntry() {
	return fileURLToPath$1(new URL("./entry/server.cloudflare.js", import.meta.url));
}
/**
* Absolute path to the browser-side `node:async_hooks` stub (alongside
* `entry/server.cloudflare.js` in `dist/`). The Cloudflare Vite plugin aliases the
* bare specifier to this file for the client environment only —
* The Cloudflare runtime's nodejs_compat resolves the real module on the server, but
* the client bundle would otherwise emit a bare `node:async_hooks`
* import that the browser fails to fetch (NAME_NOT_RESOLVED / CORS).
*/
function resolveBrowserAsyncHooksStub() {
	return fileURLToPath$1(new URL("./cloudflare/browser-stubs/async-hooks.js", import.meta.url));
}
/** Resolve the persist-state path for the Cloudflare Vite plugin. */
function resolvePersistState(persistStatePath, root) {
	if (persistStatePath === false) return false;
	const configured = persistStatePath ?? "node_modules/.sfnext/cloudflare/state";
	return { path: isAbsolute(configured) ? configured : resolve(root, configured) };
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
function isTestMode() {
	return process.env.VITEST === "true" || process.env.NODE_ENV === "test";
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
function resolveWorkerConfigMode(command) {
	if (command) return command === "build" ? "build" : "dev";
	return process.env.NODE_ENV === "production" ? "build" : "dev";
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
function cloudflarePlugins(options) {
	const { root, passthrough = [], persistStatePath, command } = options;
	const persistState = resolvePersistState(persistStatePath, root);
	const plugins = [cloudflareBaseConfigPlugin({ passthrough }), platformEntryPlugin({ defaultServerEntry: resolveDefaultServerEntry() })];
	if (!isTestMode()) plugins.push((async () => {
		const { workerConfig } = await loadWorkerConfig({
			cwd: root,
			mode: resolveWorkerConfigMode(command)
		});
		return loadVitePlugin(workerConfig, persistState);
	})());
	plugins.push(scrubSsrManualChunks());
	return plugins;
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
	for (const [source$1, raw] of explicitSources) {
		const id = raw?.trim().toLowerCase();
		if (!id) continue;
		if (!RUNTIME_IDS.includes(id)) throw new Error(`Unknown runtime target "${raw}" (from ${source$1}). Expected one of: ${RUNTIME_IDS.join(", ")}.`);
		selections.push({
			source: `${source$1} = "${raw}"`,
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
* Vite plugin for building the Vercel runtime target. Replaces the Managed Runtime bundle plugins.
*
* - Sets Vite's `base` to `/mobify/bundle/<BUNDLE_ID>/client/` for builds. The client's `window._BUNDLE_PATH`
*   (injected by the patched `Scripts`) uses the same prefix; without a matching `base` the HTML references
*   `/assets/x.js` while chunks import the prefixed URL, so each module loads twice (two React copies).
*   `vercel.json` rewrites the prefix back onto the static output.
* - Bundles all server dependencies in the SSR build environments. The Vercel preset's `serverBundles` builds the
*   server in `ssrBundle_*` environments, which miss the `ssr` environment's `noExternal`; the CJS server build
*   would then `require()` ESM-only SDK subpaths (ERR_PACKAGE_PATH_NOT_EXPORTED).
* - Writes `{"type":"commonjs"}` as `package.json` next to the CommonJS server entry (`index.js`). The project's
*   `package.json` has `"type": "module"`, so without it Node loads the entry as ESM and the function crashes with
*   "exports is not defined in ES module scope".
*
* Environment variables:
* - `BUNDLE_ID` — (Optional) Bundle identifier used in the asset path; must be identical at build and runtime.
*   Defaults to `local`, which is also the runtime default. Example: `BUNDLE_ID=vercel`
*/
function vercelPlugin() {
	return {
		name: "storefront-next:vercel",
		apply: "build",
		config() {
			return { base: `/mobify/bundle/${process.env.BUNDLE_ID || "local"}/client/` };
		},
		configEnvironment(name) {
			if (name === "ssr" || name.startsWith("ssrBundle_")) return {
				resolve: { noExternal: true },
				build: { rollupOptions: { output: { interop: "auto" } } }
			};
		},
		writeBundle(options) {
			const environment = this.environment?.name;
			if (options.format !== "cjs" || !options.dir) return;
			if (environment === "ssr" || environment?.startsWith("ssrBundle_")) fs$1.writeFileSync(path.join(options.dir, "package.json"), "{\"type\":\"commonjs\"}\n");
		}
	};
}

//#endregion
//#region src/storefront-next-targets.ts
function storefrontNextTargets(config = {}) {
	const runtime = getRuntime(config.root ?? process.cwd(), process.env, config.runtime);
	const { readableChunkNames = false, staticRegistry = {
		componentPath: "",
		registryPath: ""
	}, eventInstrumentationValidator = {
		configPath: "config.server.ts",
		scanPaths: ["src"],
		failOnMissing: false
	}, root = process.cwd(), cloudflare, command, graphql } = config;
	const plugins = runtime === "cloudflare" ? [
		baseConfigPlugin(),
		extensionGatePlugin(),
		i18nPlugin(),
		...cloudflarePlugins({
			root,
			passthrough: cloudflare?.passthrough ?? [],
			persistStatePath: cloudflare?.persistStatePath,
			command
		}),
		transformTargetPlaceholderPlugin(),
		actionHooksPlugin(),
		watchConfigFilesPlugin(),
		buildMiddlewareRegistryPlugin(),
		compiledRoutesPlugin()
	] : [
		baseConfigPlugin(),
		extensionGatePlugin(),
		integrationsPlugin(),
		i18nPlugin(),
		...runtime === Runtime.VERCEL ? [vercelPlugin()] : [managedRuntimeBundlePlugin(), fixReactRouterManifestUrlsPlugin()],
		patchReactRouterPlugin(),
		platformEntryPlugin({ runtime }),
		transformTargetPlaceholderPlugin(),
		actionHooksPlugin(),
		watchConfigFilesPlugin(),
		buildMiddlewareRegistryPlugin(),
		ssrSourcemapFixPlugin(),
		compiledRoutesPlugin()
	];
	if (staticRegistry?.componentPath && staticRegistry?.registryPath) {
		plugins.push(staticRegistryPlugin(staticRegistry));
		plugins.push(componentLoadersPlugin({ componentPath: staticRegistry.componentPath }));
	}
	if (eventInstrumentationValidator !== false) plugins.push(eventInstrumentationValidatorPlugin(eventInstrumentationValidator));
	if (readableChunkNames) plugins.push(readableChunkFileNamesPlugin());
	if (graphql) plugins.push(loadGraphqlOperationsPlugin(graphql.root ?? root, graphql));
	return plugins;
}

//#endregion
//#region src/extensibility/commerce-backend.ts
const DEFAULT_COMMERCE_BACKEND = "b2c";
/** Validate the single architectural choice before any source is stripped. */
function parseCommerceBackend(value) {
	if (value !== "b2c" && value !== "b2b") throw new Error("Commerce backend must be exactly one of \"b2c\" or \"b2b\".");
	return value;
}
/** Templates and older extension definitions without compatibility metadata are B2C-only. */
function supportedBackends(value) {
	if (value === void 0) return [DEFAULT_COMMERCE_BACKEND];
	if (!Array.isArray(value) || value.length === 0) throw new Error("supportedCommerceBackends must be a non-empty array of \"b2c\" and/or \"b2b\".");
	return value.map(parseCommerceBackend);
}
/** A fixed/generated project cannot be converted to another backend by stripping source. */
function validateTemplateBackend(metadata, backend) {
	if (!(metadata.commerceBackend === void 0 ? supportedBackends(metadata.supportedCommerceBackends) : [parseCommerceBackend(metadata.commerceBackend)]).includes(backend)) throw new Error(`This template does not support ${backend.toUpperCase()}. Choose a compatible --template.`);
}

//#endregion
//#region src/extensibility/backend-markers.ts
const MARKER = /^\s*(?:\/\/|\/\*|\{\/\*|<!--)\s*@sfdc-backend-/;
const COMPLETE_MARKER = /^\s*(?:\/\/\s*@sfdc-backend-(line|block-start|block-end|file)\s+(\S+)\s*|\/\*\s*@sfdc-backend-(line|block-start|block-end|file)\s+(\S+)\s*\*\/|\{\/\*\s*@sfdc-backend-(line|block-start|block-end|file)\s+(\S+)\s*\*\/\}|<!--\s*@sfdc-backend-(line|block-start|block-end|file)\s+(\S+)\s*-->)\s*$/;
/**
* Select only explicit backend exceptions; unmarked code is shared and retained verbatim.
* Markers occupy their own comment line. Retained markers are removed too, so generated
* projects contain the selected implementation, not a runtime B2B/B2C switch.
* Returns null for a whole file belonging to the other backend. Validation is side-effect-free.
*/
function stripBackendMarkers(source$1, backend, filePath) {
	const newline = source$1.includes("\r\n") ? "\r\n" : "\n";
	const lines = source$1.split(/\r?\n/);
	const blocks = [];
	const output = [];
	let fileBackend;
	let skipNext = false;
	let lineGuard = false;
	let found = false;
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (!MARKER.test(line)) {
			if (!skipNext && blocks.every((owner$1) => owner$1 === backend)) output.push(line);
			skipNext = false;
			lineGuard = false;
			continue;
		}
		const fail = (message) => {
			throw new Error(`Backend marker error in ${filePath}:${index + 1}: ${message}`);
		};
		if (index > 0 && /^\s*(?:\/\/|\/\*|\{\/\*)\s*@sfdc-extension-line\b/.test(lines[index - 1])) fail("Use an extension block, not an extension-line marker, around backend markers.");
		if (lineGuard) fail("A line marker must be followed by a source line, not another marker.");
		const match = COMPLETE_MARKER.exec(line);
		if (!match) return fail("Expected a standalone @sfdc-backend line, block-start, block-end or file marker.");
		const kind = match[1] ?? match[3] ?? match[5] ?? match[7];
		const rawBackend = match[2] ?? match[4] ?? match[6] ?? match[8];
		if (rawBackend !== "b2c" && rawBackend !== "b2b") fail("Backend must be \"b2c\" or \"b2b\".");
		const owner = parseCommerceBackend(rawBackend);
		found = true;
		if (kind === "file") {
			if (fileBackend || blocks.length) fail("Use one file marker outside any block.");
			fileBackend = owner;
		} else if (kind === "block-start") blocks.push(owner);
		else if (kind === "block-end") {
			if (blocks.pop() !== owner) fail(`Unmatched block-end for ${owner}.`);
		} else {
			if (index + 1 >= lines.length || !lines[index + 1].trim()) fail("Line marker has no following source line.");
			if (/^\s*(?:\/\/|\/\*|\{\/\*)\s*@sfdc-extension-/.test(lines[index + 1])) fail("Use a backend block, not a backend-line marker, around extension markers.");
			lineGuard = true;
			skipNext = owner !== backend;
		}
	}
	if (blocks.length) throw new Error(`Backend marker error in ${filePath}: Unclosed ${blocks.at(-1)} block.`);
	if (fileBackend && fileBackend !== backend) return null;
	return found ? output.join(newline) : source$1;
}

//#endregion
//#region src/plugins/commerceBackend.ts
/** Apply the same backend exceptions as project generation before Vite parses imports or JSX. */
function commerceBackendPlugin(options = {}) {
	let root;
	let backend;
	const isProjectSource = (file) => {
		const local = relative(root, file);
		return /\.tsx?$/.test(file) && !local.startsWith("..") && !isAbsolute(local) && !local.split(/[\\/]/).includes("node_modules");
	};
	const select = (source$1, file) => {
		const selected = stripBackendMarkers(source$1, backend, file);
		if (selected === null) throw new Error(`Cannot import ${file}: it is excluded from the ${backend.toUpperCase()} backend.`);
		return selected;
	};
	let plugins;
	return {
		name: "storefront-next:commerce-backend",
		enforce: "pre",
		api: { selectScanSource: (source$1, file) => isProjectSource(file) && source$1.includes("@sfdc-backend-") ? select(source$1, file) : source$1 },
		config() {
			return { optimizeDeps: { esbuildOptions: { plugins: [scanSourcePlugin(() => plugins)] } } };
		},
		configResolved(config) {
			plugins = config.plugins;
			root = realpathSync.native(config.root);
			const packagePath = resolve(root, "package.json");
			const metadata = existsSync(packagePath) ? JSON.parse(readFileSync(packagePath, "utf8")).storefrontNext ?? {} : {};
			backend = parseCommerceBackend(options.backend ?? metadata.commerceBackend ?? DEFAULT_COMMERCE_BACKEND);
			if (metadata.commerceBackend !== void 0 || metadata.supportedCommerceBackends !== void 0) validateTemplateBackend(metadata, backend);
		},
		transform: {
			order: "pre",
			handler(source$1, id) {
				const file = id.split("?")[0];
				if (!isProjectSource(file) || !source$1.includes("@sfdc-backend-")) return;
				const selected = select(source$1, file);
				if (selected !== source$1) return {
					code: selected,
					map: null
				};
			}
		}
	};
}

//#endregion
//#region src/plugins/uiTargetDevMode.ts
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
function uiTargetDevModePlugin(_config) {
	return { name: "storefront-next:ui-target-dev-mode-deprecated-noop" };
}

//#endregion
//#region src/plugins/hybridProxy.ts
/**
* Check if a request path should skip proxying (Vite internals, assets, etc.)
*
* @param pathname - URL pathname to check
* @returns true if the request should NOT be proxied
*/
function shouldSkipProxy(pathname) {
	if (pathname.startsWith("/@")) return true;
	if (pathname.startsWith("/__")) return true;
	if (pathname.startsWith("/src/")) return true;
	if (pathname.startsWith("/node_modules/")) return true;
	if (pathname.endsWith(".data")) return true;
	if (pathname.startsWith("/mobify/")) return true;
	if (pathname.startsWith("/on/demandware.")) return false;
	if (/\.(js|jsx|ts|tsx|css|json|map|woff2?|ttf|svg|png|jpe?g|gif|webp|ico|mp4)$/i.test(pathname)) return true;
	return false;
}
/**
* Rewrite Set-Cookie header for localhost development.
*
* Rewrites SFCC Set-Cookie headers so they work on localhost during local development.
*
* **LOCAL DEVELOPMENT ONLY** — This function is part of the hybrid proxy Vite plugin
* which only runs during `pnpm dev`. In production (MRT deployments), SFCC cookies
* flow through the eCDN unmodified.
*
* Rewrites applied:
* - **Domain**: `.salesforce.com` → `localhost` (browsers reject cross-domain cookies)
*
* Attributes intentionally preserved:
* - **Secure**: Kept. Localhost is a secure context — browsers accept `Secure` cookies
*   on `http://localhost` (see https://w3c.github.io/webappsec-secure-contexts/).
* - **SameSite**: Kept. `SameSite=None; Secure` is valid on localhost since `Secure`
*   is accepted. This keeps SFCC cookies transparent and in sync with Storefront Next
*   cookies, which is critical for hybrid auth session bridging.
*
* @param cookie - Original Set-Cookie header value from SFCC
* @returns Rewritten cookie suitable for localhost
*
* @example
* Input:  "dwsid=abc123; Domain=.salesforce.com; Path=/; Secure; SameSite=None; HttpOnly"
* Output: "dwsid=abc123; Domain=localhost; Path=/; Secure; SameSite=None; HttpOnly"
*/
function rewriteCookieForLocalhost(cookie) {
	let rewritten = cookie;
	rewritten = rewritten.replace(/Domain=[^;]+/gi, "Domain=localhost");
	if (!/Domain=/i.test(cookie)) rewritten = rewritten.replace(/^([^;]+)/, "$1; Domain=localhost");
	return rewritten.trim();
}
/**
* Inline script injected into proxied HTML responses to intercept `document.cookie` writes.
*
* **Why this is needed (Layer 3 cookie rewriting):**
*
* The hybrid proxy rewrites Set-Cookie headers from SFCC responses (Layer 1), but after
* the SFRA page fully loads, client-side JavaScript sets cookies via `document.cookie`.
* These writes bypass the proxy entirely.
*
* SFRA's JS typically checks `window.location.protocol` to decide whether to add `Secure`.
* On `http://localhost`, it sees `http:` and omits `Secure`, producing cookies like:
*
*     document.cookie = "dwsid=abc; SameSite=None"   // No Secure → browser rejects
*
* This interceptor patches `document.cookie` to:
* 1. Rewrite `Domain=...` → `Domain=localhost`
* 2. Ensure `Secure` is present (localhost is a secure context)
* 3. If `SameSite=None` is present without `Secure`, add `Secure`
*
* This keeps client-side cookie writes consistent with the proxy's Layer 1 rewrites
* and ensures hybrid auth cookies (dwsid, cc-*) stay in sync between Storefront Next
* and SFRA.
*
* **LOCAL DEVELOPMENT ONLY** — This script is only injected by the Vite dev server proxy.
*/
const COOKIE_INTERCEPTOR_SCRIPT = `<script data-hybrid-proxy="cookie-interceptor">
(function() {
    var desc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    if (!desc || !desc.set) return;
    Object.defineProperty(document, 'cookie', {
        get: function() { return desc.get.call(this); },
        set: function(val) {
            // Rewrite Domain to localhost
            val = val.replace(/Domain=[^;]+/gi, 'Domain=localhost');
            // Ensure Secure is present if SameSite=None (localhost is a secure context)
            if (/SameSite=None/i.test(val) && !/;\\s*Secure\\b/i.test(val)) {
                val += '; Secure';
            }
            desc.set.call(this, val);
        },
        configurable: true
    });
})();
<\/script>`;
/**
* Escape special regex characters in a string for use in `new RegExp()`.
*/
function escapeRegExp(str) {
	return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
/**
* Resolve a captured prefix segment to its canonical-cased alias, case-insensitively.
* Returns the matching entry from `aliases` (preserving the catalog's casing) so the value
* forwarded to SFRA is always the expected canonical form, or `undefined` when the segment
* isn't a known site/locale identifier.
*/
function matchAlias(segment, aliases) {
	if (segment === void 0) return void 0;
	const lower = segment.toLowerCase();
	return aliases.find((alias) => alias.toLowerCase() === lower);
}
/**
* Rewrite an incoming proxy pathname to the SFRA `/s/{siteId}/{locale}/…` shape.
*
* This is the OOTB path transform. It is `url.prefix`-aware: when `urlPrefix` is set
* it strips the configured prefix to recover the bare functional path AND reuses the
* site/locale the path already carried — so a prefixed request like `/uk/cart` becomes
* `/s/{siteId}/uk/cart` rather than the double-stacked `/s/{siteId}/{locale}/uk/cart`.
*
* It handles every standard prefix shape uniformly:
* - no prefix (`''`/`/`):     `/cart`            → `/s/{site}/{locale}/cart`
* - `/:localeId`:             `/uk/cart`         → `/s/{site}/uk/cart`
* - `/:siteId/:localeId`:     `/global/uk/cart`  → `/s/global/uk/cart`
*
* Disambiguation: a captured prefix segment is only treated as a site/locale when it is
* a known identifier (`siteAliases`/`localeAliases`). This stops a bare path like `/cart`
* under a `/:localeId` prefix — which is structurally indistinguishable from a locale
* home `/uk` — from being mis-stripped (here `cart` isn't a known locale, so the whole
* path is treated as the bare functional path and decorated with the `defaultSiteId`/
* `defaultLocale` fallbacks). When a prefix segment IS a known site/locale, that value is
* passed straight through as the SFRA path segment; SFRA resolves both the BM site-path
* alias (`uk`) and the canonical id (`en-GB`).
*
* Paths already in SFCC shape (`/s/…`, `/on/demandware.…`) are returned unchanged — the
* caller is expected to skip them, but this stays defensive.
*
* Pure function (query string handled by the caller) so it's unit-testable in isolation.
*
* @param pathname - Incoming pathname on the proxy (no query string).
* @param opts.defaultSiteId - Site to use when the path doesn't carry one.
* @param opts.defaultLocale - Locale to use when the path doesn't carry one.
* @param opts.urlPrefix - The storefront's `url.prefix` (e.g. `'/:siteId/:localeId'`).
* @param opts.localeAliases - Known locale ids + aliases.
* @param opts.siteAliases - Known site ids + aliases.
*/
function rewriteToSfraPath(pathname, opts) {
	const { defaultSiteId, defaultLocale, urlPrefix, localeAliases = [], siteAliases = [] } = opts;
	if (pathname.startsWith("/s/") || pathname.startsWith("/on/demandware.")) return pathname;
	let site = defaultSiteId;
	let locale = defaultLocale;
	let barePath = pathname;
	let localeFromPath = false;
	if (urlPrefix && urlPrefix !== "/") {
		const captured = extractPrefixParamValues({
			pathname,
			prefix: urlPrefix
		});
		const matchedSite = "siteId" in captured ? matchAlias(captured.siteId, siteAliases) : void 0;
		const matchedLocale = "localeId" in captured ? matchAlias(captured.localeId, localeAliases) : void 0;
		const siteOk = !("siteId" in captured) || matchedSite !== void 0;
		const localeOk = !("localeId" in captured) || matchedLocale !== void 0;
		if (Object.keys(captured).length > 0 && siteOk && localeOk) {
			if (matchedSite) site = matchedSite;
			if (matchedLocale) {
				locale = matchedLocale;
				localeFromPath = true;
			}
			barePath = stripPathPrefix({
				pathname,
				prefix: urlPrefix
			}) || "/";
		}
	}
	if (barePath === "/") return localeFromPath ? `/s/${site}/${locale}/` : `/s/${site}`;
	return `/s/${site}/${locale}${barePath}`;
}
/**
* Rewrite an SFCC Location header so the user stays on the proxy origin AND so
* any query params from the original request survive an SFCC redirect.
*
* SFCC frequently redirects bare paths like `/cart` to a canonical SFRA URL
* (`/s/{siteId}/{locale}/Cart-Show`) without echoing the user's query string in
* the Location header. Without this merge step, params like `?foo=bar` set by
* the storefront — including ones the destination page expects — get dropped on
* the cross-app hop.
*
* Resolution rules:
* - Off-origin Location → `{ kind: 'off-origin' }` so the caller leaves the
*   header unchanged and the browser navigates as SFCC intended.
* - Same-origin Location → rewrite the origin to the proxy host, then merge the
*   original request's query params into the redirect target's URL. Multi-value
*   keys (e.g. SFRA's `pmid=...&pmid=...`) are preserved on both sides. The
*   redirect target wins on collision so SFCC can intentionally override a key.
* - Malformed Location → `{ kind: 'malformed' }` so the caller can warn.
*
* @param locationHeader - Raw Location header value from the SFCC response.
* @param requestUrl - Original request URL on the proxy (e.g. `/cart?foo=bar`).
* @param targetOrigin - SFCC origin used as the base for relative Location values.
* @param proxyOrigin - Proxy origin (e.g. `http://localhost:5173`) the caller wants the user to stay on.
*/
function rewriteLocationForProxy({ locationHeader, requestUrl, targetOrigin, proxyOrigin }) {
	let locationUrl;
	try {
		locationUrl = new URL(locationHeader, targetOrigin);
	} catch {
		return { kind: "malformed" };
	}
	if (locationUrl.origin !== targetOrigin) return { kind: "off-origin" };
	let requestQuery;
	try {
		requestQuery = new URL(requestUrl, proxyOrigin).searchParams;
	} catch {
		requestQuery = new URLSearchParams();
	}
	const targetKeys = new Set(locationUrl.searchParams.keys());
	for (const [key, value] of requestQuery) if (!targetKeys.has(key)) locationUrl.searchParams.append(key, value);
	return {
		kind: "rewritten",
		url: `${proxyOrigin}${locationUrl.pathname}${locationUrl.search}${locationUrl.hash}`
	};
}
/** Cap loud values in debug logs so a long URL doesn't drown the dev console. */
function truncateForLog(value, max = 120) {
	return value.length > max ? `${value.slice(0, max)}…` : value;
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
function hybridProxyPlugin(options) {
	if (!options.enabled) {
		logger.debug("Hybrid proxy disabled (HYBRID_PROXY_ENABLED is not true)");
		return { name: "hybrid-proxy" };
	}
	if (!options.targetOrigin) {
		logger.warn("Hybrid proxy: no target origin configured (SFCC_ORIGIN required)");
		return { name: "hybrid-proxy" };
	}
	if (!options.defaultSiteId) throw new Error("Hybrid proxy is enabled but no default site ID was provided.\n\nSet PUBLIC__app__defaultSiteId in your .env file:\n  PUBLIC__app__defaultSiteId=RefArchGlobal\n\nSee docs/README-HYBRID-PROXY.md for the full reference.");
	logger.info(`Hybrid proxy enabled → ${options.targetOrigin}`);
	logger.debug(`Hybrid proxy routing rules: ${options.routingRules.slice(0, 100)}...`);
	const locale = options.locale || "default";
	const defaultSiteId = options.defaultSiteId;
	const { urlPrefix, localeAliases, siteAliases, rewritePath } = options;
	logger.debug(urlPrefix ? `Hybrid proxy path transformation: url.prefix=${urlPrefix} → /s/${defaultSiteId}/{locale}/{bare path}` : `Hybrid proxy path transformation: / → /s/${defaultSiteId}, /path → /s/${defaultSiteId}/${locale}/path`);
	const targetOriginPattern = new RegExp(escapeRegExp(options.targetOrigin), "g");
	const proxy = httpProxy.createProxyServer({
		changeOrigin: true,
		followRedirects: false,
		selfHandleResponse: true
	});
	proxy.on("proxyReq", (proxyReq, req) => {
		const url = new URL(req.url || "", `http://${req.headers.host}`);
		const pathname = url.pathname;
		if (!pathname.startsWith("/s/") && !pathname.startsWith("/on/demandware.")) {
			const originalPath = proxyReq.path;
			proxyReq.path = `${rewritePath?.(pathname) ?? null ?? rewriteToSfraPath(pathname, {
				defaultSiteId,
				defaultLocale: locale,
				urlPrefix,
				localeAliases,
				siteAliases
			})}${url.search}`;
			logger.debug(`Hybrid proxy path rewrite: ${originalPath} → ${proxyReq.path}`);
		}
	});
	proxy.on("proxyRes", (proxyRes, req, res) => {
		const clientRes = res;
		const locationHeader = proxyRes.headers.location;
		const statusCode = proxyRes.statusCode || 200;
		if (typeof locationHeader === "string" && /\/404\b/.test(locationHeader) && (statusCode >= 300 && statusCode < 400 || statusCode === 200)) {
			logger.warn(`⚠️  SFCC returned a redirect to 404 for ${req.url}. This usually means your HYBRID_ROUTING_RULES are missing a pattern for this path. Stripping Set-Cookie headers to prevent session cookie corruption. Fix: add a matching pattern to HYBRID_ROUTING_RULES (e.g., "^${req.url?.split("?")[0]}.*")`);
			delete proxyRes.headers["set-cookie"];
		}
		const setCookieHeaders = proxyRes.headers["set-cookie"];
		if (setCookieHeaders && Array.isArray(setCookieHeaders)) proxyRes.headers["set-cookie"] = setCookieHeaders.map((cookie) => {
			const rewritten = rewriteCookieForLocalhost(cookie);
			logger.debug(`Hybrid proxy cookie rewrite: ${cookie.slice(0, 50)}... → ${rewritten.slice(0, 50)}...`);
			return rewritten;
		});
		if (locationHeader && typeof locationHeader === "string") {
			const proxyOrigin = `http://${req.headers.host}`;
			const result = rewriteLocationForProxy({
				locationHeader,
				requestUrl: req.url ?? "",
				targetOrigin: options.targetOrigin,
				proxyOrigin
			});
			if (result.kind === "rewritten") {
				proxyRes.headers.location = result.url;
				logger.debug(`Hybrid proxy location rewrite: ${truncateForLog(locationHeader)} → ${truncateForLog(result.url)}`);
				if (statusCode === 200) {
					proxyRes.resume();
					const redirectHeaders = { location: result.url };
					const setCookie = proxyRes.headers["set-cookie"];
					if (setCookie) redirectHeaders["set-cookie"] = setCookie;
					clientRes.writeHead(302, redirectHeaders);
					clientRes.end();
					logger.debug(`Hybrid proxy normalized 200+Location → 302 for ${req.url} (Location: ${truncateForLog(result.url)})`);
					return;
				}
			} else if (result.kind === "malformed") logger.warn(`Hybrid proxy: invalid Location header: ${truncateForLog(locationHeader)}`);
		}
		const contentType = (proxyRes.headers["content-type"] || "").split(";")[0].trim();
		if (!(contentType === "text/html" || contentType === "application/json")) {
			clientRes.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
			proxyRes.pipe(clientRes);
			return;
		}
		const chunks = [];
		proxyRes.on("data", (chunk) => chunks.push(chunk));
		proxyRes.on("end", () => {
			let body = Buffer.concat(chunks);
			const encoding = proxyRes.headers["content-encoding"];
			if (encoding === "gzip") body = gunzipSync(body);
			else if (encoding === "br") body = brotliDecompressSync(body);
			else if (encoding === "deflate") body = inflateSync(body);
			const proxyOrigin = `http://${req.headers.host}`;
			let text = body.toString("utf8");
			targetOriginPattern.lastIndex = 0;
			text = text.replace(targetOriginPattern, proxyOrigin);
			if (contentType === "text/html") {
				const headIndex = text.indexOf("<head");
				if (headIndex !== -1) {
					const insertAfter = text.indexOf(">", headIndex);
					if (insertAfter !== -1) text = text.slice(0, insertAfter + 1) + COOKIE_INTERCEPTOR_SCRIPT + text.slice(insertAfter + 1);
				}
			}
			const headers = { ...proxyRes.headers };
			delete headers["content-encoding"];
			delete headers["transfer-encoding"];
			headers["content-length"] = String(Buffer.byteLength(text, "utf8"));
			clientRes.writeHead(proxyRes.statusCode || 200, headers);
			clientRes.end(text);
			logger.debug(`Hybrid proxy rewrote ${contentType} body URLs for ${req.url}`);
		});
	});
	proxy.on("error", (err, req, res) => {
		logger.error(`Hybrid proxy error: ${err.message} ${req.url}`);
		if ("writeHead" in res && !res.headersSent) {
			res.writeHead(502, { "Content-Type": "text/plain" });
			res.end("Bad Gateway: Failed to proxy to SFCC");
		}
	});
	return {
		name: "hybrid-proxy",
		enforce: "pre",
		configureServer(server) {
			server.middlewares.use((req, res, next) => {
				const pathname = req.url?.split("?")[0] || "";
				if (shouldSkipProxy(pathname)) return next();
				const isSFCCPath = pathname.startsWith("/on/demandware.");
				let shouldRouteToNextApp = false;
				if (!isSFCCPath) {
					try {
						shouldRouteToNextApp = options.routeMatcher(pathname, options.routingRules);
					} catch (error) {
						logger.error(`Hybrid proxy error checking routing rules: ${String(error)}`);
						return next();
					}
					if (shouldRouteToNextApp) return next();
				}
				logger.debug(`Hybrid proxy: ${req.method} ${pathname} → ${options.targetOrigin}`);
				try {
					proxy.web(req, res, { target: options.targetOrigin });
				} catch (error) {
					logger.error(`Hybrid proxy failed to proxy request: ${String(error)}`);
					if (!res.headersSent) {
						res.writeHead(502, { "Content-Type": "text/plain" });
						res.end("Bad Gateway: Failed to proxy to SFCC");
					}
				}
			});
		}
	};
}

//#endregion
//#region src/plugins/ecdnMatcher.ts
/**
* Cloudflare eCDN Routing Rule Matcher
*
* Parses Cloudflare-style routing expressions and tests pathnames against them.
* This utility is environment-agnostic and works in both Node.js and browser contexts.
*
* @example
* ```typescript
* const rules = '(http.request.uri.path matches "^/$" or http.request.uri.path matches "^/search.*")';
* shouldRouteToNext('/', rules);          // true - route to Storefront Next
* shouldRouteToNext('/search', rules);    // true - route to Storefront Next
* shouldRouteToNext('/checkout', rules);  // false - proxy to SFRA/legacy
* ```
*
* Environment variables used:
* - HYBRID_PROXY_ENABLED (optional) - Boolean flag to enable/disable hybrid proxy
* - HYBRID_ROUTING_RULES (optional) - Cloudflare routing expression string
* - SFCC_ORIGIN (optional) - Base URL for SFCC sandbox redirects
*/
const regexCache = /* @__PURE__ */ new Map();
/**
* Extracts regex patterns from a Cloudflare routing expression.
*
* Parses Cloudflare "matches" expressions like:
*   (http.request.uri.path matches "^/$" or http.request.uri.path matches "^/category.*")
*
* And extracts the regex patterns: ["^/$", "^/category.*"]
*
* @param expression - Cloudflare expression string
* @returns Array of regex pattern strings
*
* @example
* ```typescript
* extractPatterns('(http.request.uri.path matches "^/$")');
* // Returns: ["^/$"]
*
* extractPatterns('(http.request.uri.path matches "^/$" or http.request.uri.path matches "^/search.*")');
* // Returns: ["^/$", "^/search.*"]
* ```
*/
function extractPatterns(expression) {
	if (!expression || typeof expression !== "string") return [];
	const regex = /http\.request\.uri\.path\s+matches\s+["']([^"']+)["']/gi;
	const patterns = [];
	let match;
	while ((match = regex.exec(expression)) !== null) patterns.push(match[1]);
	return patterns;
}
/**
* Tests if a pathname matches any of the provided regex patterns (logical OR).
* Uses caching to optimize repeated pattern compilations.
*
* @param pathname - URL pathname to test (e.g., "/search", "/category/shoes")
* @param patterns - Array of regex pattern strings
* @returns true if pathname matches any pattern, false otherwise
*
* @example
* ```typescript
* testPatterns('/category/shoes', ['^/category.*', '^/search.*']);
* // Returns: true (matches first pattern)
*
* testPatterns('/checkout', ['^/category.*', '^/search.*']);
* // Returns: false (matches no patterns)
* ```
*/
function testPatterns(pathname, patterns) {
	if (!pathname || !patterns || patterns.length === 0) return false;
	for (const pattern of patterns) try {
		let regex = regexCache.get(pattern);
		if (!regex) {
			regex = new RegExp(pattern);
			regexCache.set(pattern, regex);
		}
		if (regex.test(pathname)) return true;
	} catch (error) {
		logger.warn(`Invalid regex pattern: ${pattern} ${String(error)}`);
		continue;
	}
	return false;
}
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
function shouldRouteToNext(pathname, routingRules) {
	if (!routingRules) return true;
	const patterns = extractPatterns(routingRules);
	if (patterns.length === 0) {
		logger.warn("No valid patterns found in routing rules");
		return true;
	}
	return testPatterns(pathname, patterns);
}

//#endregion
export { buildMrtSsrConfig, commerceBackendPlugin, componentLoadersPlugin, storefrontNextTargets as default, detectRuntime, getRuntime, hybridProxyPlugin, shouldRouteToNext, transformTargetPlaceholderPlugin, uiTargetDevModePlugin };
//# sourceMappingURL=index.js.map