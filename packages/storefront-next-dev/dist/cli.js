import { n as assertVercelInitialized } from "./init.js";
import { spawnSync } from "node:child_process";
import { Runtime } from "@salesforce/storefront-next-runtime/runtime";

//#region src/runtimes/vercel/cli.ts
/**
* Environment for Vercel builds started by the CLI: selects the Vercel runtime for `getRuntime()`.
* `RUNTIME_TARGET` makes the selection explicit; `VERCEL` is what Vercel's own builds set.
*/
function vercelBuildEnv(base = process.env) {
	return {
		...base,
		RUNTIME_TARGET: Runtime.VERCEL,
		VERCEL: "1"
	};
}
/**
* Run the `vercel` CLI in the project directory with the Vercel runtime selected.
*
* @param options.cwd - Run in this directory instead of the project directory (the project is still checked)
* @throws When the project has not been initialized, `vercel` is not installed, or the command fails
*/
function runVercelCli(projectDirectory, args, options = {}) {
	assertVercelInitialized(projectDirectory);
	const result = spawnSync("vercel", args, {
		cwd: options.cwd ?? projectDirectory,
		stdio: "inherit",
		env: vercelBuildEnv()
	});
	if (result.error) throw new Error(`Could not run the Vercel CLI (${result.error.message}). Install it with \`npm i -g vercel\`.`);
	if (result.status !== 0) throw new Error(`\`vercel ${args.join(" ")}\` exited with code ${result.status}`);
}

//#endregion
export { runVercelCli as t };