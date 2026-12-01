import { o as resolveJsonMode, t as delegateToB2c } from "../../b2c.js";
import { Command, Flags } from "@oclif/core";

//#region src/commands/cloudflare/clear-cache.ts
/**
* `sfnext cloudflare clear-cache` — clear one realm's Cloudflare caches by
* delegating to `b2c edge clear-cache` (see `./_shared/b2c`). Always
* clears the whole realm — there is no partial/shell-only mode.
*/
var ClearCache = class ClearCache extends Command {
	static description = "Clear one realm's Cloudflare caches and report what was and was not cleared";
	static examples = ["<%= config.bin %> cloudflare clear-cache --org-id acme_001", "<%= config.bin %> cloudflare clear-cache --org-id acme_001 --json"];
	static flags = {
		url: Flags.string({
			env: "ADMIN_URL",
			description: "Platform runtime URL (env: ADMIN_URL)"
		}),
		"admin-secret": Flags.string({
			description: "Admin secret for authentication (env: ADMIN_SECRET)",
			env: "ADMIN_SECRET"
		}),
		"org-id": Flags.string({
			description: "Organization ID (e.g. acme_001 or f_ecom_acme_001)",
			env: "ORG_ID"
		}),
		json: Flags.boolean({
			description: "Emit structured JSON and use canonical exit codes.",
			default: false
		}),
		plain: Flags.boolean({
			description: "Force human-readable output even when stdout is piped/redirected.",
			default: false
		}),
		quiet: Flags.boolean({
			char: "q",
			description: "Suppress informational stderr output (errors still surface).",
			default: false
		})
	};
	async run() {
		const { flags } = await this.parse(ClearCache);
		const json = resolveJsonMode({
			json: flags.json,
			plain: flags.plain
		});
		const b2cArgs = [];
		if (flags["org-id"]) b2cArgs.push("--org-id", flags["org-id"]);
		if (!json && !flags.quiet) this.log("Clearing Cloudflare caches...");
		delegateToB2c(this, json, "clear-cache", b2cArgs, {
			adminUrl: flags.url,
			adminSecret: flags["admin-secret"]
		}, (data) => {
			this.log(`Realm Cache Cleared — ${String(data.realmId ?? "")}`);
			this.log("─".repeat(60));
			this.log(`  Epoch:        cache:realm:${String(data.realmId ?? "")} → ${String(data.epoch ?? "")}`);
			const propagationMs = typeof data.propagationMs === "number" ? data.propagationMs : 0;
			this.log(`  Propagation:  every isolate within ~${Math.round(propagationMs / 1e3)}s`);
			this.log("");
			this.log("Cleared");
			for (const entry of Array.isArray(data.cleared) ? data.cleared : []) this.log(`  ${String(entry.cache ?? "")} (${String(entry.mechanism ?? "")}) — ${String(entry.reach ?? "")}`);
			this.log("");
			this.log("Not Cleared");
			for (const entry of Array.isArray(data.excluded) ? data.excluded : []) this.log(`  ${String(entry.cache ?? "")} — ${String(entry.reason ?? "")}`);
		});
	}
};

//#endregion
export { ClearCache as default };