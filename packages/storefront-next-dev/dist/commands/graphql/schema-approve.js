import { a as schemaFlag, i as commonFlags } from "../../flags.js";
import "../../schema-diff.js";
import { i as writeExceptions, n as approveExceptions, r as readExceptions, t as contractPaths } from "../../sync-schema.js";
import { Command, Flags } from "@oclif/core";
import { join } from "node:path";

//#region src/commands/graphql/schema-approve.ts
var SchemaApprove = class SchemaApprove extends Command {
	static description = "Approve the breaking GraphQL schema changes the last build found, so the next build accepts them as the new schema contract.";
	static examples = ["<%= config.bin %> <%= command.id %> --all --reason \"clients migrated\"", "<%= config.bin %> <%= command.id %> --path Query.legacy --path Mutation.oldCheckout"];
	static flags = {
		...commonFlags,
		schema: schemaFlag,
		all: Flags.boolean({
			description: "Approve every pending breaking change",
			default: false
		}),
		path: Flags.string({
			description: "Approve the pending changes on this schema coordinate, for example Query.legacy (repeatable)",
			multiple: true,
			default: []
		}),
		reason: Flags.string({ description: "Why the changes are acceptable; recorded in the exceptions file" })
	};
	async run() {
		const { flags } = await this.parse(SchemaApprove);
		const file = contractPaths(join(flags["project-directory"], flags.schema)).exceptions;
		const pending = readExceptions(file);
		if (pending.length === 0) this.error("No pending breaking changes. Run the build first to find them.");
		let approved;
		try {
			approved = approveExceptions(pending, {
				all: flags.all,
				paths: flags.path,
				reason: flags.reason
			});
		} catch (error) {
			this.error(error.message);
		}
		writeExceptions(file, approved);
		const count = approved.filter((entry) => entry.approved).length - pending.filter((entry) => entry.approved).length;
		this.log(count === 0 ? "Nothing new to approve; the selected changes are already approved." : `${count} breaking ${count === 1 ? "change" : "changes"} approved. Run the build again to accept them.`);
	}
};

//#endregion
export { SchemaApprove as default };