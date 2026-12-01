import { a as EXIT_USAGE, n as flagWasGiven, o as resolveJsonMode, t as delegateToB2c } from "../../b2c.js";
import { Command, Flags } from "@oclif/core";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

//#region src/commands/cloudflare/_shared/build-descriptor.ts
/** Stable identifier for this framework, as agreed with the platform team. */
const FRAMEWORK_ID = "storefront-next";
/** The runtime SDK package whose installed version is reported as `framework.runtimeVersion`. */
const RUNTIME_PACKAGE = "@salesforce/storefront-next-runtime";
/**
* ABI version to report alongside the framework descriptor. The platform
* team hasn't decided what this means or what value it should carry yet
* — leave it `undefined` (and omitted from the emitted JSON, see
* {@link buildDescriptor}) until a real value is confirmed. Never
* invent one.
*/
const ABI_VERSION = void 0;
/**
* `<dir>/node_modules/<pkg>/package.json` for `projectDir` and each of its
* ancestors, nearest first — Node's own package lookup order, minus the
* global folders (`NODE_PATH`, `~/.node_modules`, …), which aren't the
* customer's project.
*/
function runtimePackageJsonCandidates(projectDir) {
	const candidates = [];
	for (let dir = resolve(projectDir);; dir = dirname(dir)) {
		candidates.push(join(dir, "node_modules", RUNTIME_PACKAGE, "package.json"));
		if (dirname(dir) === dir) return candidates;
	}
}
/**
* Resolve `@salesforce/storefront-next-runtime`'s installed version from
* the *customer's* `node_modules` — never this SDK's own dependency tree
* — by walking up from `projectDir`.
*
* Reads `package.json` straight off disk rather than via
* `require.resolve('<pkg>/package.json')`: the runtime's `exports` map
* doesn't expose `./package.json`, so that subpath fails with
* `ERR_PACKAGE_PATH_NOT_EXPORTED`.
*
* @throws If the package can't be resolved from `projectDir`, or its
*   `package.json` has no `version` string. Never guesses at a version.
*/
function resolveRuntimeVersion(projectDir) {
	const pkgJsonPath = runtimePackageJsonCandidates(projectDir).find((candidate) => existsSync(candidate));
	if (pkgJsonPath === void 0) throw new Error(`Could not resolve "${RUNTIME_PACKAGE}" from ${projectDir}. Install it as a dependency of your project before running this command.`);
	const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
	if (typeof pkgJson.version !== "string" || pkgJson.version.length === 0) throw new Error(`"${RUNTIME_PACKAGE}/package.json" (resolved to ${pkgJsonPath}) has no "version" field.`);
	return pkgJson.version;
}
/**
* Build the `edge-build.json` descriptor for `projectDir`. Pure — callers
* decide what to do with the result (write it, inspect it in a test).
*
* @throws Propagates {@link resolveRuntimeVersion}'s error when the
*   runtime package can't be resolved.
*/
function buildDescriptor(projectDir) {
	return {
		schemaVersion: "1",
		framework: {
			frameworkId: FRAMEWORK_ID,
			runtimePackage: RUNTIME_PACKAGE,
			runtimeVersion: resolveRuntimeVersion(projectDir),
			...ABI_VERSION !== void 0 ? { abiVersion: ABI_VERSION } : {}
		}
	};
}
/** Write `descriptor` to `<buildDir>/edge-build.json`, pretty-printed with a trailing newline. */
function writeBuildDescriptor(buildDir, descriptor) {
	writeFileSync(resolve(buildDir, "edge-build.json"), `${JSON.stringify(descriptor, null, 2)}\n`, "utf8");
}

