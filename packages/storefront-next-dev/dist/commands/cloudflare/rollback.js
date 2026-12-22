import { i as formatSyncWarning, o as resolveJsonMode, r as formatSyncSummary, t as delegateToB2c } from "../../b2c.js";
import { Args, Command, Flags } from "@oclif/core";

//#region src/commands/cloudflare/rollback.ts
/**
* `sfnext cloudflare rollback` — revert the active Cloudflare bundle to the previous
* version (or an explicit one) by delegating to `b2c edge rollback` (see
* `./_shared/b2c`).
*/
var Rollback = class Rollback extends Command {
	static description = "Revert the active Cloudflare bundle to the previous version (or an explicit one)";
	static examples = [
		"<%= config.bin %> cloudflare rollback --org-id acme_001",
		"<%= config.bin %> cloudflare rollback v-20260429-xyz987 --org-id acme_001",
		"<%= config.bin %> cloudflare rollback --org-id acme_001 --to v-20260429-xyz987"
	];
	static args = { version: Args.string({
		name: "version",
		description: "Explicit version ID to roll back to (positional; equivalent to --to). Omit to revert to the previous active.",
		required: false
	}) };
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
		to: Flags.string({ description: "Version ID to revert to (alternative to positional arg)." }),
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
		const { args, flags } = await this.parse(Rollback);
		const json = resolveJsonMode({
			json: flags.json,
			plain: flags.plain
		});
		const b2cArgs = [];
		if (args.version !== void 0) b2cArgs.push(args.version);
		if (flags.to !== void 0) b2cArgs.push("--to", flags.to);
		if (flags["org-id"]) b2cArgs.push("--org-id", flags["org-id"]);
		const to = args.version ?? flags.to;
		if (!json && !flags.quiet) this.log(`Rolling back${to ? ` to ${to}` : " to previous active"}...`);
		delegateToB2c(this, json, "rollback", b2cArgs, {
			adminUrl: flags.url,
			adminSecret: flags["admin-secret"]
		}, (data) => {
			const activeVersion = String(data.activeVersion ?? "");
			const previousVersion = data.previousVersion === null || data.previousVersion === void 0 ? "(none)" : String(data.previousVersion);
			const sync = data.sync;
			this.log(`  Active now:      ${activeVersion}`);
			this.log(`  Previous active: ${previousVersion}`);
			this.log(`  Config vars:     ${formatSyncSummary(sync)}`);
			const warning = formatSyncWarning(sync, activeVersion);
			if (warning !== void 0) this.warn(warning);
			this.log("\nRollback complete.");
		});
	}
};

//#endregion
export { Rollback as default };