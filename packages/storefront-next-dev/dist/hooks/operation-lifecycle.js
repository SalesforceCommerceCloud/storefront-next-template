import { t as importTypescript } from "../ts-import.js";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createSlasClient } from "@salesforce/b2c-tooling-sdk/clients";
import { resolveAuthStrategy } from "@salesforce/b2c-tooling-sdk";

//#region src/hooks/slas-scope-requirements.ts
/** Feature → required SLAS scope map. Documented in the package README ("SLAS scope check on deploy"). */
const FEATURE_SCOPE_REQUIREMENTS = [
	{
		feature: "Shopper SEO URL-mapping fallback",
		scope: "sfcc.shopper-seo",
		isEnabled: () => true
	},
	{
		feature: "Passwordless login",
		scope: "sfcc.pwdless_login",
		isEnabled: (app) => isFeatureEnabled(app, "passwordlessLogin")
	},
	{
		feature: "Passkey login",
		scope: "sfcc.pwdless_login",
		isEnabled: (app) => isFeatureEnabled(app, "passkey")
	}
];
/** True when `app.features.<name>.enabled` is `true` in the loaded config. */
function isFeatureEnabled(app, name) {
	return app.features?.[name]?.enabled === true;
}
/**
* Load the `app` section of the project's `config.server.ts` (static defaults; runtime
* `PUBLIC__app__*` overrides are not applied). Returns undefined when it cannot be read.
*/
async function loadAppConfig(projectDirectory) {
	const configPath = resolve(projectDirectory, "config.server.ts");
	if (!existsSync(configPath)) return void 0;
	return (await importTypescript(configPath, { projectDirectory })).default?.app;
}
/** Enabled features whose required scope is absent from `scopes`. */
function findMissingFeatureScopes(app, scopes, requirements = FEATURE_SCOPE_REQUIREMENTS) {
	return requirements.filter((r) => r.isEnabled(app) && !scopes.includes(r.scope)).map(({ feature, scope }) => ({
		feature,
		scope
	}));
}
/** Warning text for one missing scope: the feature, the scope and how to fix it. */
function formatMissingScopeWarning({ feature, scope }, clientId) {
	return `SLAS client "${clientId}" is missing the ${scope} scope, which ${feature} needs.\nAdd ${scope} to the client's scopes (SLAS Admin API or the b2c CLI "slas client" commands), otherwise the feature's SCAPI calls fail with a scope error at runtime.`;
}

//#endregion
//#region src/hooks/operation-lifecycle.ts
const SFNEXT_BASE_CARTRIDGE = "app_storefrontnext_base";
const SFNEXT_NOTIFY_SCOPE = "c_sfnext_notify";
/**
* Oclif b2c:operation-lifecycle hook.
*
* Registers a post-deploy provider that checks whether the `c_sfnext_notify`
* SLAS scope is registered on the SLAS client after a `code:deploy` operation
* that includes `app_storefrontnext_base`.
*
* The check requires the operation context to supply `metadata.clientId` (the
* SLAS client ID to verify) along with the environment variables below. If any
* prerequisite is absent the check is skipped silently — it never blocks a deploy.
*
* After the `c_sfnext_notify` check it also warns, per enabled feature, when a scope that
* feature needs (see `FEATURE_SCOPE_REQUIREMENTS`) is missing from the client. Features are read
* from `config.server.ts` in the current working directory; if it cannot be read the check is skipped.
*
* @env SFCC_SHORTCODE - SCAPI short code for the SLAS Admin API base URL (required for scope check)
* @env SFCC_TENANT_ID - Tenant ID for the SLAS Admin API request (required for scope check)
*/
const hook = function(_options) {
	return Promise.resolve({ providers: [{
		name: "sfnext-notify-scope-check",
		afterOperation: async (context, result) => {
			if (context.operationType !== "code:deploy" || !result.success) return;
			const { cartridges } = context.metadata;
			if (!Array.isArray(cartridges)) return;
			if (!cartridges.some((c) => {
				if (typeof c === "string") return c === SFNEXT_BASE_CARTRIDGE;
				if (typeof c === "object" && c !== null && "name" in c) return c.name === SFNEXT_BASE_CARTRIDGE;
				return false;
			})) return;
			const shortCode = process.env.SFCC_SHORTCODE;
			const tenantId = process.env.SFCC_TENANT_ID;
			const { clientId } = context.metadata;
			const oauthConfig = context.instance.auth.oauth;
			if (!shortCode || !tenantId || typeof clientId !== "string" || !oauthConfig || !oauthConfig.clientId || !oauthConfig.clientSecret) {
				this.debug("Email scope check skipped: missing SFCC_SHORTCODE, SFCC_TENANT_ID, metadata.clientId, or OAuth client secret");
				return;
			}
			try {
				const auth = resolveAuthStrategy({
					clientId: oauthConfig.clientId,
					clientSecret: oauthConfig.clientSecret
				}, { allowedMethods: ["client-credentials"] });
				const { data, error } = await createSlasClient({ shortCode }, auth).GET("/tenants/{tenantId}/clients/{clientId}", { params: { path: {
					tenantId,
					clientId
				} } });
				if (error || !data) {
					this.debug(`Email scope check skipped: SLAS GET failed for client "${clientId}"`);
					return;
				}
				const rawScopes = data.scopes;
				const scopes = Array.isArray(rawScopes) ? rawScopes : typeof rawScopes === "string" ? rawScopes.split(/[\s|]+/).filter(Boolean) : [];
				if (scopes.includes(SFNEXT_NOTIFY_SCOPE)) this.warn(`The ${SFNEXT_NOTIFY_SCOPE} scope is still registered on shopper client "${clientId}".\nThis scope must be moved to a dedicated private notify SLAS client.\nSee docs/README-EMAIL-CARTRIDGE.md for setup instructions.`);
				else this.debug(`Email scope check: ${SFNEXT_NOTIFY_SCOPE} correctly absent from shopper client "${clientId}".`);
				try {
					const app = await loadAppConfig(process.cwd());
					if (app) for (const missing of findMissingFeatureScopes(app, scopes)) this.warn(formatMissingScopeWarning(missing, clientId));
				} catch (err) {
					this.debug(`Feature scope check skipped: ${err instanceof Error ? err.message : String(err)}`);
				}
			} catch (err) {
				this.debug(`Email scope check failed: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
	}] });
};
var operation_lifecycle_default = hook;

//#endregion
export { operation_lifecycle_default as default };