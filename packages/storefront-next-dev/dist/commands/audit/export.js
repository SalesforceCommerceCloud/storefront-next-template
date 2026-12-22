import "../../package.js";
import { i as commonFlags } from "../../flags.js";
import "../../results.js";
import "../../runs.js";
import "../../playhouse.js";
import "../../schema.js";
import { i as AuditCommand, n as workspaceFlag, r as workspaceFor, t as text } from "../../flags2.js";
import { a as exportAuditPdf, n as PAPER_SIZES } from "../../export2.js";
import { Flags } from "@oclif/core";
import path from "node:path";

//#region src/commands/audit/export.ts
var Export = class Export extends AuditCommand {
	static hidden = true;
	static reportsUsage = false;
	static summary = "Export a finished audit report as a PDF";
	static description = "Prints the latest run's report (or --run's) to a PDF and prints the file's path. The PDF is written as audit-report.pdf to the run folder (beside the file, with --input) unless --out names another file. Uses the same Chromium as prepare, downloading it once if it is missing.";
	static examples = [
		"<%= config.bin %> <%= command.id %>",
		"<%= config.bin %> <%= command.id %> --paper a4 --out ./launch-review.pdf",
		"<%= config.bin %> <%= command.id %> --input ./audit-result.json"
	];
	static flags = {
		...commonFlags,
		workspace: workspaceFlag("The audit workspace; its latest run is exported unless --run names another", { exclusive: ["input"] }),
		input: text({
			exclusive: ["workspace", "run"],
			helpValue: "<file>",
			description: "A finished audit-result.json, exported on its own"
		}),
		run: text({
			helpValue: "<id>",
			description: "The run to export, e.g. 2026-10-14T10-26-00Z (default: latest)"
		}),
		out: text({
			helpValue: "<file>",
			description: "Where to write the PDF (default: <run>/audit-report.pdf)"
		}),
		paper: Flags.option({
			description: "Paper size",
			options: PAPER_SIZES,
			default: "letter"
		})()
	};
	async run() {
		const { flags } = await this.parse(Export);
		const file = await exportAuditPdf({
			...flags.input === void 0 ? { workspace: workspaceFor(flags) } : { input: path.resolve(flags.input) },
			run: flags.run,
			out: flags.out === void 0 ? void 0 : path.resolve(flags.out),
			paper: flags.paper,
			log: (message) => {
				this.logToStderr(message);
				return Promise.resolve();
			}
		});
		this.log(file);
	}
};

//#endregion
export { Export as default };