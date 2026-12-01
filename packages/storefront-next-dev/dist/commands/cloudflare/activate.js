import { i as formatSyncWarning, o as resolveJsonMode, r as formatSyncSummary, t as delegateToB2c } from "../../b2c.js";
import { Args, Command, Flags } from "@oclif/core";

//#region src/commands/cloudflare/activate.ts
/**
* `sfnext cloudflare activate` — activate a previously-uploaded (staged)
* version for one realm by delegating to `b2c edge activate` (see
* `./_shared/b2c`). The version (positional or `--version`) and `--org-id`
* are forwarded as-is; `b2c` validates them and resolves `--org-id`'s own
* fallback chain when it's omitted here.
*/
var Activate = class Activate extends Command {
	static description = "Activate a previously-uploaded (staged) Cloudflare bundle version";
	static examples = [
		"<%= config.bin %> cloudflare activate v042 --org-id acme_001",
		"<%= config.bin %> cloudflare activate --org-id acme_001 --version v042",
		"<%= config.bin %> cloudflare activate v042 --org-id acme_001 --json"
	];
	static args = { version: Args.string({
		name: "version",
		description: "Version ID to activate (positional; equivalent to --version)",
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
		version: Flags.string({ description: "Version ID to activate (alternative to positional arg)" }),
		json: Flags.boolean({
			description: "Emit structured JSON and use canonical exit codes (auto-enabled when stdout is piped).",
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
		const { args, flags } = await this.parse(Activate);
		const json = resolveJsonMode({
			json: flags.json,
			plain: flags.plain
		});
		const b2cArgs = [];
		if (args.version !== void 0) b2cArgs.push(args.version);
		if (flags.version !== void 0) b2cArgs.push("--version", flags.version);
		if (flags["org-id"]) b2cArgs.push("--org-id", flags["org-id"]);
		const version = args.version ?? flags.version;
		if (!json && !flags.quiet) this.log(`Activating ${version ?? "(unspecified version)"}...`);
		delegateToB2c(this, json, "activate", b2cArgs, {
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
			this.log("\nActivate complete.");
		});
	}
};

//#endregion
export { Activate as default };