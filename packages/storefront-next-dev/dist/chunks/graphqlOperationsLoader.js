import { t as logger } from "./logger.js";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { isExtensionEnabled, readExtensionRegistrySync } from "@salesforce/storefront-next-runtime/extensions";

//#region src/plugins/graphqlOperationsLoader.ts
/**
* Environment variable that marks a tool that only resolves the Vite config (`sfnext graphql generate`). While it is
* set, the operations plugin's `buildStart` generation is off, and the plugin is created even when its extension is
* disabled, so the tool can still generate the sources that remain in the project. Some plugins start a child Vite
* server with the project's plugin list while the config resolves, and that server runs `buildStart`; without the
* guard it would generate before `--check` can compare.
* - `SFNEXT_GRAPHQL_RESOLVE_ONLY` (optional): any non-empty value. Example: `1`.
*/
const GRAPHQL_RESOLVE_ONLY_ENV = "SFNEXT_GRAPHQL_RESOLVE_ONLY";
/**
* Packages the `./graphql` entry imports when it loads. They are optional peers, so a project that does not use GraphQL
* need not install them. The other peers load only when the generator needs them and report their own absence.
*/
const ENTRY_PEERS = new Set(["graphql", "@graphql-codegen/visitor-plugin-common"]);
/** Whether the failure is one of the entry's optional peers being absent. */
function isPeerMissing(error) {
	if (!(error instanceof Error)) return false;
	const { code, message } = error;
	if (code !== "ERR_MODULE_NOT_FOUND" && code !== "MODULE_NOT_FOUND") return false;
	const specifier = /(?:package|module) '([^']+)'/.exec(message)?.[1];
	return specifier !== void 0 && ENTRY_PEERS.has(specifier);
}
/**
* The file that marks the feature as installed: the configured schema module, else the schema module of the options,
* else the schema file itself when the options generate from an SDL file (a project that takes its schema contract from
* elsewhere has no module).
*/
function schemaSourceOf({ schemaModule, options }) {
	if (schemaModule) return schemaModule;
	const schema = "schema" in options ? options.schema : void 0;
	if (typeof schema === "object") return schema.module;
	if (typeof schema === "string") return schema;
	throw new Error("graphql: name the schema module with `schemaModule`; the options have no `schema` to take it from.");
}
/** Whether the registry of the project lists the extension as disabled. */
function isExtensionDisabled(root, key) {
	const extension = readExtensionRegistrySync(resolve(root, "src", "extensions"))?.extensions[key];
	return extension !== void 0 && !isExtensionEnabled(extension);
}
/**
* Creates the GraphQL operations plugin, or `null` when the project does not use GraphQL: the `extension` is
* disabled (unless a tool only resolves the config, see `GRAPHQL_RESOLVE_ONLY_ENV`), the schema module (or, for options that generate from an SDL file, that file) does not exist, or `graphql` or `@graphql-codegen/visitor-plugin-common` is not installed (a warning is logged). The entry
* is loaded on demand, so a project without the feature never loads the `graphql` package. Any other load failure,
* such as a module missing inside the SDK, is rethrown.
*
* @param root - Project root that holds `src/`.
* @param config - The project's wiring of the plugin.
* @param load - Loader of the `./graphql` entry; overridable for tests.
* @throws {Error} When `config` names no schema module.
*/
async function loadGraphqlOperationsPlugin(root, config, load = () => import("../graphql/index.js")) {
	if (config.extension && !process.env[GRAPHQL_RESOLVE_ONLY_ENV] && isExtensionDisabled(root, config.extension)) return null;
	if (!existsSync(resolve(root, schemaSourceOf(config)))) return null;
	try {
		return (await load()).graphqlOperationsPlugin(config.options);
	} catch (error) {
		if (!isPeerMissing(error)) throw error;
		logger.warn("[graphql-operations] graphql or @graphql-codegen/visitor-plugin-common is not installed; skipping GraphQL codegen.");
		return null;
	}
}

//#endregion
export { loadGraphqlOperationsPlugin as n, GRAPHQL_RESOLVE_ONLY_ENV as t };
//# sourceMappingURL=graphqlOperationsLoader.js.map