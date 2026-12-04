import { n as discoverSources, t as createExcludeMatcher, u as moduleAddresses } from "./discover-sources.js";
import { parse } from "graphql";
import { relative, resolve } from "node:path";

//#region src/graphql/codegen-loader.ts
/** The directory in front of the first path segment with a glob character (`*?[]{}`); `.` when there is none. */
function staticPrefix(pointer) {
	const segments = pointer.split("/");
	const globAt = segments.findIndex((segment) => /[*?[\]{}]/.test(segment));
	return globAt === -1 ? pointer : segments.slice(0, globAt).join("/") || ".";
}
/**
* Reads the inline `gql('…')` / `graphql('…')` operations below a directory.
* @param pointer - Directory to scan, or a glob whose leading directory is scanned, relative to the project root or
* absolute; a missing directory yields nothing.
* @param options.graphqlModule - Import specifier(s) of the generated `gql` module; required.
* @param options.exclude - Globs of files and directories to skip.
* @param options.cwd - Project root; defaults to the process working directory.
* @returns One source per call, in file order.
* @throws {Error} When `graphqlModule` is missing, a file does not parse, or a call is not one static string. The
* message starts with `file:line:col`.
*/
function loadInlineOperations(pointer, options) {
	const { graphqlModule, exclude } = options;
	if (moduleAddresses(graphqlModule).length === 0) throw new Error("The inline operation loader needs the graphqlModule option");
	const root = resolve(options.cwd ?? process.cwd());
	return discoverSources(root, {
		sourceDirectory: relative(root, resolve(root, staticPrefix(pointer))),
		isExcluded: createExcludeMatcher(root, exclude),
		graphqlModule
	}).filter((source) => source.inline).map((source) => ({
		location: `${resolve(root, source.file)}:${source.line}`,
		rawSDL: source.text,
		document: parse(source.text, { noLocation: true })
	}));
}
/**
* The `documents` entry that loads the inline operations below a directory. The entry's key is the glob
* `<directory>/**\/*.{ts,tsx}`, which is what lets Codegen's watch mode rerun when an inline call changes. Codegen's type
* for a loader entry admits neither a function nor the loader's own options, so this builds the entry once, typed.
* @param options.graphqlModule - Import specifier(s) of the generated `gql` module; required.
* @param options.exclude - Globs of files and directories to skip.
* @param options.directory - Directory to scan, relative to the project root; default `src`.
* @returns An entry for the Codegen `documents` array.
*/
function inlineOperations(options) {
	const { directory = "src",...loaderOptions } = options;
	return { [`${directory}/**/*.{ts,tsx}`]: {
		loader: loadInlineOperations,
		...loaderOptions
	} };
}
var codegen_loader_default = loadInlineOperations;

//#endregion
export { inlineOperations as n, loadInlineOperations as r, codegen_loader_default as t };
//# sourceMappingURL=codegen-loader2.js.map