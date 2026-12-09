import "../package.js";
import "../logger.js";
import "../logger2.js";
import { n as getDefaultBuildDir, r as getDefaultMessage } from "../utils.js";
import "../format-with-project-biome.js";
import { i as SFNEXT_BASE_CARTRIDGE_OUTPUT_DIR, n as GENERATE_AND_DEPLOY_CARTRIDGE_ON_MRT_PUSH, o as buildMrtConfig, r as SFNEXT_BASE_CARTRIDGE_NAME, t as CARTRIDGES_BASE_DIR } from "../config.js";
import "../ts-import.js";
import { o as withLegacyMrtShortFlags, t as BUNDLE_VERSIONS } from "../flags.js";
import { n as createBundle, r as getBundleDependencies, t as toV2SsrParameters } from "../bundle-v2.js";
import { t as generateMetadata } from "../generate-cartridge.js";
import { Flags } from "@oclif/core";
import path from "path";
import fs from "fs-extra";
import fs$1 from "node:fs";
import path$1 from "node:path";
import { MrtCommand } from "@salesforce/b2c-tooling-sdk/cli";
import { createScriptsBackend, uploadCartridges } from "@salesforce/b2c-tooling-sdk/operations/code";
import { createBundleV2, createDeployment, createDeploymentScapi, mrtScapiUnavailableMessage, runMrtWithFallback, uploadBundle, uploadBundleScapi, uploadBundleV2, waitForDeploymentScapi, waitForEnv } from "@salesforce/b2c-tooling-sdk/operations/mrt";
import { DEFAULT_MRT_ORIGIN, createMrtClient } from "@salesforce/b2c-tooling-sdk/clients";

