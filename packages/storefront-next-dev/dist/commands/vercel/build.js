import { i as commonFlags } from "../../flags.js";
import "../../init.js";
import { t as runVercelCli } from "../../cli.js";
import { Command, Flags } from "@oclif/core";

//#region src/commands/vercel/build.ts
/**
* `sfnext vercel build` — build the storefront into `.vercel/output` with the Vercel runtime selected.
*/
var VercelBuild = class VercelBuild extends Command {
	static description = "Build the storefront for Vercel (wraps `vercel build`)";
	static examples = ["<%= config.bin %> <%= command.id %>", "<%= config.bin %> <%= command.id %> --prod"];
	static flags = {
		...commonFlags,
		prod: Flags.boolean({
			description: "Build with production environment variables",
			default: false
		})
	};
	async run() {
		const { flags } = await this.parse(VercelBuild);
		try {
			runVercelCli(flags["project-directory"], ["build", ...flags.prod ? ["--prod"] : []]);
		} catch (error) {
			this.error(error instanceof Error ? error.message : String(error));
		}
	}
};

//#endregion
export { VercelBuild as default };