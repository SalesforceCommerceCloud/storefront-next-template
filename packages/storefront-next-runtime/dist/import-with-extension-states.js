import fs from "node:fs";
import path from "node:path";
import fs$1 from "node:fs/promises";

//#region src/extensions/read-registry.ts
/** File name of the registry inside the extensions directory. */
const EXTENSION_REGISTRY_FILE = "config.json";
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isMissing = (error) => {
	const code = error.code;
	return code === "ENOENT" || code === "ENOTDIR";
};
const readFailure = (file, error) => new Error(`[storefront-next-runtime] Failed to read ${file}.\n${error.message}`, { cause: error });
/** The registry flags a vertical can patch (`src/verticals/<name>/extensions/config.json`). */
const VERTICAL_FLAGS = ["enabled", "defaultOn"];
/** Where the registry of the vertical named by `VERTICAL` lives, whether or not the vertical has created it yet. */
function verticalRegistryPath(extensionsDirectory) {
	const vertical = process.env.VERTICAL;
	if (!vertical) return void 0;
	return path.join(extensionsDirectory, "..", "verticals", vertical, "extensions", EXTENSION_REGISTRY_FILE);
}
/**
* The registry file of the vertical named by `VERTICAL`, when `extensionsDirectory` belongs to the monorepo source
* tree (`src/verticals` next to it) and the vertical has one of its own.
*/
function verticalRegistryFile(extensionsDirectory) {
	const file = verticalRegistryPath(extensionsDirectory);
	return file && fs.existsSync(file) ? file : void 0;
}
/**
* Every file the registry returned by `readExtensionRegistry` is built from, whether or not it exists yet: the
* registry of `extensionsDirectory`, then the one of the vertical named by `VERTICAL`. A watcher on these files sees
* every change that can alter the registry, including the vertical creating its file.
*
* Environment variables:
* - `VERTICAL` (optional, e.g. `grocery`): adds the registry of that vertical in the monorepo source tree.
*
* @param extensionsDirectory - The `src/extensions` directory of the project
*/
function getExtensionRegistryFiles(extensionsDirectory) {
	const vertical = verticalRegistryPath(extensionsDirectory);
	return [path.join(extensionsDirectory, EXTENSION_REGISTRY_FILE), ...vertical ? [vertical] : []];
}
/**
* Applies the flags of the vertical registry to the canonical one, the way the mirror merges them into a flat project:
* only `enabled` and `defaultOn`, only for extensions the canonical registry has. Everything else in the vertical
* registry is ignored here; the mirror rejects what it does not accept.
*/
function applyVerticalFlags(registry, vertical) {
	const extensions = { ...registry.extensions };
	for (const [key, patch] of Object.entries(vertical.extensions)) {
		if (!(key in extensions)) continue;
		const flags = Object.fromEntries(VERTICAL_FLAGS.filter((flag) => patch[flag] !== void 0).map((flag) => [flag, patch[flag]]));
		extensions[key] = {
			...extensions[key],
			...flags
		};
	}
	return {
		...registry,
		extensions
	};
}
/** The registry the reader returns: the vertical's flags applied, and every extension on in a Vitest run. */
function finalizeRegistry(registry, vertical) {
	const patched = vertical ? applyVerticalFlags(registry, vertical) : registry;
	if (!process.env.VITEST) return patched;
	return {
		...patched,
		extensions: Object.fromEntries(Object.entries(patched.extensions).map(([key, entry]) => [key, {
			...entry,
			enabled: true
		}]))
	};
}
function parseRegistry(content, file) {
	const invalid = (detail, cause) => new Error(`[storefront-next-runtime] Invalid ${file}.\n${detail}`, { cause });
	let registry;
	try {
		registry = JSON.parse(content);
	} catch (error) {
		throw invalid(error.message, error);
	}
	if (!isObject(registry)) throw invalid("It must contain a JSON object.");
	const { extensions = {}, required } = registry;
	if (!isObject(extensions)) throw invalid("`extensions` must be an object.");
	if (required !== void 0 && typeof required !== "number" && !(Array.isArray(required) && required.every((key) => typeof key === "string"))) throw invalid("`required` must be a number or an array of extension keys.");
	for (const [key, entry] of Object.entries(extensions)) {
		if (!isObject(entry)) throw invalid(`\`extensions.${key}\` must be an object.`);
		for (const flag of VERTICAL_FLAGS) if (entry[flag] !== void 0 && typeof entry[flag] !== "boolean") throw invalid(`\`extensions.${key}.${flag}\` must be a boolean.`);
		const { dependencies } = entry;
		if (dependencies !== void 0 && (!Array.isArray(dependencies) || dependencies.some((dependency) => typeof dependency !== "string"))) throw invalid(`\`extensions.${key}.dependencies\` must be an array of extension keys.`);
		const { folder } = entry;
		if (folder !== void 0 && (typeof folder !== "string" || folder === "" || folder === "." || folder === ".." || /[\\/]/.test(folder))) throw invalid(`\`extensions.${key}.folder\` must be the name of a single folder.`);
	}
	return {
		...registry,
		extensions
	};
}
/**
* Reads the extension registry `<extensionsDirectory>/config.json`. Server-only: it uses Node file APIs.
*
* No registry file yields `undefined`: such a project has no registered extensions, so nothing is switched off. In
* the monorepo source tree (`src/verticals` next to the extensions directory) the registry is read the same way, with
* the flags of the vertical named by the `VERTICAL` environment variable applied on top (see `applyVerticalFlags`); no
* `VERTICAL` means the canonical registry. A registry that cannot be read or does not have the expected shape throws,
* naming the file; a wrong `enabled` (a string, say) must never be read as "on".
*
* Environment variables:
* - `VERTICAL` (optional, e.g. `grocery`): the vertical whose registry flags apply in the monorepo source tree. Not
*   read in a flat project.
* - `VITEST` (set by Vitest, `true`): every extension reads as enabled, whatever the flags say, so a test run covers
*   the code of disabled extensions too. The dev server and the build never run under Vitest.
*
* @param extensionsDirectory - The `src/extensions` directory of the project
*/
async function readExtensionRegistry(extensionsDirectory) {
	const registry = await readRegistryFile(path.join(extensionsDirectory, EXTENSION_REGISTRY_FILE));
	if (!registry) return void 0;
	const file = verticalRegistryFile(extensionsDirectory);
	return finalizeRegistry(registry, file ? await readRegistryFile(file) : void 0);
}
/** Synchronous `readExtensionRegistry`, for build steps that cannot await. */
function readExtensionRegistrySync(extensionsDirectory) {
	const registry = readRegistryFileSync(path.join(extensionsDirectory, EXTENSION_REGISTRY_FILE));
	if (!registry) return void 0;
	const file = verticalRegistryFile(extensionsDirectory);
	return finalizeRegistry(registry, file ? readRegistryFileSync(file) : void 0);
}
async function readRegistryFile(file) {
	let content;
	try {
		content = await fs$1.readFile(file, "utf8");
	} catch (error) {
		if (isMissing(error)) return void 0;
		throw readFailure(file, error);
	}
	return parseRegistry(content, file);
}
function readRegistryFileSync(file) {
	let content;
	try {
		content = fs.readFileSync(file, "utf8");
	} catch (error) {
		if (isMissing(error)) return void 0;
		throw readFailure(file, error);
	}
	return parseRegistry(content, file);
}

