import { o as resolveJsonMode, t as delegateToB2c } from "../../b2c.js";
import { Command, Flags } from "@oclif/core";

//#region src/commands/cloudflare/prune.ts
/**
* `sfnext cloudflare prune` — delete old Cloudflare bundle versions beyond the
* `keep` count, by delegating to `b2c edge prune` (see `./_shared/b2c`).
* `--confirm`/`--yes` are forwarded as-is; `b2c` refuses to prune without
* one of them.
*/
var Prune = class Prune extends Command {
	static description = "Delete old Cloudflare bundle versions beyond the `keep` count";
	static examples = [
		"<%= config.bin %> cloudflare prune --org-id acme_001 --keep 10 --yes",
		"<%= config.bin %> cloudflare prune --org-id acme_001 --confirm",
		"<%= config.bin %> cloudflare prune --org-id acme_001 --yes --json"
	];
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
		keep: Flags.integer({
			description: "Number of most-recent versions to keep",
			default: 20
		}),
		confirm: Flags.boolean({
			description: "Confirm the destructive prune",
			default: false
		}),
		yes: Flags.boolean({
			char: "y",
			description: "Skip the confirmation prompt (alias for --confirm)",
			default: false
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
		const { flags } = await this.parse(Prune);
		const json = resolveJsonMode({
			json: flags.json,
			plain: flags.plain
		});
		const b2cArgs = ["--keep", String(flags.keep)];
		if (flags["org-id"]) b2cArgs.push("--org-id", flags["org-id"]);
		if (flags.confirm) b2cArgs.push("--confirm");
		if (flags.yes) b2cArgs.push("--yes");
		if (!json && !flags.quiet) this.log(`Pruning versions (keeping ${flags.keep} most recent)...`);
		delegateToB2c(this, json, "prune", b2cArgs, {
			adminUrl: flags.url,
			adminSecret: flags["admin-secret"]
		}, (data) => {
			const deleted = Array.isArray(data.deleted) ? data.deleted : [];
			this.log(`  Kept:     ${String(data.kept ?? "")}`);
			this.log(`  Deleted:  ${deleted.length}`);
			for (const v of deleted) this.log(`    - ${v}`);
			this.log("\nPrune complete.");
		});
	}
};

//#endregion
export { Prune as default };