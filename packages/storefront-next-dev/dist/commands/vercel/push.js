import { i as commonFlags } from "../../flags.js";
import "../../init.js";
import { t as runVercelCli } from "../../cli.js";
import { Command, Flags } from "@oclif/core";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import os from "node:os";

//#region src/runtimes/vercel/stage.ts
function gitRoot(directory) {
	const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
		cwd: directory,
		encoding: "utf8"
	});
	return result.status === 0 ? fs.realpathSync.native(result.stdout.trim()) : void 0;
}
/** Repository-root-relative files referenced by the `filePathMap` of every function in the build output. */
function functionFiles(outputDirectory) {
	const functionsDirectory = path.join(outputDirectory, "functions");
	if (!fs.existsSync(functionsDirectory)) return [];
	const files = /* @__PURE__ */ new Set();
	for (const entry of fs.readdirSync(functionsDirectory, {
		recursive: true,
		encoding: "utf8"
	})) {
		if (path.basename(entry) !== ".vc-config.json") continue;
		const config = JSON.parse(fs.readFileSync(path.join(functionsDirectory, entry), "utf8"));
		for (const file of Object.values(config.filePathMap ?? {})) files.add(file);
	}
	return [...files];
}
/**
* When the project is a subdirectory of a git repository (a monorepo checkout), Vercel records function
* files relative to the repository root, and `vercel deploy --prebuilt` cannot find them from the project
* directory. Copy exactly those files, the build output and the project link into a temporary directory
* outside any repository so the deploy can run there.
*
* @returns The staged directory, or `undefined` when the project is its own repository root (no staging needed)
* @throws When a file referenced by the build output does not exist
*/
function stageMonorepoDeploy(projectDirectory) {
	const project = fs.realpathSync.native(projectDirectory);
	const root = gitRoot(project);
	if (!root || root === project) return;
	const outputDirectory = path.join(project, ".vercel", "output");
	const files = functionFiles(outputDirectory);
	if (files.length === 0) return;
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sfnext-vercel-"));
	const cleanup = () => fs.rmSync(directory, {
		recursive: true,
		force: true
	});
	try {
		for (const file of files) {
			const source = path.join(root, file);
			if (!fs.existsSync(source) && !fs.lstatSync(source, { throwIfNoEntry: false })) throw new Error(`The build output references ${file}, which does not exist. Run the build again.`);
			fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
			fs.cpSync(source, path.join(directory, file), {
				recursive: true,
				verbatimSymlinks: true
			});
		}
		fs.cpSync(outputDirectory, path.join(directory, ".vercel", "output"), {
			recursive: true,
			verbatimSymlinks: true
		});
		fs.copyFileSync(path.join(project, ".vercel", "project.json"), path.join(directory, ".vercel", "project.json"));
	} catch (error) {
		cleanup();
		throw error;
	}
	return {
		directory,
		cleanup
	};
}

//#endregion
//#region src/commands/vercel/push.ts
/**
* `sfnext vercel push` (alias `vercel deploy`) — build for Vercel, then deploy the prebuilt output.
*/
var VercelPush = class VercelPush extends Command {
	static description = "Build the storefront for Vercel and push it (wraps vercel build + vercel deploy --prebuilt)";
	static aliases = ["vercel:deploy"];
	static examples = [
		"<%= config.bin %> <%= command.id %>",
		"<%= config.bin %> <%= command.id %> --prod",
		"<%= config.bin %> <%= command.id %> --prod --skip-domain"
	];
	static flags = {
		...commonFlags,
		prod: Flags.boolean({
			description: "Deploy to production",
			default: false
		}),
		"skip-domain": Flags.boolean({
			description: "Production only: do not assign the production domain (promote later with `vercel promote`)",
			default: false,
			dependsOn: ["prod"]
		}),
		"skip-build": Flags.boolean({
			description: "Deploy the existing .vercel/output without rebuilding",
			default: false
		})
	};
	async run() {
		const { flags } = await this.parse(VercelPush);
		const dir = flags["project-directory"];
		const prod = flags.prod ? ["--prod"] : [];
		try {
			if (!flags["skip-build"]) runVercelCli(dir, ["build", ...prod]);
			const deployArgs = [
				"deploy",
				"--prebuilt",
				...prod,
				...flags["skip-domain"] ? ["--skip-domain"] : []
			];
			const staged = stageMonorepoDeploy(dir);
			try {
				runVercelCli(dir, deployArgs, { cwd: staged?.directory });
			} finally {
				staged?.cleanup();
			}
		} catch (error) {
			this.error(error instanceof Error ? error.message : String(error));
		}
	}
};

//#endregion
export { VercelPush as default };