//#endregion
//#region src/extensions/states.ts
/**
* Whether an extension is on: `enabled`, else `defaultOn`, else on. This is the one place the rule lives.
*/
function isExtensionEnabled(entry) {
	return entry.enabled ?? entry.defaultOn ?? true;
}
/** The effective state of every extension of the registry, keyed by extension key. */
function resolveExtensionStates(registry) {
	return Object.fromEntries(Object.entries(registry.extensions).map(([key, entry]) => [key, isExtensionEnabled(entry)]));
}
/** The keys that are on, in the order of `states`. */
function getEnabledExtensionKeys(states) {
	return Object.keys(states).filter((key) => states[key]);
}
/**
* Whether the extension folder `folder` takes part in the project: it does while any registry entry that owns it is
* on. A folder no entry owns (an extension of the project itself that was never registered) and a missing registry
* leave it on, so enforcing `enabled` never switches off something that was not registered.
*/
function isExtensionFolderEnabled(registry, folder) {
	const owners = Object.values(registry?.extensions ?? {}).filter((entry) => entry.folder === folder);
	return owners.length === 0 || owners.some(isExtensionEnabled);
}
/** The folders of `folders` that take part in the project, in their order. See `isExtensionFolderEnabled`. */
function filterEnabledExtensionFolders(registry, folders) {
	return folders.filter((folder) => isExtensionFolderEnabled(registry, folder));
}

