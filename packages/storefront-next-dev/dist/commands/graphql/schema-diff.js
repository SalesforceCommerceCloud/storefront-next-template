import { a as schemaFlag, i as commonFlags } from "../../flags.js";
import { n as hasInspector, t as diffSdl } from "../../schema-diff.js";
import { Command, Flags } from "@oclif/core";
import fs from "node:fs";
import { join, sep } from "node:path";
import { execFileSync } from "node:child_process";

//#region src/graphql/schema-report.ts
/** The lowest level that fails the check: `breaking`, `dangerous` (breaking too), or `none` (report only). */
const FAIL_ON_LEVELS = [
	"breaking",
	"dangerous",
	"none"
];
const REPORT_FORMATS = [
	"text",
	"markdown",
	"json"
];
const ORDER = [
	"BREAKING",
	"DANGEROUS",
	"NON_BREAKING"
];
const FAILING = {
	breaking: ["BREAKING"],
	dangerous: ["BREAKING", "DANGEROUS"],
	none: []
};
function renderText(changes) {
	if (changes.length === 0) return "No schema changes.";
	return changes.map((change) => `${change.level.padEnd(12)} ${change.message}`).join("\n");
}
function renderMarkdown(changes) {
	if (changes.length === 0) return "### GraphQL schema changes\n\nNo schema changes.";
	const count = (level) => changes.filter((change) => change.level === level).length;
	const lines = changes.map((change) => `- **${change.level}** ${change.path ? `\`${change.path}\`: ` : ""}${change.message}`);
	return [
		"### GraphQL schema changes",
		"",
		`Breaking changes: ${count("BREAKING")} · Dangerous: ${count("DANGEROUS")} · Non-breaking: ${count("NON_BREAKING")}`,
		"",
		...lines
	].join("\n");
}
/**
* Diffs two schemas and renders the result.
* @param options.baseSdl - The accepted schema (for example from the target branch).
* @param options.headSdl - The schema the change proposes.
* @param options.failOn - The lowest level that sets `failed`.
* @param options.format - `text`, `markdown` or `json`.
* @throws {Error} When `@graphql-inspector/core` is not installed or an SDL text does not parse.
*/
async function compareSchemas(options) {
	const { baseSdl, headSdl, failOn, format } = options;
	const changes = (await diffSdl(baseSdl, headSdl)).sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level));
	const failed = changes.some((change) => FAILING[failOn].includes(change.level));
	return {
		changes,
		failed,
		output: format === "json" ? JSON.stringify({
			failOn,
			failed,
			changes
		}, null, 2) : format === "markdown" ? renderMarkdown(changes) : renderText(changes)
	};
}
/** The first line git printed on stderr, or the error's own message. */
function gitFailure(error) {
	const stderr = error.stderr;
	return (typeof stderr === "string" && stderr.trim() ? stderr : error instanceof Error ? error.message : String(error)).trim().split("\n")[0];
}
/** Large enough for any schema; the default 1 MiB would fail on a big one. */
const MAX_SCHEMA_BYTES = 64 * 1024 * 1024;
/**
* The content of `file` at git ref `ref`, or `undefined` when the ref exists but has no such file (a new schema).
* @param options.ref - A commit-ish that is fetched into the repository; not a value that starts with `-`.
* @param options.file - Path relative to `cwd`, with either separator on Windows.
* @param options.cwd - Directory inside the repository that `file` is relative to.
* @throws {Error} When the ref is not available (not fetched, mistyped, not a repository, git missing) or the file cannot
* be read. Only an absent file means there is nothing to compare, so a failing check never passes by accident.
*/
function readBaseSchema(options) {
	const { ref, file, cwd } = options;
	const spec = file.split(sep).join("/");
	if (ref.startsWith("-")) throw new Error(`Invalid base ref "${ref}"`);
	const git = (args, extra = {}) => String(execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		],
		...extra
	}));
	try {
		git([
			"rev-parse",
			"--verify",
			`${ref}^{commit}`
		]);
	} catch (error) {
		throw new Error(`Base ref "${ref}" is not available (${gitFailure(error)}). Fetch it first, for example: git fetch --depth=1 origin <branch>`);
	}
	const entry = git([
		"ls-tree",
		ref,
		"--",
		`./${spec}`
	]).trim();
	if (entry === "") return void 0;
	if (!/^\d+ blob /.test(entry)) throw new Error(`${ref}:${file} is not a file`);
	try {
		return git(["show", `${ref}:./${spec}`], { maxBuffer: MAX_SCHEMA_BYTES }).replace(/\r\n/g, "\n");
	} catch (error) {
		throw new Error(`Cannot read ${ref}:${file}: ${gitFailure(error)}`);
	}
}

//#endregion
//#region src/commands/graphql/schema-diff.ts
var SchemaDiff = class SchemaDiff extends Command {
	static description = "Compare the GraphQL schema contract with the one on a git ref and fail on breaking changes. Needs @graphql-inspector/core.";
	static examples = [
		"<%= config.bin %> <%= command.id %> --base origin/main",
		"<%= config.bin %> <%= command.id %> --base origin/main --format markdown",
		"<%= config.bin %> <%= command.id %> --base origin/main --fail-on none"
	];
	static flags = {
		...commonFlags,
		base: Flags.string({
			description: "Git ref that holds the accepted schema, for example origin/main; it must be fetched (in CI: git fetch --depth=1 origin <branch>)",
			required: true
		}),
		schema: schemaFlag,
		"fail-on": Flags.option({
			description: "Lowest change level that fails the command; none reports only, for projects that approve breaking changes another way",
			options: FAIL_ON_LEVELS,
			default: "breaking"
		})(),
		format: Flags.option({
			description: "Report format",
			options: REPORT_FORMATS,
			default: "text"
		})()
	};
	async run() {
		const { flags } = await this.parse(SchemaDiff);
		if (!await hasInspector()) this.error("@graphql-inspector/core is not installed. Add it to the project (pnpm add -D @graphql-inspector/core).");
		const projectDirectory = flags["project-directory"];
		const file = join(projectDirectory, flags.schema);
		if (!fs.existsSync(file)) this.error(`Schema file not found: ${file}`);
		let baseSdl;
		try {
			baseSdl = readBaseSchema({
				ref: flags.base,
				file: flags.schema,
				cwd: projectDirectory
			});
		} catch (error) {
			this.error(error.message);
		}
		if (baseSdl === void 0) {
			this.log(`No schema at ${flags.base}:${flags.schema}; nothing to compare (a new schema).`);
			return;
		}
		const { failed, output } = await compareSchemas({
			baseSdl,
			headSdl: fs.readFileSync(file, "utf8"),
			failOn: flags["fail-on"],
			format: flags.format
		});
		this.log(output);
		if (failed) this.exit(1);
	}
};

//#endregion
export { SchemaDiff as default };