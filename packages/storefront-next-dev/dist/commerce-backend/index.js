import fs from "fs";
import path, { dirname, join, relative } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import chalk from "chalk";
import { createRequire } from "module";
import { isExtensionEnabled, trimSource } from "@salesforce/storefront-next-runtime/extensions";
import { spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join as join$1 } from "node:path";
import "yaml";
import { isBuiltInClientKey } from "@salesforce/storefront-next-runtime/scapi";
import { mkdir, readdir, writeFile } from "fs/promises";

//#region src/extensibility/commerce-backend.ts
const DEFAULT_COMMERCE_BACKEND = "b2c";
/** Validate the single architectural choice before any source is stripped. */
function parseCommerceBackend(value) {
	if (value !== "b2c" && value !== "b2b") throw new Error("Commerce backend must be exactly one of \"b2c\" or \"b2b\".");
	return value;
}
/** Templates and older extension definitions without compatibility metadata are B2C-only. */
function supportedBackends(value) {
	if (value === void 0) return [DEFAULT_COMMERCE_BACKEND];
	if (!Array.isArray(value) || value.length === 0) throw new Error("supportedCommerceBackends must be a non-empty array of \"b2c\" and/or \"b2b\".");
	return value.map(parseCommerceBackend);
}
/**
* Filter choices including their transitive dependencies. Keep the complete configuration for
* trimming: unsupported choices still need their folders and guarded references removed.
*/
function getCompatibleExtensionKeys(config, backend) {
	const compatible = /* @__PURE__ */ new Map();
	const visiting = /* @__PURE__ */ new Set();
	const supports = (key) => {
		const known = compatible.get(key);
		if (known !== void 0) return known;
		const extension = config.extensions[key];
		if (!extension) throw new Error(`Unknown extension dependency "${key}".`);
		const declared = supportedBackends(extension.supportedCommerceBackends);
		if (visiting.has(key)) throw new Error(`Circular extension dependency involving "${key}".`);
		visiting.add(key);
		const dependenciesSupported = (extension.dependencies ?? []).map(supports).every(Boolean);
		visiting.delete(key);
		const result = declared.includes(backend) && dependenciesSupported;
		compatible.set(key, result);
		return result;
	};
	return Object.keys(config.extensions).filter(supports);
}