//#endregion
//#region src/extensions/trim-source.ts
/** Substring every extension marker contains; a source without it needs no trimming. */
const EXTENSION_MARKER = "@sfdc-extension";
const SINGLE_LINE_MARKER = "@sfdc-extension-line";
const BLOCK_MARKER_START = "@sfdc-extension-block-start";
const BLOCK_MARKER_END = "@sfdc-extension-block-end";
const FILE_MARKER = "@sfdc-extension-file";
/**
* Apply the extension markers of one source file to the enabled/disabled states: `@sfdc-extension-file` drops the
* file of a disabled extension, `@sfdc-extension-line` drops its marker and the line below, and
* `@sfdc-extension-block-start`/`-end` drop everything in between. Pure: the trimmer writes the result to disk, the
* build gate hands it to the bundler.
*
* @param source - The source file's content
* @param extensions - Enabled (`true`) or disabled (`false`) per extension key; must not be empty
* @param filePath - Only for messages
* @param options - See `TrimSourceOptions`
* @throws When block markers do not pair up
*/
function trimSource(source, extensions, filePath, options = {}) {
	if (source.includes(FILE_MARKER)) {
		const markerLine = source.split("\n").find((line) => line.includes(FILE_MARKER));
		const extMatch = Object.keys(extensions).find((ext) => markerLine.includes(ext));
		if (!extMatch) options.warn?.(`File ${filePath} is marked with ${markerLine} but it does not match any known extensions`);
		else if (extensions[extMatch] === false) return {
			removed: true,
			extension: extMatch
		};
	}
	if (!Object.keys(extensions).some((key) => source.includes(key))) return {
		removed: false,
		source
	};
	const lines = source.split("\n");
	const newLines = [];
	const blockMarkers = [];
	let skippingBlock = false;
	let i = 0;
	const dropped = (count) => {
		if (options.preserveLines) newLines.push(...Array(count).fill(""));
	};
	while (i < lines.length) {
		const line = lines[i];
		if (line.includes(SINGLE_LINE_MARKER)) {
			const matchingExtension = Object.keys(extensions).find((extension) => line.includes(extension));
			if (matchingExtension && extensions[matchingExtension] === false) {
				dropped(Math.min(2, lines.length - i));
				i += 2;
				continue;
			}
		} else if (line.includes(BLOCK_MARKER_START)) {
			const matchingExtension = Object.keys(extensions).find((extension) => line.includes(extension));
			if (matchingExtension) {
				blockMarkers.push({ extension: matchingExtension });
				skippingBlock = blockMarkers.some(({ extension }) => extensions[extension] === false);
			} else options.warn?.(`Unknown marker found in ${filePath} at line ${i}: \n${line}`);
		} else if (line.includes(BLOCK_MARKER_END)) {
			const matchingExtension = Object.keys(extensions).find((extension) => line.includes(extension));
			if (matchingExtension) {
				if (blockMarkers.length === 0) throw new Error(`Block marker mismatch in ${filePath}, encountered end marker ${matchingExtension} without a matching start marker at line ${i}:\n${lines[i]}`);
				const startMarker = blockMarkers.pop();
				if (startMarker.extension !== matchingExtension) throw new Error(`Block marker mismatch in ${filePath}, expected end marker for ${startMarker.extension} but got ${matchingExtension} at line ${i}:\n${lines[i]}`);
				const closedDisabledBlock = extensions[startMarker.extension] === false;
				skippingBlock = blockMarkers.some(({ extension: blockExtension }) => extensions[blockExtension] === false);
				if (closedDisabledBlock || skippingBlock) {
					dropped(1);
					i++;
					continue;
				}
			}
		}
		if (!skippingBlock) newLines.push(line);
		else dropped(1);
		i++;
	}
	if (blockMarkers.length > 0) throw new Error(`Unclosed end marker found in ${filePath}: ${blockMarkers[blockMarkers.length - 1].extension}`);
	return {
		removed: false,
		source: newLines.join("\n")
	};
}

//#endregion
//#region src/extensions/import-with-extension-states.ts
/**
* Imports a TypeScript file through jiti with the code of disabled extensions left out, so a file such as
* `config.server.ts` that is loaded outside the Vite module graph sees the same extension states as the build.
*
* The states come from `<projectDirectory>/src/extensions/config.json`. A project without that registry, a registry
* without a disabled extension, and a file without `@sfdc-extension` markers are imported unchanged.
*
* Environment variables (read by `readExtensionRegistrySync`, which supplies the registry):
* - `VERTICAL` (optional, e.g. `grocery`): in the monorepo source tree, the vertical whose registry flags apply.
* - `VITEST` (set by Vitest, `true`): every extension reads as enabled, so the file is imported unchanged.
*
* @param importer - A jiti instance
* @param file - Absolute path of the TypeScript file
* @param projectDirectory - Project root, which holds `src/extensions/config.json`
* @throws When the registry is invalid or the markers of the file do not pair up
*/
async function importWithExtensionStates(importer, file, projectDirectory) {
	const registry = readExtensionRegistrySync(path.join(projectDirectory, "src", "extensions"));
	const states = registry ? resolveExtensionStates(registry) : {};
	if (!Object.values(states).includes(false)) return importer.import(file);
	const source = fs.readFileSync(file, "utf8");
	if (!source.includes(EXTENSION_MARKER)) return importer.import(file);
	const trimmed = trimSource(source, states, file);
	if (trimmed.removed) throw new Error(`[storefront-next-runtime] ${file} belongs to the disabled extension ${trimmed.extension}.`);
	return importer.evalModule(trimmed.source, {
		filename: file,
		ext: path.extname(file),
		async: true
	});
}

//#endregion
export { getEnabledExtensionKeys as a, resolveExtensionStates as c, readExtensionRegistry as d, readExtensionRegistrySync as f, filterEnabledExtensionFolders as i, EXTENSION_REGISTRY_FILE as l, EXTENSION_MARKER as n, isExtensionEnabled as o, trimSource as r, isExtensionFolderEnabled as s, importWithExtensionStates as t, getExtensionRegistryFiles as u };
//# sourceMappingURL=import-with-extension-states.js.map