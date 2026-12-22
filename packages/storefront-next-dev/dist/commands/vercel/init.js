import { i as commonFlags } from "../../flags.js";
import { r as initVercel, t as VERCEL_CONFIG_FILE } from "../../init.js";
import { Command, Flags } from "@oclif/core";

//#region src/commands/vercel/init.ts
/**
* `sfnext vercel init` — prepares a project for Vercel. Required before any build that targets Vercel.
*/
var VercelInit = class VercelInit extends Command {
	static description = `Prepare the project for Vercel: write ${VERCEL_CONFIG_FILE} and ignore local Vercel files`;
	static examples = ["<%= config.bin %> <%= command.id %>", "<%= config.bin %> <%= command.id %> -d ./my-project"];
	static flags = {
		...commonFlags,
		force: Flags.boolean({
			description: `Overwrite an existing ${VERCEL_CONFIG_FILE} that is not a Storefront Next config`,
			default: false
		})
	};
	async run() {
		const { flags } = await this.parse(VercelInit);
		let result;
		try {
			result = initVercel({
				projectDirectory: flags["project-directory"],
				force: flags.force
			});
		} catch (error) {
			this.error(error instanceof Error ? error.message : String(error));
		}
		this.log(result.configWritten ? `Wrote ${VERCEL_CONFIG_FILE}.` : `${VERCEL_CONFIG_FILE} is already set up.`);
		if (result.gitignoreAdded.length > 0) this.log(`Added to .gitignore: ${result.gitignoreAdded.join(", ")}`);
		this.log("Next: install @vercel/react-router in the project (`pnpm add @vercel/react-router`), commit, then build with `sfnext vercel build` or let Vercel build on push.");
	}
};

//#endregion
export { VercelInit as default };