//#endregion
//#region src/extensibility/backend-markers.ts
const MARKER = /^\s*(?:\/\/|\/\*|\{\/\*|<!--)\s*@sfdc-backend-/;
const COMPLETE_MARKER = /^\s*(?:\/\/\s*@sfdc-backend-(line|block-start|block-end|file)\s+(\S+)\s*|\/\*\s*@sfdc-backend-(line|block-start|block-end|file)\s+(\S+)\s*\*\/|\{\/\*\s*@sfdc-backend-(line|block-start|block-end|file)\s+(\S+)\s*\*\/\}|<!--\s*@sfdc-backend-(line|block-start|block-end|file)\s+(\S+)\s*-->)\s*$/;
/**
* Select only explicit backend exceptions; unmarked code is shared and retained verbatim.
* Markers occupy their own comment line. Retained markers are removed too, so generated
* projects contain the selected implementation, not a runtime B2B/B2C switch.
* Returns null for a whole file belonging to the other backend. Validation is side-effect-free.
*/
function stripBackendMarkers(source, backend, filePath) {
	const newline = source.includes("\r\n") ? "\r\n" : "\n";
	const lines = source.split(/\r?\n/);
	const blocks = [];
	const output = [];
	let fileBackend;
	let skipNext = false;
	let lineGuard = false;
	let found = false;
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (!MARKER.test(line)) {
			if (!skipNext && blocks.every((owner$1) => owner$1 === backend)) output.push(line);
			skipNext = false;
			lineGuard = false;
			continue;
		}
		const fail = (message) => {
			throw new Error(`Backend marker error in ${filePath}:${index + 1}: ${message}`);
		};
		if (index > 0 && /^\s*(?:\/\/|\/\*|\{\/\*)\s*@sfdc-extension-line\b/.test(lines[index - 1])) fail("Use an extension block, not an extension-line marker, around backend markers.");
		if (lineGuard) fail("A line marker must be followed by a source line, not another marker.");
		const match = COMPLETE_MARKER.exec(line);
		if (!match) return fail("Expected a standalone @sfdc-backend line, block-start, block-end or file marker.");
		const kind = match[1] ?? match[3] ?? match[5] ?? match[7];
		const rawBackend = match[2] ?? match[4] ?? match[6] ?? match[8];
		if (rawBackend !== "b2c" && rawBackend !== "b2b") fail("Backend must be \"b2c\" or \"b2b\".");
		const owner = parseCommerceBackend(rawBackend);
		found = true;
		if (kind === "file") {
			if (fileBackend || blocks.length) fail("Use one file marker outside any block.");
			fileBackend = owner;
		} else if (kind === "block-start") blocks.push(owner);
		else if (kind === "block-end") {
			if (blocks.pop() !== owner) fail(`Unmatched block-end for ${owner}.`);
		} else {
			if (index + 1 >= lines.length || !lines[index + 1].trim()) fail("Line marker has no following source line.");
			if (/^\s*(?:\/\/|\/\*|\{\/\*)\s*@sfdc-extension-/.test(lines[index + 1])) fail("Use a backend block, not a backend-line marker, around extension markers.");
			lineGuard = true;
			skipNext = owner !== backend;
		}
	}
	if (blocks.length) throw new Error(`Backend marker error in ${filePath}: Unclosed ${blocks.at(-1)} block.`);
	if (fileBackend && fileBackend !== backend) return null;
	return found ? output.join(newline) : source;
}

//#endregion
//#region src/extensibility/path-util.ts
const FILE_EXTENSIONS = [
	".tsx",
	".ts",
	".d.ts"
];
function isSupportedFileExtension(fileName) {
	return FILE_EXTENSIONS.some((ext) => fileName.endsWith(ext));
}
/** Whether `target` is strictly below `root`: not `root` itself, and not outside it (lexically). */
function isInside(root, target) {
	const relative$1 = path.relative(root, target);
	return relative$1 !== "" && relative$1 !== ".." && !relative$1.startsWith(`..${path.sep}`) && !path.isAbsolute(relative$1);
}
/**
* Refuse a destination whose nearest existing ancestor resolves, through a symlink, outside the project: a write or a
* delete there would land outside it although the path itself lies inside.
* @param message the error message when the destination leaves the project
* @param io the file system to resolve paths with
* @throws an error with `message` when the destination leaves the project
*/
function assertDestinationInsideProject(projectDirectory, destination, message, io = fs) {
	let existing = destination;
	while (!io.existsSync(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing);
	const root = path.resolve(io.realpathSync(projectDirectory));
	const real = path.resolve(io.realpathSync(existing));
	if (real !== root && !isInside(root, real)) throw new Error(message);
}
/**
* The directory an extension's registry entry names, below `extensionsDirectory`.
* The `folder` of a registry entry can come from a foreign project, and it is later deleted, so one that leaves the
* extensions directory is refused.
* @throws if `folder` resolves to the extensions directory itself or outside it
*/
function resolveExtensionFolder(extensionsDirectory, folder) {
	const resolved = path.resolve(extensionsDirectory, folder);
	if (!isInside(extensionsDirectory, resolved)) throw new Error(`Extension folder "${folder}" is outside the extensions directory`);
	return resolved;
}

//#endregion
//#region src/extensibility/markdown-links.ts
const INLINE_LINK = /(\]\()(<?)([^()\s<>]+)(?=[\s>)])/g;
const REFERENCE_DEFINITION = /^(\s{0,3}\[(?!\^)[^\]]+\]:\s*<?)([^\s<>]+)/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git"]);
const MARKDOWN_FILE = /\.(md|mdc)$/;
/** Identifies a path regardless of the case Windows ignores. */
const pathKey = (target) => process.platform === "win32" ? path.resolve(target).toLowerCase() : path.resolve(target);
function relocateTarget(target, fromDirectory, toDirectory, moved) {
	const suffixAt = target.search(/[#?]/);
	const pathPart = suffixAt === -1 ? target : target.slice(0, suffixAt);
	const suffix = suffixAt === -1 ? "" : target.slice(suffixAt);
	if (pathPart === "" || /^(?:[a-z][a-z0-9+.-]*:|\/|\\)/i.test(pathPart) || pathPart.includes("%")) return target;
	const resolved = path.resolve(fromDirectory, pathPart);
	const movedTo = moved.get(pathKey(resolved));
	if (movedTo === void 0 && path.resolve(fromDirectory) === path.resolve(toDirectory)) return target;
	const destination = movedTo ?? resolved;
	const relative$1 = path.relative(toDirectory, destination).split(path.sep).join("/");
	if (relative$1 === path.posix.normalize(pathPart)) return target;
	if (relative$1 === "") return /^\.\/?$/.test(pathPart) ? target : `./${suffix}`;
	return `${/^\.\.(\/|$)/.test(relative$1) ? "" : "./"}${relative$1}${suffix}`;
}
/**
* Rewrite the relative links of `content`, which is read from `fromDirectory` and will be read from `toDirectory`, so
* they still reach the same files, a file in `moved` at its new place. With the same directory twice, only the links to
* a moved file change.
*/
function relocateLinks(content, fromDirectory, toDirectory, moved) {
	let fence;
	return content.split("\n").map((line) => {
		const marker = FENCE.exec(line)?.[1];
		if (fence === void 0 && marker) {
			fence = marker;
			return line;
		}
		if (fence !== void 0) {
			if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = void 0;
			return line;
		}
		const relocate = (target) => relocateTarget(target, fromDirectory, toDirectory, moved);
		if (REFERENCE_DEFINITION.exec(line)) return line.replace(REFERENCE_DEFINITION, (_, head, target) => head + relocate(target));
		return line.replace(INLINE_LINK, (_, head, bracket, target) => head + bracket + relocate(target));
	}).join("\n");
}
/** The markdown files below `directory`, symlinks and `node_modules` left out. */
function findMarkdownFiles(directory) {
	const found = [];
	for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
		const full = path.join(directory, entry.name);
		if (entry.isDirectory()) {
			if (!SKIPPED_DIRECTORIES.has(entry.name)) found.push(...findMarkdownFiles(full));
		} else if (entry.isFile() && MARKDOWN_FILE.test(entry.name)) found.push(full);
	}
	return found;
}
/** Rewrite the file in place and report whether it changed. */
function relocateLinksInFile(file, fromDirectory, toDirectory, moved) {
	const content = fs.readFileSync(file, "utf8");
	const rewritten = relocateLinks(content, fromDirectory, toDirectory, moved);
	if (rewritten === content) return false;
	fs.writeFileSync(file, rewritten);
	return true;
}

//#endregion
//#region src/extensibility/extension-files.ts
/**
* `true` for a relative path of `/`-separated segments, none of them empty, `.` or `..`. A `:` is refused as well: on
* Windows it makes a drive-relative path (`C:x.md`) or addresses an alternate data stream (`x.md:stream`).
*/
const isRelativePath = (entry) => typeof entry === "string" && !entry.includes("\\") && !entry.includes(":") && !path.posix.isAbsolute(entry) && !path.win32.isAbsolute(entry) && entry.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
/**
* The registry may come from a foreign project and the paths are used to move and delete files, so each must be a
* relative path that stays below the folder it is resolved against.
* @throws if `files` is not a list of relative paths
*/
function validateExtensionFiles(extension) {
	if (extension.files === void 0) return;
	if (!Array.isArray(extension.files)) throw new Error(`Extension "${extension.name}": files must be a list of relative paths`);
	for (const entry of extension.files) if (!isRelativePath(entry)) throw new Error(`Extension file ${JSON.stringify(entry)} must be a relative path below the project root`);
}
/** Remove `directory` and its parents while they are empty, stopping at `stop`, which is kept. */
function pruneEmptyDirectories(directory, stop) {
	for (let current = directory; isInside(stop, current) && fs.existsSync(current) && fs.readdirSync(current).length === 0; current = path.dirname(current)) fs.rmdirSync(current);
}
/**
* The files `hoistExtensionFiles` would move, with every one of them checked: the extension folder is read from
* `<sourceDirectory>/src/extensions`, the destinations are below `projectDirectory`. A file the folder does not hold is
* skipped.
*/
function planHoist(sourceDirectory, projectDirectory, extension) {
	validateExtensionFiles(extension);
	if (!extension.files?.length || !extension.folder) return [];
	const extensionsDirectory = path.join(sourceDirectory, "src", "extensions");
	const folder = resolveExtensionFolder(extensionsDirectory, extension.folder);
	if (fs.existsSync(folder) && !isInside(fs.realpathSync(extensionsDirectory), fs.realpathSync(folder))) throw new Error(`Extension folder "${extension.folder}" resolves outside the extensions directory`);
	const planned = [];
	for (const entry of extension.files) {
		const source = path.join(folder, entry);
		if (!fs.existsSync(source)) continue;
		if (!isInside(fs.realpathSync(folder), fs.realpathSync(source))) throw new Error(`Extension file "${entry}" resolves outside the extension folder`);
		if (fs.lstatSync(source).isSymbolicLink()) throw new Error(`Extension file "${entry}" is a symlink`);
		if (!fs.statSync(source).isFile()) throw new Error(`Extension file "${entry}" is not a file`);
		const destination = path.join(projectDirectory, entry);
		assertDestinationInsideProject(projectDirectory, destination, `Extension file "${entry}" would be written outside the project directory`);
		planned.push({
			source,
			destination
		});
	}
	return planned;
}
/**
* Refuse, without touching anything, what {@link hoistExtensionFiles} would refuse. Lets a caller learn that before it
* changes anything else, for several extensions at once.
* @throws if an entry is not a file, resolves, symlinks included, outside the extension folder or to a destination
* outside the project
*/
function assertExtensionFilesHoistable(projectDirectory, extension) {
	planHoist(projectDirectory, projectDirectory, extension);
}
/**
* Move the extension's files from its folder to the same path in the project. A file the extension folder does not
* hold is skipped, so running it again is harmless; one the project already has is kept, since the project may have
* edited it, and the extension's copy is dropped. Directories the move empties inside the extension folder are removed.
*
* Every file is checked before the first one moves. The relative links are written for the place the files have in the
* extension folder and are rewritten for the new place: the links in a moved file, and the links to a moved file in the
* project's markdown files.
* @returns the absolute paths of the files that were moved
* @throws if {@link assertExtensionFilesHoistable} would
*/
function hoistExtensionFiles(projectDirectory, extension) {
	const planned = planHoist(projectDirectory, projectDirectory, extension);
	if (planned.length === 0) return [];
	const folder = resolveExtensionFolder(path.join(projectDirectory, "src", "extensions"), extension.folder);
	const hoisted = [];
	const moved = new Map(planned.map(({ source, destination }) => [pathKey(source), destination]));
	for (const { source, destination } of planned) {
		if (fs.existsSync(destination)) fs.rmSync(source);
		else {
			fs.mkdirSync(path.dirname(destination), { recursive: true });
			fs.renameSync(source, destination);
			relocateLinksInFile(destination, path.dirname(source), path.dirname(destination), moved);
			hoisted.push(destination);
		}
		pruneEmptyDirectories(path.dirname(source), folder);
	}
	relocateLinksToMovedFiles(projectDirectory, moved);
	return hoisted;
}
/** Point the links of the project's markdown files that lead to a moved file at its new place. */
function relocateLinksToMovedFiles(projectDirectory, moved) {
	for (const file of findMarkdownFiles(projectDirectory)) relocateLinksInFile(file, path.dirname(file), path.dirname(file), moved);
}
/**
* Refuse, without touching anything, what {@link removeExtensionFiles} would refuse: a list that is not relative paths,
* a path that is a directory, or a path whose directory resolves outside the project (symlinks included). Lets a caller
* learn that before it changes anything else.
* @throws if a file could not be deleted
*/
function assertExtensionFilesRemovable(projectDirectory, extension) {
	validateExtensionFiles(extension);
	for (const entry of extension.files ?? []) {
		const target = path.join(projectDirectory, entry);
		assertDestinationInsideProject(projectDirectory, path.dirname(target), `Extension file "${entry}" would be deleted outside the project directory`);
		if (fs.existsSync(target) && fs.lstatSync(target).isDirectory()) throw new Error(`Extension file "${entry}" is a directory`);
	}
}
/**
* Delete the extension's files from the project. A file that is not there is skipped: the extension may have been
* disabled before its files were moved. Nothing is deleted when {@link assertExtensionFilesRemovable} would throw.
* @returns the absolute paths of the files that were deleted
*/
function removeExtensionFiles(projectDirectory, extension) {
	assertExtensionFilesRemovable(projectDirectory, extension);
	const removed = [];
	for (const entry of extension.files ?? []) {
		const target = path.join(projectDirectory, entry);
		if (!fs.existsSync(target)) continue;
		fs.rmSync(target);
		removed.push(target);
	}
	return removed;
}

//#endregion
//#region src/utils/logger.ts
const LEVEL_PRIORITY = {
	error: 0,
	warn: 1,
	info: 2,
	debug: 3
};
/**
* Type guard for a {@link LogLevel} name. Uses `Object.hasOwn` (not `in`) so
* inherited properties like `toString` don't falsely validate an env value.
*/
function isLogLevel(value) {
	return Object.hasOwn(LEVEL_PRIORITY, value);
}
/**
* Managed Runtime injects `MRT_LOG_LEVEL` as a numeric string from its own
* `LogLevel` enum (`0=TRACE, 1=DEBUG, 2=INFO, 3=WARN, 4=ERROR, 5=FATAL`), not a
* level name — so it must be mapped, not matched against {@link LEVEL_PRIORITY}'s
* keys. `TRACE` and `FATAL` clamp to the closest level this logger supports.
*/
const MRT_NUMERIC_TO_LEVEL = {
	"0": "debug",
	"1": "debug",
	"2": "info",
	"3": "warn",
	"4": "error",
	"5": "error"
};
let overrideLevel;
/**
* Returns true when the `DEBUG` env var targets sfnext or is a general enable flag.
* Avoids accidentally enabling debug mode when DEBUG is set for unrelated libraries
* (e.g. `DEBUG=express:*`).
*/
function debugEnablesSfnext() {
	const raw = process.env.DEBUG?.trim();
	if (!raw) return false;
	const normalized = raw.toLowerCase();
	if ([
		"1",
		"true",
		"yes",
		"on"
	].includes(normalized)) return true;
	return raw.split(",").some((token) => {
		const value = token.trim();
		return value === "*" || value === "sfnext" || value === "sfnext:*";
	});
}
function resolveLevel() {
	if (overrideLevel) return overrideLevel;
	const mrtLevel = process.env.MRT_LOG_LEVEL;
	if (mrtLevel && mrtLevel in MRT_NUMERIC_TO_LEVEL) return MRT_NUMERIC_TO_LEVEL[mrtLevel];
	const sfccLevel = process.env.SFCC_LOG_LEVEL;
	if (sfccLevel && isLogLevel(sfccLevel)) return sfccLevel;
	if (debugEnablesSfnext()) return "debug";
	if (process.env.NODE_ENV === "production") return "warn";
	return "info";
}
function shouldLog(level) {
	return LEVEL_PRIORITY[level] <= LEVEL_PRIORITY[resolveLevel()];
}
const logger = {
	error(msg, ...args) {
		if (!shouldLog("error")) return;
		console.error(chalk.red("[sfnext:error]"), msg, ...args);
	},
	warn(msg, ...args) {
		if (!shouldLog("warn")) return;
		console.warn(chalk.yellow("[sfnext:warn]"), msg, ...args);
	},
	info(msg, ...args) {
		if (!shouldLog("info")) return;
		console.log(chalk.cyan("[sfnext:info]"), msg, ...args);
	},
	debug(msg, ...args) {
		if (!shouldLog("debug")) return;
		console.log(chalk.gray("[sfnext:debug]"), msg, ...args);
	},
	setLevel(level) {
		overrideLevel = level;
	},
	getLevel() {
		return resolveLevel();
	}
};

//#endregion
//#region src/extensibility/run-uninstall-script.ts
/** Whether `uninstallationInstructions` names a script this module runs, as opposed to agent instructions. */
function isUninstallScript(instructionsPath) {
	return instructionsPath !== void 0 && /\.(mjs|js)$/.test(instructionsPath);
}
/**
* Resolve the script path from the registry and refuse anything that leaves the project root, lexically or
* through a symlink: the registry is data shipped in a template, and its script is executed.
*/
function resolveScript(projectDirectory, scriptPath) {
	const root = fs.realpathSync(projectDirectory);
	const resolved = path.resolve(root, scriptPath);
	if (path.isAbsolute(scriptPath) || !resolved.startsWith(root + path.sep)) throw new Error(`Uninstall script "${scriptPath}" is outside the project directory`);
	if (!fs.existsSync(resolved)) throw new Error(`Uninstall script "${scriptPath}" does not exist in ${projectDirectory}`);
	const real = fs.realpathSync(resolved);
	if (!real.startsWith(root + path.sep)) throw new Error(`Uninstall script "${scriptPath}" resolves outside the project directory`);
	return real;
}
/**
* Run an extension's uninstall script against a project (contract: `extension-config.d.ts`). Warnings are logged.
*
* @param projectDirectory - Project root; the script path is resolved inside it
* @param scriptPath - `uninstallationInstructions` of the registry entry, relative to the project root
* @param strict - Passed to the script: fail instead of warn when one of its rules matches nothing
* @returns The files the script edited, as paths below `projectDirectory` as given (a script may report them
*   below the real path of a symlinked directory), so the caller can format them
* @throws When the script is missing, outside the project, malformed, or throws
*/
async function runUninstallScript(projectDirectory, scriptPath, strict) {
	const mod = await import(
		/* @vite-ignore */
		pathToFileURL(resolveScript(projectDirectory, scriptPath)).href
);
	if (typeof mod.default !== "function") throw new Error(`Uninstall script "${scriptPath}" must export a default function`);
	const { modified, warnings } = await mod.default({
		projectDirectory,
		strict
	}) ?? {};
	if (!Array.isArray(modified) || !Array.isArray(warnings)) throw new Error(`Uninstall script "${scriptPath}" must return { modified: string[], warnings: string[] }`);
	for (const warning of warnings) logger.warn(`${scriptPath}: ${String(warning)}`);
	const realRoot = fs.realpathSync(projectDirectory);
	return modified.map(String).map((filePath) => {
		const relative$1 = path.relative(realRoot, filePath);
		return relative$1 === ".." || relative$1.startsWith(`..${path.sep}`) || path.isAbsolute(relative$1) ? filePath : path.join(projectDirectory, relative$1);
	});
}

//#endregion
//#region src/extensibility/required-extensions.ts
/**
* Throw when the selection does not meet the registry's `required` field. Every entry point that changes the
* selection (project creation, trimming, uninstalling) calls this before it changes anything, so a project can never
* reach a state that violates it.
*
* - A number is the fewest extensions that may stay enabled.
* - A list holds the keys of extensions that must stay enabled; any selection that leaves one out is refused.
*
* @param selected - Keys of the extensions that stay enabled
* @param required - Registry field `required`; `undefined` means nothing is required
*/
function assertRequiredExtensions(selected, required) {
	if (required === void 0) return;
	if (Array.isArray(required)) {
		if (!required.every((key) => typeof key === "string" && key !== "")) throw new Error(`Invalid required in the extension registry: ${JSON.stringify(required)}`);
		const missing = required.filter((key) => !selected.includes(key));
		if (missing.length > 0) {
			const noun = missing.length === 1 ? "extension" : "extensions";
			throw new Error(`This project requires the ${noun} ${missing.join(", ")}, which cannot be removed or left out.`);
		}
		return;
	}
	if (typeof required !== "number" || !Number.isInteger(required) || required < 0) throw new Error(`Invalid required in the extension registry: ${String(required)}`);
	if (selected.length < required) {
		const noun = required === 1 ? "extension" : "extensions";
		throw new Error(`This project requires at least ${required} ${noun}, but ${selected.length} selected. Select at least ${required} ${noun}.`);
	}
}

//#endregion
//#region src/extensibility/dependency-utils.ts
/**
* Reverse lookup: find immediate extensions that depend on this one.
* Example: getDependents('Store Locator', config) → ['BOPIS']
*
* @param extensionKey - The extension key to find dependents for
* @param config - The extension configuration
* @returns Array of extension keys that directly depend on this extension
*/
function getDependents(extensionKey, config) {
	const dependents = [];
	for (const [key, extension] of Object.entries(config.extensions)) if ((extension.dependencies || []).includes(extensionKey)) dependents.push(key);
	return dependents;
}
/**
* Resolve full transitive dependent chain in reverse topological order (dependents first).
* Example: resolveDependents('Store Locator', config) → ['BOPIS', 'Store Locator']
*
* @param extensionKey - The extension key to resolve dependents for
* @param config - The extension configuration
* @returns Array of extension keys in reverse topological order (dependents first, then the extension itself)
*/
function resolveDependents(extensionKey, config) {
	const visited = /* @__PURE__ */ new Set();
	const result = [];
	function visit(key) {
		if (visited.has(key)) return;
		visited.add(key);
		const dependents = getDependents(key, config);
		for (const dep of dependents) visit(dep);
		result.push(key);
	}
	visit(extensionKey);
	return result;
}
/**
* Reject registries where one extension key contains another. The trimmer matches markers by
* substring, so a marker for `SFDC_EXT_STORE_LOCATOR` would also match a key `SFDC_EXT_STORE`.
*
* @param config - The extension configuration to validate
* @throws Error naming the first pair of overlapping keys
*/
function validateNoOverlappingKeys(config) {
	const keys = Object.keys(config.extensions);
	for (const key of keys) {
		const other = keys.find((candidate) => candidate !== key && candidate.includes(key));
		if (other) throw new Error(`Extension key ${key} is contained in ${other}; markers are matched by substring, so keys must not overlap`);
	}
}
/**
* Resolve dependents for multiple extensions, merging and deduplicating the results.
* Returns all dependents in reverse topological order (uninstall order).
*
* @param extensionKeys - Array of extension keys to resolve dependents for
* @param config - The extension configuration
* @returns Array of all extension keys in reverse topological order (dependents first)
*/
function resolveDependentsForMultiple(extensionKeys, config) {
	const allDeps = /* @__PURE__ */ new Set();
	const result = [];
	for (const key of extensionKeys) {
		const deps = resolveDependents(key, config);
		for (const dep of deps) if (!allDeps.has(dep)) {
			allDeps.add(dep);
			result.push(dep);
		}
	}
	return result;
}

//#endregion
//#region src/utils/format-with-project-biome.ts
/** This module's own path — the resolution root for the SDK-bundled Biome fallback. */
const HERE = fileURLToPath(import.meta.url);
/**
* Format only files changed by generation with the SDK-bundled Biome.
*
* Extension trimming can touch customer-owned source files, so formatting the project root would
* rewrite unrelated files. The SDK's pinned Biome keeps this automatic path independent of any
* target-project executable while the target project's biome.json still determines formatting.
*
* @param directory - Project root containing the Biome configuration.
* @param filePaths - Absolute paths of files changed by generation.
*/
function formatFilesWithBundledBiome(directory, filePaths) {
	if (filePaths.length === 0) return;
	const biomeBin = resolveBiomeBin(HERE);
	if (!biomeBin) {
		logger.warn(`⚠️  Biome could not be resolved; generated files in ${directory} were left unformatted.`);
		return;
	}
	const result = spawnSync(process.execPath, [
		biomeBin,
		"format",
		"--write",
		...filePaths.map((filePath) => relative(directory, filePath))
	], {
		cwd: directory,
		encoding: "utf8"
	});
	if (result.status !== 0) {
		const detail = result.stderr?.trim() || `exit code ${result.status}`;
		logger.warn(`⚠️  Some generated files in ${directory} could not be formatted by Biome: ${detail}`);
		return;
	}
	logger.debug(`✅ Formatted ${filePaths.length} generated files in ${directory} with Biome`);
}
/**
* Resolve a Biome CLI binary path, preferring the consuming project's install and falling back
* to the SDK-bundled copy (available pre-install). Returns null when neither resolves.
*/
function resolveBiomeBin(filePath) {
	for (const fromPath of [filePath, HERE]) try {
		const req = createRequire(fromPath);
		const biomePkgJson = req.resolve("@biomejs/biome/package.json");
		const { bin } = req(biomePkgJson);
		return join(dirname(biomePkgJson), bin.biome);
	} catch {}
	return null;
}

//#endregion
//#region src/scapi/schema-utils.ts
/**
* Classify a schema's API endpoint for generated-client construction.
* SLAS endpoints preserve their own client authentication; all other SCAPI
* endpoints use the runtime's shopper authorization dispatcher.
*/
function deriveApiType(basePath) {
	const normalizedBasePath = basePath.replace(/\/+$/, "");
	return /^\/shopper\/auth\/v[^/]+$/i.test(normalizedBasePath) ? "slas" : "scapi";
}
/**
* Read all .meta.json sidecars from a schemas directory.
*/
function readAllSchemaMetadata(schemasDir) {
	if (!existsSync(schemasDir)) return [];
	return readdirSync(schemasDir).filter((f) => f.endsWith(".meta.json")).map((f) => {
		const content = JSON.parse(readFileSync(join$1(schemasDir, f), "utf-8"));
		const schemaName = f.replace(".meta.json", "");
		return {
			...content,
			schemaName
		};
	});
}

//#endregion
//#region src/scapi/generate-custom-clients.ts
const COPYRIGHT_HEADER = `/**
 * Copyright 2026 Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */`;
/**
* Mapping of every built-in client key to its runtime namespace name.
* Camel→Pascal would suffice for all current entries, but keeping the map explicit
* prevents surprises if a future client uses a name that doesn't round-trip cleanly.
*
* Keep in sync with `BUILT_IN_CLIENT_KEYS` in schema-utils.ts and the namespaces in
* `packages/storefront-next-runtime/src/scapi-client/types.ts`.
*/
const BUILT_IN_NAMESPACE_BY_KEY = {
	shopperAvailability: "ShopperAvailability",
	shopperBasketsV1: "ShopperBasketsV1",
	shopperBasketsV2: "ShopperBasketsV2",
	shopperConfigurations: "ShopperConfigurations",
	shopperConsents: "ShopperConsents",
	shopperContext: "ShopperContext",
	shopperCustomers: "ShopperCustomers",
	shopperDeliveryEstimates: "ShopperDeliveryEstimates",
	shopperExperience: "ShopperExperience",
	shopperGiftCertificates: "ShopperGiftCertificates",
	shopperLogin: "ShopperLogin",
	shopperOrders: "ShopperOrders",
	shopperPayments: "ShopperPayments",
	shopperProducts: "ShopperProducts",
	shopperPromotions: "ShopperPromotions",
	shopperSearch: "ShopperSearch",
	shopperSeo: "ShopperSeo",
	shopperStores: "ShopperStores"
};
function isOverride(entry) {
	return (entry.kind ?? (isBuiltInClientKey(entry.clientKey) ? "override" : "custom")) === "override";
}
/**
* Write `src/scapi/custom-clients.ts` from the schema entries.
* Always writes — empty registry produces a no-op file.
*/
function writeCustomClientsFile(scapiDir, entries) {
	const customClientsPath = join$1(scapiDir, "custom-clients.ts");
	if (entries.length === 0) {
		writeFileSync(customClientsPath, `${COPYRIGHT_HEADER}

/**
 * Custom SCAPI Clients — generated by \`sfnext scapi\`, do not edit manually.
 *
 * Use \`sfnext scapi add --schema <file>\` to add a client from a local schema file.
 * Use \`sfnext scapi add <family> <name> <version>\` to pull from the SCAPI Schemas API.
 * Use \`sfnext scapi list\` to see registered clients.
 */
export { type Clients as AppClients } from '@salesforce/storefront-next-runtime/scapi';

export const customClients: never[] = [];
`, "utf-8");
		return;
	}
	const imports = [];
	const typeEntries = [];
	const clientEntries = [];
	entries.forEach(({ clientKey, basePath, supportsLocale, orgPrefix, apiType, serviceAccount, schemaName }, index) => {
		imports.push(`import type { paths as P${index} } from './generated/${schemaName}';`, `import { operations as ops${index} } from './generated/${schemaName}.operations';`);
		typeEntries.push(`    ${clientKey}: ProxyClient<Client<P${index}>, typeof ops${index}>;`);
		const serviceAccountPart = serviceAccount ? `, serviceAccount: true` : "";
		clientEntries.push(`    { key: '${clientKey}', apiType: '${apiType ?? deriveApiType(basePath)}', basePath: '${basePath}', ops: ops${index}, locale: ${supportsLocale}, orgPrefix: ${orgPrefix}${serviceAccountPart} },`);
	});
	writeFileSync(customClientsPath, `${COPYRIGHT_HEADER}

/**
 * Custom SCAPI Clients — generated by \`sfnext scapi\`, do not edit manually.
 */
import { type Client, type Clients, type MergeClients, type ProxyClient } from '@salesforce/storefront-next-runtime/scapi';

${imports.join("\n")}

export type AppClients = MergeClients<Clients, {
${typeEntries.join("\n")}
}>;

export const customClients = [
${clientEntries.join("\n")}
] as const;
`, "utf-8");
}
/**
* Write a per-override namespace wrapper that mirrors the shape of the runtime's
* namespaces in `packages/storefront-next-runtime/src/scapi-client/types.ts`.
* Only emitted when the entry overrides a built-in client.
*/
function writeOverrideNamespaceFile(scapiDir, entry) {
	const namespaceName = BUILT_IN_NAMESPACE_BY_KEY[entry.clientKey];
	if (!namespaceName) return;
	const generatedDir = join$1(scapiDir, "generated");
	mkdirSync(generatedDir, { recursive: true });
	writeFileSync(join$1(generatedDir, `${entry.schemaName}.namespace.ts`), `${COPYRIGHT_HEADER}

/* eslint-disable @typescript-eslint/no-namespace, import/no-namespace */
/**
 * Override namespace for \`${namespaceName}\` — generated by \`sfnext scapi\`, do not edit manually.
 *
 * Mirrors the shape of the runtime SDK's namespace so consumers of \`@/scapi\` see the
 * same \`endpoints\`, \`schemas\`, and \`operations\` keys, but resolved against the local
 * schema (e.g., with \`c_*\` custom attributes typed).
 */
import type * as Source from './${entry.schemaName}';

export namespace ${namespaceName} {
    export type endpoints = Source.paths;
    export type schemas = Source.components['schemas'];
    export type operations = Source.operations;
}
`, "utf-8");
}
/**
* Write `src/scapi/index.ts` — the template-local SCAPI barrel.
*
* Always wildcards the runtime SCAPI surface so future SDK additions flow through
* automatically. Overridden namespaces are re-exported explicitly below the wildcard;
* ECMAScript module semantics make a named re-export shadow a same-named wildcard
* re-export, so consumers of `@/scapi` see the local generated namespace for overridden
* clients and the runtime version for everything else.
*/
function writeBarrelFile(scapiDir, entries) {
	const indexPath = join$1(scapiDir, "index.ts");
	if (existsSync(indexPath) && !readFileSync(indexPath, "utf-8").includes("generated by `sfnext scapi`")) return;
	const overrides = entries.filter(isOverride);
	if (overrides.length === 0) {
		writeFileSync(indexPath, `${COPYRIGHT_HEADER}

/**
 * Template-local SCAPI barrel — generated by \`sfnext scapi\`, do not edit manually.
 *
 * Template code should import SCAPI types and clients from \`@/scapi\` (this file) so
 * that any overrides registered via \`sfnext scapi add\` resolve to local schemas. With
 * no overrides registered this is a transparent re-export of the runtime SDK.
 */
export * from '@salesforce/storefront-next-runtime/scapi';
export { customClients, type AppClients } from './custom-clients';
`, "utf-8");
		return;
	}
	const overriddenNamespaces = overrides.map((e) => BUILT_IN_NAMESPACE_BY_KEY[e.clientKey]).filter((n) => typeof n === "string");
	const overrideExports = overrides.map((e) => {
		const ns = BUILT_IN_NAMESPACE_BY_KEY[e.clientKey];
		return ns ? `export type { ${ns} } from './generated/${e.schemaName}.namespace';` : "";
	}).filter(Boolean).join("\n");
	writeFileSync(indexPath, `${COPYRIGHT_HEADER}

/**
 * Template-local SCAPI barrel — generated by \`sfnext scapi\`, do not edit manually.
 *
 * Wildcard re-exports the runtime SCAPI surface; the explicit named re-exports below
 * shadow the wildcard so each active override resolves to its locally-generated schema.
 *
 * Active overrides: ${overriddenNamespaces.join(", ")}
 */
export * from '@salesforce/storefront-next-runtime/scapi';

// Overridden namespaces — resolved against local schemas
${overrideExports}

// Custom client registry consumed by api-clients.server.ts
export { customClients, type AppClients } from './custom-clients';
`, "utf-8");
}
/**
* Generate the template's SCAPI surface (`custom-clients.ts`, `index.ts`, and any
* per-override namespace wrappers) from `.meta.json` sidecars in `schemas/`.
*
* @param scapiDir - Absolute path to the src/scapi/ directory in the template project
*/
function generateCustomClientsFile(scapiDir) {
	const entries = readAllSchemaMetadata(join$1(scapiDir, "schemas"));
	writeCustomClientsFile(scapiDir, entries);
	writeBarrelFile(scapiDir, entries);
	for (const entry of entries) if (isOverride(entry)) writeOverrideNamespaceFile(scapiDir, entry);
}

//#endregion
//#region src/extensibility/constants.ts
/**
* Copyright 2026 Salesforce, Inc.
*
* Licensed under the Apache License, Version 2.0 (the "License");
* you may not use this file except in compliance with the License.
* You may obtain a copy of the License at
*
*     http://www.apache.org/licenses/LICENSE-2.0
*
* Unless required by applicable law or agreed to in writing, software
* distributed under the License is distributed on an "AS IS" BASIS,
* WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
* See the License for the specific language governing permissions and
* limitations under the License.
*/
/**
* Names of the generated barrel directories under `src/extensions/`. Each aggregator writes
* into one (`locales/`, `config/`) and both must skip both during discovery, so neither
* treats the other's output — or its own — as an extension. Shared here so the skip lists in
* the locale and config aggregators can't drift apart.
*/
const GENERATED_EXTENSION_DIRS = {
	locales: "locales",
	config: "config"
};

//#endregion
//#region src/i18n/aggregate-extension-locales.ts
/** Apache License 2.0 header text for generated files. Inlined to avoid path resolution issues in standalone projects. */
const APACHE_LICENSE_HEADER = [
	`Copyright ${(/* @__PURE__ */ new Date()).getFullYear()} Salesforce, Inc.`,
	"",
	"Licensed under the Apache License, Version 2.0 (the \"License\");",
	"you may not use this file except in compliance with the License.",
	"You may obtain a copy of the License at",
	"",
	"    http://www.apache.org/licenses/LICENSE-2.0",
	"",
	"Unless required by applicable law or agreed to in writing, software",
	"distributed under the License is distributed on an \"AS IS\" BASIS,",
	"WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.",
	"See the License for the specific language governing permissions and",
	"limitations under the License."
].join("\n");
function getDefaultDirs(projectDirectory) {
	const srcDir = join$1(projectDirectory, "src");
	return {
		SRC_DIR: srcDir,
		EXTENSIONS_DIR: join$1(srcDir, "extensions"),
		OUTPUT_DIR: join$1(srcDir, "extensions", "locales")
	};
}
/** Convert kebab-case to PascalCase (e.g. `store-locator` → `StoreLocator`). */
function toPascalCase(str) {
	return str.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
}
/** Convert kebab-case to camelCase for variable names (e.g. `store-locator` → `storeLocator`). */
function toCamelCase(str) {
	const pascal = toPascalCase(str);
	return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}
/** Scan main app and extension directories to find all available locale codes. */
async function discoverLocales(dirs) {
	const { SRC_DIR, EXTENSIONS_DIR } = dirs;
	const locales = /* @__PURE__ */ new Set();
	const mainLocalesPath = join$1(SRC_DIR, "locales");
	if (existsSync(mainLocalesPath)) try {
		const mainLocaleEntries = await readdir(mainLocalesPath, { withFileTypes: true });
		for (const entry of mainLocaleEntries) if (entry.isDirectory()) locales.add(entry.name);
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	try {
		const extensions = await readdir(EXTENSIONS_DIR, { withFileTypes: true });
		for (const extension of extensions) {
			if (!extension.isDirectory() || extension.name === GENERATED_EXTENSION_DIRS.locales || extension.name === GENERATED_EXTENSION_DIRS.config) continue;
			const localesPath = join$1(EXTENSIONS_DIR, extension.name, "locales");
			if (!existsSync(localesPath)) continue;
			const localeEntries = await readdir(localesPath, { withFileTypes: true });
			for (const localeEntry of localeEntries) if (localeEntry.isDirectory()) locales.add(localeEntry.name);
		}
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	return locales;
}
/** Find all extensions (NOT main app) that have a `translations.json` for the given locale. */
async function findExtensionsWithLocale(locale, extensionsDir, selectedExtensions) {
	const extensions = [];
	try {
		const extensionEntries = await readdir(extensionsDir, { withFileTypes: true });
		for (const entry of extensionEntries) {
			if (!entry.isDirectory() || entry.name === GENERATED_EXTENSION_DIRS.locales || entry.name === GENERATED_EXTENSION_DIRS.config) continue;
			if (selectedExtensions && selectedExtensions[entry.name] !== true) continue;
			if (existsSync(join$1(extensionsDir, entry.name, "locales", locale, "translations.json"))) extensions.push({
				name: entry.name,
				path: `@/extensions/${entry.name}/locales/${locale}/translations.json`
			});
		}
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	return extensions.sort((a, b) => a.name.localeCompare(b.name));
}
/** Generate the locale index file content that re-exports extension translations under `extPascalCase` namespaces. */
function generateLocaleFile(extensions) {
	const header = `${`/**\n${APACHE_LICENSE_HEADER.split("\n").map((line) => line ? ` * ${line}` : " *").join("\n")}\n */`}

// NOTE: This file is auto-generated. Do not edit manually.
// Run 'pnpm locales:aggregate-extensions' to regenerate this file.

`;
	if (extensions.length === 0) return `${header}// No extension translations found for this locale\nexport default {};\n`;
	return `${header}${extensions.map((ext) => {
		return `import ${`${toCamelCase(ext.name)}Translations`} from '${ext.path}';`;
	}).join("\n")}

// Namespace is based on the following convention: extPascalCase, and it's the pascal case of the folder name (e.g. store-locator -> extStoreLocator)
export default {
${extensions.map((ext) => {
		return `    ${`ext${toPascalCase(ext.name)}`}: ${`${toCamelCase(ext.name)}Translations`},`;
	}).join("\n")}
};
`;
}
/**
* Generate aggregation files for extension translations only.
* Main app translations in `/src/locales/` are NOT aggregated — only per-extension `translations.json` files.
*/
async function aggregateExtensionLocales(options = {}) {
	const { projectDirectory = process.cwd(), silent = false, selectedExtensions } = options;
	const dirs = options.dirs ?? getDefaultDirs(projectDirectory);
	const { OUTPUT_DIR, EXTENSIONS_DIR } = dirs;
	const log = (message, ...args) => {
		if (!silent) logger.debug(message, ...args);
	};
	try {
		log("🔍 Scanning for extension translation files...");
		const locales = await discoverLocales(dirs);
		if (locales.size === 0) {
			log("📝 No locales found in extensions. Nothing to generate.");
			return {
				generated: 0,
				locales: []
			};
		}
		log(`📝 Found ${locales.size} locale(s): ${Array.from(locales).join(", ")}`);
		await mkdir(OUTPUT_DIR, { recursive: true });
		const results = [];
		for (const locale of locales) {
			const extensions = await findExtensionsWithLocale(locale, EXTENSIONS_DIR, selectedExtensions);
			const content = generateLocaleFile(extensions);
			const outputPath = join$1(OUTPUT_DIR, locale);
			await mkdir(outputPath, { recursive: true });
			const filePath = join$1(outputPath, "index.ts");
			await writeFile(filePath, content, "utf8");
			log(`✅ Generated: src/extensions/locales/${locale}/index.ts (${extensions.length} extension(s))`);
			results.push({
				locale,
				extensionCount: extensions.length,
				filePath
			});
		}
		log("✨ Extension locale generation complete!");
		return {
			generated: results.length,
			locales: results
		};
	} catch (error) {
		if (!silent) logger.error(`❌ Error generating extension locales: ${String(error)}`);
		throw error;
	}
}

//#endregion
//#region src/extensibility/trim-extensions.ts
/** Traverse the same supported source files for backend and optional-extension stripping. */
function processSourceDirectory(directory, process$1, includeDocs = false) {
	const modifiedFiles = [];
	for (const file of fs.readdirSync(directory)) {
		if (file === "node_modules" || file === ".git") continue;
		const filePath = path.join(directory, file);
		const stats = fs.lstatSync(filePath);
		if (stats.isSymbolicLink()) continue;
		if (stats.isDirectory()) modifiedFiles.push(...processSourceDirectory(filePath, process$1, includeDocs));
		else if ((isSupportedFileExtension(file) || includeDocs && /\.(md|html)$/.test(file)) && process$1(filePath)) modifiedFiles.push(filePath);
	}
	return modifiedFiles;
}
/**
* Apply the required backend choice independently of optional extensions, including when
* no extensions exist. Validate every backend fence before changing any source files.
* Unmarked files are retained; this pass does not infer file ownership or repair imports.
*/
function trimCommerceBackend(directory, backend = DEFAULT_COMMERCE_BACKEND) {
	parseCommerceBackend(backend);
	const changes = [];
	processSourceDirectory(directory, (filePath) => {
		const original = fs.readFileSync(filePath, "utf8");
		const source = stripBackendMarkers(original, backend, filePath);
		if (source !== original) changes.push({
			filePath,
			source
		});
		return false;
	}, true);
	for (const { filePath, source } of changes) if (source === null) fs.unlinkSync(filePath);
	else fs.writeFileSync(filePath, source);
	formatFilesWithBundledBiome(directory, changes.filter((change) => change.source !== null && isSupportedFileExtension(change.filePath)).map((change) => change.filePath));
}
async function trimExtensions(directory, selectedExtensions, extensionConfig, options = {}) {
	const startTime = Date.now();
	const configuredExtensions = extensionConfig?.extensions || {};
	const extensions = {};
	Object.keys(configuredExtensions).forEach((targetKey) => {
		extensions[targetKey] = Boolean(selectedExtensions?.[targetKey]) || false;
	});
	validateNoOverlappingKeys({ extensions: configuredExtensions });
	const extensionsDirectory = path.join(directory, "src", "extensions");
	for (const meta of Object.values(configuredExtensions)) {
		if (meta.folder) resolveExtensionFolder(extensionsDirectory, meta.folder);
		validateExtensionFiles(meta);
	}
	const enabledKeys = Object.keys(extensions).filter((key) => extensions[key] && (!options.preserveEnabled || isExtensionEnabled(configuredExtensions[key])));
	assertRequiredExtensions(enabledKeys, extensionConfig?.required);
	if (Object.keys(extensions).length === 0) {
		logger.debug("No targets found, skipping trim");
		return;
	}
	const disabledKeys = Object.keys(extensions).filter((key) => extensions[key] === false);
	for (const key of disabledKeys) assertExtensionFilesRemovable(directory, configuredExtensions[key]);
	for (const key of enabledKeys) assertExtensionFilesHoistable(directory, configuredExtensions[key]);
	for (const key of enabledKeys) hoistExtensionFiles(directory, configuredExtensions[key]);
	const scriptEdits = [];
	const scriptOrder = resolveDependentsForMultiple(disabledKeys, { extensions: configuredExtensions }).filter((key) => disabledKeys.includes(key));
	for (const key of scriptOrder) {
		const script = configuredExtensions[key]?.uninstallationInstructions;
		if (isUninstallScript(script)) {
			const edited = await runUninstallScript(directory, script, options.strict === true);
			scriptEdits.push(...edited.filter((filePath) => filePath.endsWith(".json")));
		}
	}
	const modifiedFiles = [...scriptEdits, ...processSourceDirectory(directory, (filePath) => processFile(filePath, extensions))];
	if (extensionConfig?.extensions) {
		modifiedFiles.push(updateExtensionConfig(directory, extensions, options.preserveEnabled));
		for (const key of disabledKeys) removeExtensionFiles(directory, configuredExtensions[key]);
		deleteExtensionFolders(directory, extensions, extensionConfig);
	}
	await regenerateExtensionOutputs(directory, extensions, configuredExtensions, enabledKeys);
	formatFilesWithBundledBiome(directory, modifiedFiles.filter((filePath) => fs.existsSync(filePath)));
	const endTime = Date.now();
	logger.debug(`Trim extensions took ${endTime - startTime}ms`);
}
/**
* Regenerate the SCAPI custom-client registry and the extension locale files from what the
* selection keeps, instead of trimming extension markers out of generated code.
*
* A schema whose metadata names a disabled extension (`"extension": "<key>"` in its
* `.meta.json`) is deleted, with its generated types, before the registry is rebuilt.
*/
async function regenerateExtensionOutputs(directory, extensions, configuredExtensions, enabledKeys) {
	const scapiDir = path.join(directory, "src", "scapi");
	if (fs.existsSync(path.join(scapiDir, "custom-clients.ts"))) {
		const schemasDir = path.join(scapiDir, "schemas");
		const generatedDir = path.join(scapiDir, "generated");
		for (const schema of readAllSchemaMetadata(schemasDir)) {
			if (!schema.extension || extensions[schema.extension] !== false) continue;
			for (const dir of [schemasDir, generatedDir].filter((d) => fs.existsSync(d))) for (const file of fs.readdirSync(dir)) if (file.startsWith(`${schema.schemaName}.`)) fs.unlinkSync(path.join(dir, file));
		}
		generateCustomClientsFile(scapiDir);
	}
	await aggregateExtensionLocales({
		projectDirectory: directory,
		selectedExtensions: Object.fromEntries(enabledKeys.map((key) => configuredExtensions[key].folder).filter(Boolean).map((folder) => [folder, true])),
		silent: true
	});
}
/**
* Update the extension config file to only include the selected extensions.
* @param projectDirectory - The project directory
* @param extensionSelections - The selected extensions
*/
function updateExtensionConfig(projectDirectory, extensionSelections, preserveEnabled = false) {
	const extensionConfigPath = path.join(projectDirectory, "src", "extensions", "config.json");
	const extensionConfig = JSON.parse(fs.readFileSync(extensionConfigPath, "utf8"));
	Object.keys(extensionConfig.extensions).forEach((extensionKey) => {
		if (!extensionSelections[extensionKey]) delete extensionConfig.extensions[extensionKey];
		else if (!preserveEnabled) extensionConfig.extensions[extensionKey].enabled = true;
	});
	const json = JSON.stringify(extensionConfig, null, 4);
	fs.writeFileSync(extensionConfigPath, json, "utf8");
	return extensionConfigPath;
}
/**
* Process a file to trim extension-specific code based on markers.
* @param filePath - The file path to process
* @param extensions - The extension selections
*/
function processFile(filePath, extensions) {
	const source = fs.readFileSync(filePath, "utf-8");
	const trimmed = trimSource(source, extensions, filePath, { warn: (message) => logger.warn(message) });
	if (trimmed.removed) {
		try {
			fs.unlinkSync(filePath);
			logger.debug(`Deleted file ${filePath}`);
		} catch (e) {
			const error = e;
			logger.error(`Error deleting file ${filePath}: ${error.message}`);
			throw e;
		}
		return false;
	}
	if (trimmed.source !== source) try {
		fs.writeFileSync(filePath, trimmed.source);
		logger.debug(`Updated file ${filePath}`);
		return true;
	} catch (e) {
		const error = e;
		logger.error(`Error updating file ${filePath}: ${error.message}`);
		throw e;
	}
	return false;
}
/**
* Delete extension folders for disabled extensions.
* @param projectRoot - The project root directory
* @param extensions - The extension selections
* @param extensionConfig - The extension configuration
*/
function deleteExtensionFolders(projectRoot, extensions, extensionConfig) {
	const extensionsDir = path.join(projectRoot, "src", "extensions");
	if (!fs.existsSync(extensionsDir)) return;
	const configuredExtensions = extensionConfig.extensions;
	Object.keys(extensions).filter((ext) => extensions[ext] === false).forEach((extKey) => {
		const extensionMeta = configuredExtensions[extKey];
		if (extensionMeta?.folder) {
			const extensionFolderPath = path.join(extensionsDir, extensionMeta.folder);
			if (fs.existsSync(extensionFolderPath)) try {
				fs.rmSync(extensionFolderPath, {
					recursive: true,
					force: true
				});
				logger.debug(`Deleted extension folder: ${extensionFolderPath}`);
			} catch (err) {
				const error = err;
				if (error.code === "EPERM") logger.error(`Permission denied - cannot delete ${extensionFolderPath}. You may need to run with sudo or check permissions.`);
				else logger.error(`Error deleting ${extensionFolderPath}: ${error.message}`);
			}
		}
	});
}

//#endregion
export { getCompatibleExtensionKeys, parseCommerceBackend, stripBackendMarkers, trimCommerceBackend, trimExtensions };
//# sourceMappingURL=index.js.map