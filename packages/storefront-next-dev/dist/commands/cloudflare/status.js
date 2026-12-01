import { o as resolveJsonMode, t as delegateToB2c } from "../../b2c.js";
import { Command, Flags } from "@oclif/core";

//#region src/commands/cloudflare/status.ts
/**
* `sfnext cloudflare status` — provisioning, active release, SCAPI health, and
* recent versions for one realm, by delegating to `b2c edge status` (see
* `./_shared/b2c`). Provisioning completeness is reported entirely
* through the response's `warnings[]` (relayed to stderr by
* `delegateToB2c` before this command's own rendering runs) rather than
* dedicated fields.
*/
var Status = class Status extends Command {
	static description = "Cloudflare deployment status — provisioning, active release, SCAPI health, recent versions.";
	static examples = [
		"<%= config.bin %> cloudflare status",
		"<%= config.bin %> cloudflare status --org-id acme_001",
		"<%= config.bin %> cloudflare status --json"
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
		json: Flags.boolean({
			description: "Print the raw JSON response instead of a formatted summary",
			default: false
		}),
		plain: Flags.boolean({
			description: "Force human-readable line-by-line output.",
			default: false
		}),
		quiet: Flags.boolean({
			char: "q",
			description: "Suppress informational stderr output (errors still surface).",
			default: false
		})
	};
	async run() {
		const { flags } = await this.parse(Status);
		const json = resolveJsonMode({
			json: flags.json,
			plain: flags.plain
		});
		const b2cArgs = [];
		if (flags["org-id"]) b2cArgs.push("--org-id", flags["org-id"]);
		delegateToB2c(this, json, "status", b2cArgs, {
			adminUrl: flags.url,
			adminSecret: flags["admin-secret"]
		}, (data) => {
			this.renderPlainSnapshot(data.snapshot ?? {});
		});
	}
	/**
	* Plain-mode snapshot — sectioned line-by-line output.
	*/
	renderPlainSnapshot(status) {
		this.log("Cloudflare Runtime Status");
		this.log("─".repeat(40));
		this.log(`  Environment:  ${String(status.environment ?? "unknown")}`);
		this.log(`  Enabled:      ${status.enabled === false ? "no (kill-switch active)" : "yes"}`);
		if (typeof status.opsBuildCommit === "string") this.log(`  Platform:     ${status.opsBuildCommit}`);
		const scapi = status.scapi;
		if (scapi?.health) {
			const marker = scapi.health === "healthy" ? "[ok]" : scapi.health === "degraded" ? "[degraded]" : "[unknown]";
			this.log(`  SCAPI:        ${marker} ${scapi.health}${scapi.detail ? ` (${scapi.detail})` : ""}`);
		}
		if (status.orgId !== void 0 || status.sites !== void 0 || status.defaultSiteId !== void 0 || status.shortCode !== void 0 || status.scapiBaseUrl !== void 0 || status.slasClientId !== void 0) {
			this.log("");
			this.log("  Realm:");
			if (status.orgId) this.log(`    Org ID:      ${String(status.orgId)}`);
			if (Array.isArray(status.sites) && status.sites.length > 0) this.log(`    Sites:       ${status.sites.join(", ")}`);
			if (status.defaultSiteId) this.log(`    Default:     ${String(status.defaultSiteId)}`);
			if (status.scapiBaseUrl) this.log(`    SCAPI:       ${String(status.scapiBaseUrl)}`);
			if (status.shortCode) this.log(`    Short code:  ${String(status.shortCode)}`);
			if (status.slasClientId) this.log(`    SLAS client: ${String(status.slasClientId)}`);
		}
		this.log("");
		if (typeof status.activeVersion === "string") this.log(`  Active Release:  ${status.activeVersion}`);
		else this.log("  Active Release:  (none — no version activated for this realm)");
		if (status.lastPushedAt !== void 0 || status.stagedVersions !== void 0) {
			this.log("");
			this.log("  Releases:");
			if (typeof status.lastPushedAt === "number") this.log(`    Last push:   ${new Date(status.lastPushedAt).toISOString()}`);
			if (typeof status.stagedVersions === "number") {
				const plural = status.stagedVersions === 1 ? "version" : "versions";
				this.log(`    Staged:      ${status.stagedVersions} ${plural} not yet activated`);
			}
		}
		if (Array.isArray(status.recentVersions) && status.recentVersions.length > 0) {
			this.log("");
			this.log("  Recent Versions:");
			for (const entry of status.recentVersions) {
				const marker = status.activeVersion === entry.versionId ? " *" : "";
				const uploadedAt = typeof entry.uploadedAt === "number" ? new Date(entry.uploadedAt).toISOString() : "";
				this.log(`    ${String(entry.versionId ?? "")}${marker}  ${uploadedAt}`);
			}
		}
	}
};

//#endregion
export { Status as default };