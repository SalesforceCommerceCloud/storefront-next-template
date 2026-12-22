import "../../package.js";
import "../../logger.js";
import "../../logger2.js";
import "../../constants.js";
import { n as aggregateProjectExtensionLocales } from "../../aggregate-extension-locales.js";
import { i as commonFlags } from "../../flags.js";
import { Command, Flags } from "@oclif/core";

//#region src/commands/locales/aggregate-extensions.ts
var AggregateExtensions = class AggregateExtensions extends Command {
	static description = "Aggregate extension translation files into per-locale barrel files";
	static examples = [
		"<%= config.bin %> <%= command.id %>",
		"<%= config.bin %> <%= command.id %> -d ./my-project",
		"<%= config.bin %> <%= command.id %> --silent"
	];
	static flags = {
		...commonFlags,
		silent: Flags.boolean({
			description: "Suppress output",
			default: false
		})
	};
	async run() {
		const { flags } = await this.parse(AggregateExtensions);
		await aggregateProjectExtensionLocales({
			projectDirectory: flags["project-directory"],
			silent: flags.silent
		});
	}
};

//#endregion
export { AggregateExtensions as default };