//#endregion
//#region src/commands/cloudflare/push.ts
/**
* `sfnext cloudflare push` — build the storefront for the Cloudflare runtime, then
* upload it as a new version via `b2c edge push`. The build step and the
* `build/server/index.js` existence check happen here, in-process;
* everything after `--from` — admin-flag resolution, provisioning
* warnings, asset/bundle collection, the upload itself — is the
* installed `b2c` CLI's `Cloudflare` plugin (see `./_shared/b2c`).
*/
var Push = class Push extends Command {
	static description = "Build the storefront for the Cloudflare runtime and upload it as a new version";
	static examples = [
		"<%= config.bin %> cloudflare push                                  # stage only (default)",
		"<%= config.bin %> cloudflare push --activate                       # stage + activate immediately",
		"<%= config.bin %> cloudflare push --tag v1.2.3 --uploaded-by ci",
		"<%= config.bin %> cloudflare push --org-id acme_001",
		"<%= config.bin %> cloudflare push -d ./my-project"
	];
	static flags = {
		"project-directory": Flags.string({
			char: "d",
			description: "Project directory",
			default: process.cwd()
		}),
		url: Flags.string({
			env: "ADMIN_URL",
			description: "Platform runtime URL (env: ADMIN_URL)"
		}),
		"admin-secret": Flags.string({
			description: "Admin secret for authentication (env: ADMIN_SECRET)",
			env: "ADMIN_SECRET"
		}),
		"org-id": Flags.string({
			description: "Organization ID (e.g. f_ecom_acme_001). Falls back to ORG_ID, then PUBLIC__app__commerce__api__organizationId.",
			env: "ORG_ID"
		}),
		activate: Flags.boolean({
			description: "Activate the uploaded version immediately (default: stage only)",
			default: false
		}),
		tag: Flags.string({ description: "Release tag for this upload (defaults to the git commit of the build output)" }),
		"uploaded-by": Flags.string({ description: "Who uploaded this bundle (defaults to $USER)" }),
		"skip-build": Flags.boolean({
			description: "Skip running `react-router build` before upload. Use when the build/ output is already up-to-date.",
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
		const { flags } = await this.parse(Push);
		const json = resolveJsonMode({
			json: flags.json,
			plain: flags.plain
		});
		const quiet = flags.quiet;
		const info = (msg) => {
			if (!json && !quiet) this.log(msg);
		};
		const projectDir = resolve(flags["project-directory"]);
		const buildDir = resolve(projectDir, "build");
		const serverDir = resolve(buildDir, "server");
		const clientDir = resolve(buildDir, "client");
		if (!flags["skip-build"]) {
			info("Building Cloudflare bundle...");
			const result = spawnSync("react-router", ["build"], {
				cwd: projectDir,
				stdio: json || quiet ? "pipe" : "inherit",
				env: {
					...process.env,
					RUNTIME_TARGET: "cloudflare"
				},
				shell: false
			});
			if (result.error) {
				const fallback = spawnSync("pnpm", [
					"exec",
					"react-router",
					"build"
				], {
					cwd: projectDir,
					stdio: json || quiet ? "pipe" : "inherit",
					env: {
						...process.env,
						RUNTIME_TARGET: "cloudflare"
					},
					shell: false
				});
				if (fallback.error || fallback.status !== 0) this.error(`Cloudflare build failed: ${fallback.error?.message ?? `exit ${fallback.status}`}`, { exit: 2 });
			} else if (result.status !== 0) this.error(`Cloudflare build failed with exit code ${result.status}`, { exit: 2 });
			info("✓ Cloudflare bundle built");
		}
		if (!existsSync(serverDir) || !existsSync(resolve(serverDir, "index.js"))) this.error("No build/server/index.js found. Run with --skip-build only when the build is already current.", { exit: 2 });
		if (!existsSync(clientDir)) this.error("No build/client/ directory found. Run with --skip-build only when the build is already current.", { exit: 2 });
		let descriptor;
		try {
			descriptor = buildDescriptor(projectDir);
		} catch (err) {
			this.error(err instanceof Error ? err.message : String(err), { exit: EXIT_USAGE });
		}
		writeBuildDescriptor(buildDir, descriptor);
		info("✓ Wrote edge-build.json");
		const b2cArgs = ["--from", buildDir];
		if (flags["org-id"]) b2cArgs.push("--org-id", flags["org-id"]);
		if (flags.activate) b2cArgs.push("--activate");
		if (flags.tag !== void 0) b2cArgs.push("--tag", flags.tag);
		if (flags["uploaded-by"] !== void 0) b2cArgs.push("--uploaded-by", flags["uploaded-by"]);
		info(`Uploading to ${flags["org-id"] ?? "the configured realm"}...`);
		delegateToB2c(this, json, "push", b2cArgs, {
			adminUrl: flags.url,
			adminSecret: flags["admin-secret"]
		}, (data) => {
			const orgId = String(data.orgId ?? "");
			const versionId = String(data.versionId ?? "");
			const active = data.active === true;
			this.log(`\nPushed ${versionId} to ${orgId}${active ? " (active)" : " (staged)"}`);
			this.log(`  Assets:       ${typeof data.assetsCount === "number" ? data.assetsCount : 0}`);
			if (typeof data.tag === "string") this.log(`  Tag:          ${data.tag}`);
			this.log(`  Uploaded by:  ${String(data.uploadedBy ?? "")}`);
			if (!active) {
				const urlFlag = flagWasGiven(this.argv, "url") ? ` --url ${flags.url}` : "";
				this.log(`\nActivate it with: ${this.config.bin} cloudflare activate ${versionId} --org-id ${orgId}${urlFlag}`);
			}
		});
	}
};

//#endregion
export { Push as default };