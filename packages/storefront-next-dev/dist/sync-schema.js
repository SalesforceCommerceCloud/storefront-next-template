import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import "@salesforce/storefront-next-runtime/graphql/assert";

//#region src/graphql/write-if-changed.ts
/** Whether writing `text` to `file` would change it; `normalize` is applied to both texts, as in {@link writeFileIfChanged}. */
function fileWouldChange(file, text, normalize = (t) => t) {
	return !existsSync(file) || normalize(readFileSync(file, "utf8")) !== normalize(text);
}
/**
* Writes `text` to `file`, creating its directory, unless the file already has the same content.
* An identical file stays as it is: rewriting it would make a file watcher report a change and sync again.
* @param normalize - Applied to both texts before they are compared, so differences it hides (line endings, a header
* year) do not count as a change. The text is written as given.
* @returns Whether the file was written.
*/
function writeFileIfChanged(file, text, normalize = (t) => t) {
	if (!fileWouldChange(file, text, normalize)) return false;
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
	return true;
}

//#endregion
//#region src/graphql/schema-exceptions.ts
function isException(value) {
	if (typeof value !== "object" || value === null) return false;
	const entry = value;
	return typeof entry.type === "string" && typeof entry.path === "string" && typeof entry.message === "string" && typeof entry.approved === "boolean" && (entry.reason === void 0 || typeof entry.reason === "string");
}
/**
* Reads the exceptions file.
* @param file - Absolute path of the file.
* @returns The exceptions; empty when the file does not exist.
* @throws {Error} When the file is not valid JSON or not a list of exceptions. The message starts with the path.
*/
function readExceptions(file) {
	if (!existsSync(file)) return [];
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		throw new Error(`${file}: not valid JSON`);
	}
	if (!Array.isArray(parsed) || !parsed.every(isException)) throw new Error(`${file}: expected a list of { type, path, message, approved }`);
	return parsed;
}
/**
* Writes the exceptions file unless it already has this content, or removes it when the list is empty so nothing is left behind.
* @param file - Absolute path of the file.
* @param exceptions - The exceptions to keep.
*/
function writeExceptions(file, exceptions) {
	if (exceptions.length === 0) {
		rmSync(file, { force: true });
		return;
	}
	writeFileIfChanged(file, `${JSON.stringify(exceptions, null, 2)}\n`);
}
/**
* Marks exceptions as approved.
* @param exceptions - The exceptions read from the file.
* @param options.all - Approve every exception.
* @param options.paths - Approve the exceptions on these schema coordinates, for example `Query.legacy`.
* @param options.reason - Recorded on each approved exception; an earlier reason stays when none is given.
* @returns A new list; the input is not changed.
* @throws {Error} When nothing is selected or a path matches no exception.
*/
function approveExceptions(exceptions, options) {
	const { all = false, paths = [], reason } = options;
	if (!all && paths.length === 0) throw new Error("Select the changes to approve: all, or one or more paths.");
	const unknown = paths.find((path$1) => !exceptions.some((exception) => exception.path === path$1));
	if (unknown !== void 0) throw new Error(`No pending breaking change on ${unknown}`);
	return exceptions.map((exception) => {
		if (!all && !paths.includes(exception.path)) return exception;
		const approved = {
			...exception,
			approved: true
		};
		if (reason !== void 0) approved.reason = reason;
		return approved;
	});
}

//#endregion
//#region src/graphql/sync-schema.ts
/** The files beside the SDL file that carry a decision about breaking changes: `schema.draft.graphql`, `schema.exceptions.json`. */
function contractPaths(file) {
	const stem = join(dirname(file), basename(file, extname(file)));
	return {
		draft: `${stem}.draft${extname(file)}`,
		exceptions: `${stem}.exceptions.json`
	};
}

//#endregion
export { writeExceptions as i, approveExceptions as n, readExceptions as r, contractPaths as t };