import { spawnSync } from "node:child_process";

//#region src/commands/cloudflare/_shared/exit-codes.ts
const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;
/**
* Resolve whether `--json` should be enforced for this invocation.
*
*   1. `--plain` flag (opt-out) → human mode even when piped.
*   2. Explicit `--json` flag → JSON mode on.
*   3. stdout is not a TTY (piped/redirected) → JSON mode on.
*   4. Otherwise human mode.
*
* Callers stash the resolved boolean once at the top of `run()` and pipe
* it through every `this.log` / prose branch — once a command has
* decided it's in JSON mode it MUST emit one well-formed JSON payload
* and nothing else to stdout.
*/
function resolveJsonMode(flags) {
	if (flags.plain) return false;
	if (flags.json) return true;
	return !process.stdout.isTTY;
}
/**
* Build a canonical error payload. The caller prints the JSON and
* invokes `this.exit(code)` — kept as two steps so oclif's own exit
* semantics stay authoritative.
*/
function buildJsonError(error, code, detail) {
	return detail !== void 0 ? {
		ok: false,
		error,
		code,
		detail
	} : {
		ok: false,
		error,
		code
	};
}

//#endregion
//#region src/commands/cloudflare/_shared/b2c.ts
/**
* Every `sfnext cloudflare *` command except `dev` is a thin
* wrapper around the globally-installed `b2c` CLI's `edge` plugin: it
* builds (where applicable), forwards flags, and mirrors `b2c`'s own
* `--json` output and exit code 1:1. This module is the one shell-out
* path every wrapper uses — the version gate, the child-process
* invocation, and JSON/exit-code handling — so no command re-implements
* it. `sfnext cloudflare dev` runs Vite in-process and never shells out.
*/
/** The CLI binary every delegated `edge` subcommand shells out to. */
const B2C_BIN = "b2c";
/**
* The lowest `b2c edge` shell-out contract generation this package knows
* how to drive (`b2c edge version --json` → `contractVersion`). Bump
* only in lockstep with a change here that depends on a newer contract
* behavior.
*/
const MIN_CONTRACT_VERSION = 1;
/**
* Docs-pointer appended to every `checkB2cPlugin()` failure message.
* No commands — just where to go next. Kept as a single constant so the
* real guide link only needs to change here.
*/
const DEPLOY_GUIDE_HINT = "See the Storefront Next Cloudflare deploy guide for setup.";
/**
* Exact wording for the "plugin not installed" failure mode, confirmed
* verbatim with the platform team — used as-is, never rebuilt inline at
* the call site.
*/
const B2C_INSTALL_HINT = `The b2c CLI edge plugin isn't installed. ${DEPLOY_GUIDE_HINT}`;
function isB2cVersionJson(value) {
	return typeof value === "object" && value !== null && typeof value.pluginVersion === "string" && typeof value.contractVersion === "number";
}
function isJsonErrorPayload(value) {
	return typeof value === "object" && value !== null && value.ok === false && typeof value.error === "string" && typeof value.code === "number";
}
/** Parse `text` as JSON, or `undefined` for empty / unparseable input. */
function tryParseJson(text) {
	const trimmed = text.trim();
	if (trimmed.length === 0) return void 0;
	try {
		return JSON.parse(trimmed);
	} catch {
		return;
	}
}
/**
* Confirm `b2c`'s `edge` plugin is installed and new enough before
* delegating a command to it. Returns `undefined` on success. Makes no
* network call — only runs `b2c edge version --json`.
*
* Three failure modes, each a clear, white-labeled message naming "the
* b2c CLI" / "the edge plugin" — never this project's internal name for
* either:
*
*   1. `b2c` is not on `PATH` (`ENOENT` launching it).
*   2. The `edge` plugin is not installed — `b2c` ran, but `edge
*      version --json` produced no JSON this module recognizes (oclif's
*      own "command not found" text, or some other usage error).
*   3. The plugin's `contractVersion` is below {@link MIN_CONTRACT_VERSION}.
*/
function checkB2cPlugin() {
	const result = spawnSync(B2C_BIN, [
		"edge",
		"version",
		"--json"
	], {
		shell: false,
		encoding: "utf8"
	});
	if (result.error) return {
		message: result.error.code === "ENOENT" ? `The b2c CLI was not found on your PATH. ${DEPLOY_GUIDE_HINT}` : `The b2c CLI could not be run (${result.error.message}). ${DEPLOY_GUIDE_HINT}`,
		code: EXIT_FAILURE
	};
	const parsed = tryParseJson(result.stdout ?? "");
	if (isB2cVersionJson(parsed)) {
		if (parsed.contractVersion < MIN_CONTRACT_VERSION) return {
			message: `The b2c CLI edge plugin is out of date (contract version ${parsed.contractVersion}, this command needs at least ${MIN_CONTRACT_VERSION}). ${DEPLOY_GUIDE_HINT}`,
			code: EXIT_FAILURE
		};
		return;
	}
	if (isJsonErrorPayload(parsed)) return {
		message: parsed.error,
		code: parsed.code
	};
	return {
		message: B2C_INSTALL_HINT,
		code: EXIT_FAILURE
	};
}
/**
* Run `b2c edge <subcommand> ...args --json`. `--json` is always forced
* here — this module, not `b2c`, decides whether the invoking `sfnext`
* command is in JSON or human mode.
*
* `adminEnv` is layered onto a copy of this process's own environment, so
* `ORG_ID` / `PUBLIC__app__commerce__api__organizationId` (`b2c`'s own
* org-id fallback chain) still reach the child when neither `--org-id`
* nor an admin env override is passed.
*
* @env ADMIN_URL — optional. Set in the child's environment from
*   `adminEnv.adminUrl` when given (the invoking command's resolved
*   `--url` flag, itself falling back to this process's own `ADMIN_URL`);
*   otherwise `b2c` reads `ADMIN_URL` from its inherited environment
*   directly. Example: `'https://platform.example.com'`.
* @env ADMIN_SECRET — optional, forwarded the same way as `ADMIN_URL`.
*   Never placed on argv. Example: `'s3cr3t'`.
*/
function runB2cPlugin(subcommand, args, adminEnv) {
	const env = { ...process.env };
	if (adminEnv.adminUrl !== void 0) env.ADMIN_URL = adminEnv.adminUrl;
	if (adminEnv.adminSecret !== void 0) env.ADMIN_SECRET = adminEnv.adminSecret;
	const result = spawnSync(B2C_BIN, [
		"edge",
		subcommand,
		...args,
		"--json"
	], {
		env,
		shell: false,
		encoding: "utf8"
	});
	if (result.error) return {
		exitCode: EXIT_FAILURE,
		raw: "",
		json: {
			ok: false,
			error: `b2c could not be run (${result.error.message}).`,
			code: EXIT_FAILURE
		}
	};
	const raw = (result.stdout ?? "").trim();
	return {
		exitCode: result.status ?? EXIT_FAILURE,
		raw,
		json: tryParseJson(raw)
	};
}
/** True when `--<name>` (or `--<name>=…`) appears literally on argv, as opposed to via its env fallback. */
function flagWasGiven(argv, name) {
	const end = argv.indexOf("--");
	return (end === -1 ? argv : argv.slice(0, end)).some((arg) => arg === `--${name}` || arg.startsWith(`--${name}=`));
}
/**
* Relay `data.warnings` (when present and non-empty) to stderr, one
* `Warning:` heading plus hint per entry. Only called in human mode — a
* `--json` caller already has them inside the emitted object. `warnings`
* are advisory: they never change a command's exit code.
*/
function emitB2cWarnings(cli, data) {
	const warnings = Array.isArray(data.warnings) ? data.warnings : [];
	for (const entry of warnings) {
		if (typeof entry !== "object" || entry === null) continue;
		const warning = entry;
		const code = typeof warning.code === "string" ? warning.code : "warning";
		cli.logToStderr(`Warning: ${code}`);
		if (typeof warning.hint === "string") cli.logToStderr(warning.hint);
	}
}
/**
* Print `data`'s error envelope (`{ok:false, error, code, detail?}`) in
* human mode and exit with its `code`. `detail.mayHaveLanded` — set on a
* mutation whose outcome `b2c` could not confirm — is surfaced first and
* most prominently: the caller should check the realm's state, not retry.
*/
function failFromB2cError(cli, data, exitCode) {
	const message = typeof data.error === "string" ? data.error : "The edge plugin reported an error.";
	const detail = typeof data.detail === "object" && data.detail !== null ? data.detail : void 0;
	const lines = [];
	if (detail?.mayHaveLanded === true) {
		lines.push("This change may have already landed — do not retry. Check the realm's state first.");
		if (typeof detail.check === "string") lines.push(`  ${detail.check}`);
	}
	if (typeof detail?.hint === "string") lines.push(`Hint: ${detail.hint}`);
	if (typeof detail?.correlationId === "string") lines.push(`Correlation ID: ${detail.correlationId}`);
	if (typeof detail?.retryAfterSeconds === "number") lines.push(`Retry after: ${detail.retryAfterSeconds}s`);
	const human = lines.length > 0 ? `${message}\n${lines.join("\n")}` : message;
	cli.error(human, { exit: exitCode });
}
/**
* Delegate one `sfnext cloudflare <subcommand>` invocation to `b2c edge
* <subcommand>`, after confirming the plugin is installed and new
* enough. Mirrors `b2c`'s exit code 1:1 in both modes:
*
*   - `json`: re-emits `b2c`'s own stdout verbatim — success or error —
*     with no reshaping.
*   - human: calls `renderSuccess` with the parsed success body (relaying
*     `warnings[]` to stderr first, if any); on failure, renders the
*     error envelope itself via {@link failFromB2cError}.
*
* Never returns when the version gate fails or `b2c`'s exit code is
* non-zero.
*/
function delegateToB2c(cli, json, subcommand, args, adminEnv, renderSuccess) {
	const gateFailure = checkB2cPlugin();
	if (gateFailure) {
		if (json) {
			cli.log(JSON.stringify(buildJsonError(gateFailure.message, gateFailure.code)));
			cli.exit(gateFailure.code);
		}
		cli.error(gateFailure.message, { exit: gateFailure.code });
	}
	const result = runB2cPlugin(subcommand, args, adminEnv);
	if (json) {
		cli.log(result.raw.length > 0 ? result.raw : JSON.stringify(buildJsonError(`${subcommand} failed: the edge plugin produced no output.`, EXIT_FAILURE)));
		if (result.exitCode !== 0) cli.exit(result.exitCode);
		return;
	}
	if (result.json === void 0) cli.error(`${subcommand} failed: the edge plugin produced output this command could not read.`, { exit: result.exitCode === 0 ? EXIT_FAILURE : result.exitCode });
	if (result.json.ok === true) {
		emitB2cWarnings(cli, result.json);
		renderSuccess(result.json);
		return;
	}
	failFromB2cError(cli, result.json, result.exitCode);
}
/** Human-mode `Config vars:` summary line for `activate` / `rollback`. */
function formatSyncSummary(sync) {
	if (sync === void 0) return "(unknown)";
	return sync.synced ? "Re-applied" : "Not re-applied";
}
/**
* A one-line warning for when the realm's config vars were not
* re-applied to the version that is now active, or `undefined` when they
* were (or `sync` is absent).
*/
function formatSyncWarning(sync, activeVersion) {
	if (sync === void 0 || sync.synced) return void 0;
	return `The realm's config vars were not re-applied to ${activeVersion}${sync.reason === void 0 ? "" : `: ${sync.reason}`}. Pages served from ${activeVersion} may read stale or missing config values until they are — activate ${activeVersion} again to retry.`;
}

//#endregion
export { EXIT_USAGE as a, formatSyncWarning as i, flagWasGiven as n, resolveJsonMode as o, formatSyncSummary as r, delegateToB2c as t };