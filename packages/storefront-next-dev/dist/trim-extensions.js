import { t as logger } from "./logger.js";
import { n as formatFilesWithBundledBiome } from "./format-with-project-biome.js";
import { o as readAllSchemaMetadata } from "./schema-utils.js";
import { t as generateCustomClientsFile } from "./generate-custom-clients.js";
import { t as aggregateExtensionLocales } from "./aggregate-extension-locales.js";
import path from "path";
import { isExtensionEnabled, trimSource } from "@salesforce/storefront-next-runtime/extensions";
import fs from "fs";
import { pathToFileURL } from "url";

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
/** The files `copyExtensionFilesFromSource` would copy, with every one of them checked. */
function planCopy(sourceDirectory, projectDirectory, extension) {
	validateExtensionFiles(extension);
	const planned = [];
	for (const entry of extension.files ?? []) {
		const source = path.join(sourceDirectory, entry);
		const destination = path.join(projectDirectory, entry);
		if (!fs.existsSync(source) || fs.existsSync(destination)) continue;
		if (!isInside(fs.realpathSync(sourceDirectory), fs.realpathSync(source))) throw new Error(`Extension file "${entry}" resolves outside the source project`);
		if (!fs.statSync(source).isFile()) throw new Error(`Extension file "${entry}" is not a file`);
		assertDestinationInsideProject(projectDirectory, destination, `Extension file "${entry}" would be written outside the project directory`);
		planned.push({
			source,
			destination
		});
	}
	return planned;
}
/**
* Refuse, without touching anything, what installing the extension's files from `sourceDirectory` would refuse: what
* {@link copyExtensionFilesFromSource} and {@link hoistExtensionFiles} refuse. Lets the installation learn that before
* it copies the extension folder.
* @throws if either would
*/
function assertExtensionFilesInstallable(sourceDirectory, projectDirectory, extension) {
	planCopy(sourceDirectory, projectDirectory, extension);
	planHoist(sourceDirectory, projectDirectory, extension);
}
/**
* Copy the extension's files that a source project keeps at their project path, not in the extension folder: a project
* generated from the published template, where they were moved already. A file the project has, or the source does not
* have, is skipped. The links in the files are written for that place and stay as they are.
*
* Every file is checked before the first one is copied.
* @throws if an entry is not a file, resolves, symlinks included, outside the source project or to a destination
* outside the project
*/
function copyExtensionFilesFromSource(sourceDirectory, projectDirectory, extension) {
	for (const { source, destination } of planCopy(sourceDirectory, projectDirectory, extension)) {
		fs.mkdirSync(path.dirname(destination), { recursive: true });
		fs.copyFileSync(source, destination);
	}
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
* The keys a registry pins: the extensions of a `required` list. A minimum number pins none.
*
* @param required - Registry field `required`
*/
function getPinnedExtensions(required) {
	return Array.isArray(required) ? required : [];
}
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
* Resolve full transitive dependency chain in topological order (dependencies first).
* Example: resolveDependencies('BOPIS', config) → ['Store Locator', 'BOPIS']
*
* @param extensionKey - The extension key to resolve dependencies for
* @param config - The extension configuration
* @returns Array of extension keys in topological order (dependencies first, then the extension itself)
*/
function resolveDependencies(extensionKey, config) {
	const visited = /* @__PURE__ */ new Set();
	const result = [];
	function visit(key) {
		if (visited.has(key)) return;
		visited.add(key);
		const extension = config.extensions[key];
		if (!extension) return;
		const dependencies = extension.dependencies || [];
		for (const dep of dependencies) visit(dep);
		result.push(key);
	}
	visit(extensionKey);
	return result;
}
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
* Validate that no circular dependencies exist in the configuration.
* Throws a descriptive error if a cycle is found.
*
* @param config - The extension configuration to validate
* @throws Error if a circular dependency is detected
*/
function validateNoCycles(config) {
	const visiting = /* @__PURE__ */ new Set();
	const visited = /* @__PURE__ */ new Set();
	function visit(key, path$1) {
		if (visited.has(key)) return;
		if (visiting.has(key)) {
			const cycleStart = path$1.indexOf(key);
			const cyclePath = [...path$1.slice(cycleStart), key];
			throw new Error(`Circular dependency detected: ${cyclePath.join(" -> ")}`);
		}
		visiting.add(key);
		path$1.push(key);
		const extension = config.extensions[key];
		if (extension) {
			const dependencies = extension.dependencies || [];
			for (const dep of dependencies) visit(dep, path$1);
		}
		path$1.pop();
		visiting.delete(key);
		visited.add(key);
	}
	for (const key of Object.keys(config.extensions)) visit(key, []);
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
* Filter resolved dependencies to only those not yet installed.
* Returns dependencies in topological order (install order).
*
* @param extensionKey - The extension key to check dependencies for
* @param installedExtensions - Array of already installed extension keys
* @param config - The extension configuration
* @returns Array of missing extension keys in topological order (install order)
*/
function getMissingDependencies(extensionKey, installedExtensions, config) {
	const allDependencies = resolveDependencies(extensionKey, config);
	const installedSet = new Set(installedExtensions);
	return allDependencies.filter((key) => !installedSet.has(key));
}
/**
* Resolve dependencies for multiple extensions, merging and deduplicating the results.
* Returns all dependencies in topological order.
*
* @param extensionKeys - Array of extension keys to resolve dependencies for
* @param config - The extension configuration
* @returns Array of all extension keys in topological order (dependencies first)
*/
function resolveDependenciesForMultiple(extensionKeys, config) {
	const allDeps = /* @__PURE__ */ new Set();
	const result = [];
	for (const key of extensionKeys) {
		const deps = resolveDependencies(key, config);
		for (const dep of deps) if (!allDeps.has(dep)) {
			allDeps.add(dep);
			result.push(dep);
		}
	}
	return result;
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
/** A fixed/generated project cannot be converted to another backend by stripping source. */
function validateTemplateBackend(metadata, backend) {
	if (!(metadata.commerceBackend === void 0 ? supportedBackends(metadata.supportedCommerceBackends) : [parseCommerceBackend(metadata.commerceBackend)]).includes(backend)) throw new Error(`This template does not support ${backend.toUpperCase()}. Choose a compatible --template.`);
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
export { copyExtensionFilesFromSource as _, parseCommerceBackend as a, isInside as b, resolveDependencies as c, validateNoCycles as d, validateNoOverlappingKeys as f, assertExtensionFilesInstallable as g, isUninstallScript as h, getCompatibleExtensionKeys as i, resolveDependenciesForMultiple as l, getPinnedExtensions as m, trimExtensions as n, validateTemplateBackend as o, assertRequiredExtensions as p, DEFAULT_COMMERCE_BACKEND as r, getMissingDependencies as s, trimCommerceBackend as t, resolveDependentsForMultiple as u, hoistExtensionFiles as v, resolveExtensionFolder as x, assertDestinationInsideProject as y };