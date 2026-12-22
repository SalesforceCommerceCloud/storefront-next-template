import { t as importTypescript } from "./ts-import.js";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { resolveIntegrationIds } from "@salesforce/storefront-next-runtime/config/integrations";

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
				proxy: Object.fromEntries(["/dw/image", "/on/demandware.static"].map((path$1) => [path$1, {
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
/** Run every integration's startup check. */
function validateIntegrations(integrations, context) {
	for (const integration of integrations) integration.validate?.(context);
}
/** Collect every integration's banner lines, in list order. */
function integrationServerInfo(integrations, context) {
	return integrations.flatMap((integration) => integration.serverInfo?.(context) ?? []);
}

//#endregion
//#region src/server/config.ts
/**
* Load `config.server.ts` (or `SFNEXT_CONFIG_ENTRY`) and run the startup checks of its integrations.
*
* @param projectDirectory - Project directory to load the config from
* @env SFNEXT_CONFIG_ENTRY Optional application-selected config entry, relative to the project root, e.g. `config.custom.server.ts`.
* @throws If the config file is missing, or an integration's check fails
*/
async function loadProjectConfig(projectDirectory) {
	const configPath = resolve(projectDirectory, process.env.SFNEXT_CONFIG_ENTRY ?? "config.server.ts");
	const tsconfigPath = resolve(projectDirectory, "tsconfig.json");
	if (!existsSync(configPath)) throw new Error(`config.server.ts not found at ${configPath}.\nPlease ensure config.server.ts exists in your project root.`);
	const config = (await importTypescript(configPath, {
		projectDirectory,
		tsconfigPath
	})).default;
	const integrations = resolveIntegrations(config?.runtime?.integrations);
	const app = config?.app ?? {};
	validateIntegrations(integrations, {
		env: process.env,
		app
	});
	return {
		integrations,
		app
	};
}

//#endregion
export { integrationServerInfo as n, validateIntegrations as r, loadProjectConfig as t };