//#region src/stale-build.ts
/** Directories never scanned at any depth: dependencies and test fixtures/snapshots. */
const IGNORED_DIRECTORIES = new Set([
	"node_modules",
	"__tests__",
	"__mocks__",
	"__snapshots__"
]);
/**
* Directories skipped only at the project root. Deeper, a folder with one of these names can be real
* application code (e.g. `src/routes/docs/`, `src/features/coverage/`).
*/
const IGNORED_ROOT_DIRECTORIES = new Set([
	"docs",
	"e2e",
	"coverage",
	"storybook-static",
	"test-results",
	"playwright-report"
]);
/** Files that never affect the bundle at any depth: tests, stories, snapshots, tool by-products. */
const NON_BUNDLED_FILE = /\.(test|spec|stories)\.[cm]?[jt]sx?$|\.snap$|\.tsbuildinfo$|\.log$|^vite\.config\..+\.timestamp-/;
/**
* Files skipped only at the project root: Markdown, test-runner configs and licenses. Under `src/`
* Markdown can be bundled (`?raw` or MDX imports), so it still counts there.
*/
const NON_BUNDLED_ROOT_FILE = /\.(md|mdx|mdc)$|^vitest\..+|^lighthouserc\..+|^LICENSE(\.[A-Za-z]+)?$/;
/** Dot-files that are build inputs (`.env`, `.env.production`, ...); other dot-entries are skipped. */
const DOTFILE_INPUT = /^\.env(\..+)?$/;
/** Whether a directory entry is scanned as a possible build input. */
function isScanned(child, atRoot) {
	if (child.isSymbolicLink()) return false;
	if (child.name.startsWith(".")) return child.isFile() && DOTFILE_INPUT.test(child.name);
	if (child.isDirectory()) return !IGNORED_DIRECTORIES.has(child.name) && !(atRoot && IGNORED_ROOT_DIRECTORIES.has(child.name));
	if (!child.isFile()) return false;
	return !NON_BUNDLED_FILE.test(child.name) && !(atRoot && NON_BUNDLED_ROOT_FILE.test(child.name));
}
function mtimeOf(file) {
	try {
		return {
			file,
			mtimeMs: fs$1.lstatSync(file).mtimeMs
		};
	} catch {
		return;
	}
}
/**
* Newest file under directory `dir` by mtime; `undefined` when nothing is readable.
* `atRoot` marks the project root, where the root-only skip lists apply. Unreadable or vanished
* entries are ignored rather than failing the push.
*/
function newestFile(dir, atRoot = false, filter = true) {
	let children;
	try {
		children = fs$1.readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	let newest;
	for (const child of children) {
		if (filter ? !isScanned(child, atRoot) : child.isSymbolicLink()) continue;
		const childPath = path$1.join(dir, child.name);
		const candidate = child.isDirectory() ? newestFile(childPath, false, filter) : mtimeOf(childPath);
		if (candidate && (!newest || candidate.mtimeMs > newest.mtimeMs)) newest = candidate;
	}
	return newest;
}
/** Resolve symlinks in a root path so a symlinked project or build directory is still scanned. */
function realRoot(dir) {
	try {
		return fs$1.realpathSync(dir);
	} catch {
		return path$1.resolve(dir);
	}
}
/**
* Detect a build directory that is older than the project source it was built from.
*
* Scans the whole project directory, so any file the build can read counts (`src/`, `public/`,
* root configs, `.env*`, local Vite plugins, folders a project adds). Skipped: dot-files and
* dot-directories (except `.env*`), `node_modules`, `__tests__`/`__mocks__`/`__snapshots__` folders, files that never reach the bundle (tests, stories,
* snapshots, `*.tsbuildinfo`, logs), and at the project root only `docs`, `e2e`, test and report
* output folders, Markdown, and Vitest/Lighthouse configs. The build directory is not special-cased:
* its files can never be newer than itself. Editing another non-input file after building can still
* report a stale build; it is a warning unless `--strict`.
*
* `sfnext push` uploads whatever is already in the build directory and never builds, so a stale
* build silently ships old code.
*
* Deleted files and files reached through symlinks are not detected; running a tool that rewrites
* project files after the build (e.g. typecheck or codegen) also reads as stale. Symlinks inside the
* tree are not followed (the project and build roots themselves are resolved).
* mtimes change on `git checkout` and are not preserved by some CI artifact/cache restores, so a
* stale or fresh result is a heuristic, not proof.
*
* @returns The newest offending source file, or `undefined` when the build is current (or when
*   either side cannot be read, so the check never blocks a push on its own failure).
*/
function detectStaleBuild(projectDirectory, buildDirectory) {
	const build = newestFile(realRoot(buildDirectory), false, false);
	if (!build) return void 0;
	const root = realRoot(projectDirectory);
	const newestSource = newestFile(root, true);
	if (!newestSource || newestSource.mtimeMs <= build.mtimeMs) return void 0;
	return {
		sourceFile: path$1.relative(root, newestSource.file),
		sourceModified: new Date(newestSource.mtimeMs),
		buildModified: new Date(build.mtimeMs)
	};
}

//#endregion
//#region src/commands/push.ts
/** Options for the SDK's v2 bundler, shared by the legacy `--bundle-version 2` and SCAPI push paths. */
function toV2BundleOptions(options) {
	const { message, config, buildDirectory, projectDirectory } = options;
	return {
		message,
		ssrParameters: toV2SsrParameters(config.ssrParameters),
		ssrOnly: config.ssrOnly,
		ssrShared: config.ssrShared,
		bundleMetadata: { dependencies: getBundleDependencies(projectDirectory) },
		buildDirectory,
		projectDirectory,
		matchMode: "ignore_missing"
	};
}
/**
* MRT Push command - bundles an existing build directory and pushes it to Managed Runtime.
*
* This command does NOT build the project. Run `pnpm build` first; if any project file is newer than
* the build output, it warns (or fails with `--strict`) so a stale build is not shipped by accident.
*
* Inherits MRT flags from MrtCommand:
* - --api-key: MRT API key (env: MRT_API_KEY, fallback: SFCC_MRT_API_KEY)
* - --project/-p (alias --storefront/-s): MRT project slug (env: MRT_PROJECT, fallback: SFCC_MRT_PROJECT)
* - --environment/-e (aliases --target, -t): MRT target environment (env: MRT_ENVIRONMENT, fallbacks: SFCC_MRT_ENVIRONMENT, MRT_TARGET)
* - --cloud-origin/-u (alias -o): MRT cloud origin URL (env: MRT_CLOUD_ORIGIN, fallback: SFCC_MRT_CLOUD_ORIGIN)
* - --credentials-file/-c: Path to MRT credentials file (env: MRT_CREDENTIALS_FILE)
* - --mrt-backend: legacy (default), scapi, or auto (env: MRT_BACKEND, fallback: SFCC_MRT_BACKEND)
* - --config: Path to dw.json config file (env: SFCC_CONFIG)
* - --instance/-i: Named instance from config (env: SFCC_INSTANCE)
*
* The SCAPI backend (Storefront Deployments API) additionally reads OAuth flags/env:
* SFCC_CLIENT_ID, SFCC_CLIENT_SECRET (client credentials), SFCC_SHORTCODE, SFCC_TENANT_ID.
*/
var Push = class Push extends MrtCommand {
	static description = "Push an existing build to Managed Runtime (does not build; run your build first). Warns when source is newer than the build.";
	static examples = [
		"<%= config.bin %> <%= command.id %>",
		"<%= config.bin %> <%= command.id %> --project-directory ./my-project",
		"<%= config.bin %> <%= command.id %> --project my-project --environment staging",
		"<%= config.bin %> <%= command.id %> --wait",
		"<%= config.bin %> <%= command.id %> --mrt-backend scapi --environment staging --wait",
		"<%= config.bin %> <%= command.id %> --bundle-version 2 --environment staging"
	];
	static flags = {
		...withLegacyMrtShortFlags(MrtCommand.baseFlags),
		"build-directory": Flags.string({
			char: "b",
			description: "Build directory to push (default: auto-detected)"
		}),
		strict: Flags.boolean({
			description: "Fail instead of warning when any project file is newer than the build output (by modification time)",
			default: false
		}),
		message: Flags.string({
			char: "m",
			description: "Bundle message (default: git branch:commit)"
		}),
		wait: Flags.boolean({
			char: "w",
			description: "Wait for deployment to complete",
			default: false
		}),
		"bundle-version": Flags.string({
			description: "MRT bundle version for the legacy backend that uses the MRT API key authorization. Use 1 for the legacy format and 2 for the new format. Default is 1. The SCAPI backend always uses version 2.",
			options: [...BUNDLE_VERSIONS],
			default: "1"
		}),
		"project-slug": Flags.string({
			description: "DEPRECATED: Use --project instead",
			hidden: true
		})
	};
	async run() {
		const { flags } = await this.parse(Push);
		const projectDirectory = path.resolve(flags["project-directory"] || process.cwd());
		if (flags["project-slug"]) this.warn("Flag --project-slug is deprecated. Use --project instead.");
		const target = flags.environment || this.resolvedConfig.values.mrtEnvironment;
		if (flags.wait && !target) this.error("You must provide a target environment when using --wait (via --environment flag, MRT_ENVIRONMENT env var, or dw.json)");
		if (!fs.existsSync(projectDirectory)) this.error(`Project directory "${projectDirectory}" does not exist!`);
		const projectSlug = flags.project || flags["project-slug"] || this.resolvedConfig.values.mrtProject;
		if (!projectSlug || projectSlug.trim() === "") this.error("Project slug is required. Provide --project, set MRT_PROJECT env var, or configure mrtProject in dw.json");
		const buildDirectory = flags["build-directory"] ?? getDefaultBuildDir(projectDirectory);
		if (!fs.existsSync(buildDirectory)) this.error(`Build directory "${buildDirectory}" does not exist!`);
		const stale = detectStaleBuild(projectDirectory, buildDirectory);
		if (stale) {
			const detail = `Build output may be stale: ${JSON.stringify(stale.sourceFile)} was modified at ${stale.sourceModified.toISOString()}, after the build directory was last written (${stale.buildModified.toISOString()}). sfnext push does not build; run your build before pushing.`;
			if (flags.strict) this.error(detail);
			this.warn(detail);
		}
		if (GENERATE_AND_DEPLOY_CARTRIDGE_ON_MRT_PUSH) await this.generateAndDeployCartridge(projectDirectory);
		if (target) process.env.DEPLOY_TARGET = target;
		const { preference, scapiConnection, legacyAuth } = this.getMrtBackendContext();
		const config = await buildMrtConfig(buildDirectory, projectDirectory);
		const message = flags.message ?? getDefaultMessage(projectDirectory);
		this.log(`Creating bundle for project: ${projectSlug}`);
		if (target) this.log(`Target environment: ${target}`);
		const pushOptions = {
			message,
			config,
			buildDirectory,
			projectDirectory,
			projectSlug,
			target,
			bundleVersion: flags["bundle-version"]
		};
		const { value: result } = await runMrtWithFallback({
			preference,
			hasScapiConfig: Boolean(scapiConnection),
			canFallbackToLegacy: Boolean(legacyAuth),
			onFallback: (reason) => this.warn(`SCAPI MRT backend unavailable, using legacy MRT API: ${reason}`),
			onResolve: (backend) => this.logger.debug({ backend }, "[MRT] Pushing bundle via backend")
		}, {
			scapi: () => this.pushScapi(scapiConnection, pushOptions),
			legacy: () => this.pushLegacy(pushOptions)
		});
		this.log(`Bundle ${result.bundleId} uploaded`);
		for (const w of result.warnings) this.warn(w);
		if (flags.wait && target) {
			this.log(`Waiting for deployment to ${target}...`);
			if (result.backend === "scapi") {
				if (!scapiConnection || !result.deploymentId) {
					this.warn("SCAPI did not return a deployment ID; cannot wait for the deployment to complete.");
					return;
				}
				await waitForDeploymentScapi(scapiConnection, {
					storefrontId: projectSlug,
					environmentId: target,
					deploymentId: result.deploymentId,
					onPoll: (info) => this.log(`  ${target}: ${info.status} (${info.elapsedSeconds}s)`)
				});
			} else await this.waitLegacy(projectSlug, target);
			this.log(`Deployment complete — bundle ${result.bundleId} is live on ${target}`);
		}
	}
	supportsScapiMrt() {
		return true;
	}
	/** Upload a bundle (v1, or v2 with `--bundle-version 2`) through the legacy MRT Cloud API (API key auth). */
	async pushLegacy(options) {
		const { message, config, buildDirectory, projectDirectory, projectSlug, target, bundleVersion } = options;
		const origin = this.resolvedConfig.values.mrtOrigin || DEFAULT_MRT_ORIGIN;
		const auth = this.getMrtAuth();
		const client = createMrtClient({ origin }, auth);
		if (bundleVersion === "2") {
			const bundle$1 = await createBundleV2(toV2BundleOptions(options));
			this.log(`Uploading v2 bundle to ${origin}`);
			const uploaded = await uploadBundleV2(client, projectSlug, bundle$1);
			const warnings = [...uploaded.warnings];
			if (target) {
				const deployment = await createDeployment({
					projectSlug,
					targetSlug: target,
					bundleId: uploaded.bundleId,
					origin
				}, auth);
				warnings.push(...deployment.warnings ?? []);
			}
			return {
				backend: "legacy",
				bundleId: uploaded.bundleId,
				warnings
			};
		}
		const bundle = await createBundle({
			message,
			ssr_parameters: config.ssrParameters,
			ssr_only: config.ssrOnly,
			ssr_shared: config.ssrShared,
			buildDirectory,
			projectDirectory,
			projectSlug
		});
		this.log(`Uploading bundle to ${origin}`);
		const result = await uploadBundle(client, projectSlug, bundle, target);
		return {
			backend: "legacy",
			bundleId: result.bundleId,
			warnings: result.warnings ?? []
		};
	}
	/**
	* Upload a v2 bundle through the SCAPI Storefront Deployments API (OAuth), then
	* deploy it when a target is given (the SCAPI upload endpoint is upload-only).
	*/
	async pushScapi(conn, options) {
		if (!conn) throw new Error(mrtScapiUnavailableMessage());
		const { projectSlug, target } = options;
		const bundle = await createBundleV2(toV2BundleOptions(options));
		this.log(`Uploading bundle via SCAPI (${conn.shortCode})`);
		const uploaded = await uploadBundleScapi(conn, {
			storefrontId: projectSlug,
			bundle
		});
		if (!target) return {
			backend: "scapi",
			bundleId: uploaded.bundleId,
			warnings: uploaded.warnings
		};
		try {
			const deployment = await createDeploymentScapi(conn, {
				storefrontId: projectSlug,
				environmentId: target,
				bundleId: uploaded.bundleId
			});
			return {
				backend: "scapi",
				bundleId: uploaded.bundleId,
				warnings: uploaded.warnings,
				deploymentId: deployment.deploymentId
			};
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new Error(`Bundle ${uploaded.bundleId} uploaded but the deployment to ${target} failed: ${reason}`);
		}
	}
	async waitLegacy(projectSlug, target) {
		let lastState = "";
		await waitForEnv({
			projectSlug,
			slug: target,
			origin: this.resolvedConfig.values.mrtOrigin || DEFAULT_MRT_ORIGIN,
			onPoll: (info) => {
				if (info.state !== lastState) {
					lastState = info.state;
					this.log(`  ${target}: ${info.state} (${info.elapsedSeconds}s)`);
				}
			}
		}, this.getMrtAuth());
	}
	/**
	* Whether WebDAV can fall back to an Account Manager browser login (built-in public client)
	* when neither a WebDAV access key nor an API client is configured. Only for interactive
	* terminals, since the login waits for the browser; never in CI.
	*
	* Environment variables:
	* - `CI` (optional): when set (e.g. `true`), disables the browser login.
	* - `SFCC_AUTH_METHODS` (optional): when set, must include `user` (e.g. `basic,user`).
	*/
	canUseBrowserLoginForWebDav() {
		if (!process.stdin.isTTY || process.env.CI) return false;
		const authMethods = this.resolvedConfig.values.authMethods;
		return !authMethods || authMethods.includes("user");
	}
	/**
	* Generate and deploy cartridge metadata to B2C instance.
	* This is a pre-MRT-push step that ensures Page Designer metadata is current.
	*/
	async generateAndDeployCartridge(projectDirectory) {
		const metadataDir = path.join(projectDirectory, CARTRIDGES_BASE_DIR, SFNEXT_BASE_CARTRIDGE_OUTPUT_DIR);
		try {
			this.log("Generating cartridge metadata before MRT push...");
			if (!fs.existsSync(metadataDir)) fs.mkdirSync(metadataDir, { recursive: true });
			await generateMetadata(projectDirectory, metadataDir);
			this.log("Cartridge metadata generated successfully!");
			this.log("Deploying cartridge to Commerce Cloud...");
			if (!this.resolvedConfig.hasB2CInstanceConfig()) {
				this.warn("B2C instance not configured, skipping cartridge deployment");
				return;
			}
			const browserLogin = this.canUseBrowserLoginForWebDav();
			if (!this.resolvedConfig.hasBasicAuthConfig() && !this.resolvedConfig.hasOAuthConfig()) {
				if (!browserLogin) {
					this.warn("WebDAV credentials not configured, skipping cartridge deployment");
					return;
				}
				this.log("No WebDAV credentials configured, using Account Manager browser sign-in...");
			}
			const instance = this.resolvedConfig.createB2CInstance({ defaultWebDavClient: browserLogin });
			if (!instance.config.codeVersion) {
				const activeVersion = await createScriptsBackend({ instance }).getActiveCodeVersion();
				if (!activeVersion?.id) {
					this.warn("No active code version found, skipping cartridge deployment");
					return;
				}
				instance.config.codeVersion = activeVersion.id;
				this.log(`Using active code version "${activeVersion.id}"`);
			}
			await uploadCartridges(instance, [{
				name: SFNEXT_BASE_CARTRIDGE_NAME,
				src: path.join(projectDirectory, CARTRIDGES_BASE_DIR, SFNEXT_BASE_CARTRIDGE_NAME),
				dest: SFNEXT_BASE_CARTRIDGE_NAME
			}], { ignoreDirs: this.resolvedConfig.values.cartridgeIgnoreDirs });
			this.log("Cartridge deployed successfully!");
		} catch (cartridgeError) {
			this.warn(`Failed to generate or deploy cartridge: ${cartridgeError.message}`);
		}
	}
};

//#endregion
export { Push as default };