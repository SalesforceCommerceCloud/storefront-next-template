import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { parse } from "@babel/parser";
import traverseModule from "@babel/traverse";

//#region src/graphql/analyze-calls.ts
/** Exported names of the generated module that act as the inline placeholder. */
const PLACEHOLDERS = new Set(["gql", "graphql"]);
/** The addresses as a list: none when omitted. */
const moduleAddresses = (declared) => declared === void 0 ? [] : [declared].flat();
/** `from` followed by a quoted module specifier; comments may separate them and strings never span lines. */
const FROM_SPECIFIER = /\bfrom(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$))*(?:'([^'\n]*)'|"([^"\n]*)")/g;
const traverse = traverseModule.default || traverseModule;
const portable = (path$1) => path$1.replace(/\\/g, "/");
const withoutExtension = (path$1) => path$1.replace(/\.[cm]?[jt]s$/, "");
/**
* The identity of a configured module address under {@link matchesModule}: two addresses with the same key match the
* same imports. A `./` address is normalized and loses a trailing JS/TS extension; any other address is its own key.
*/
const addressKey = (declared) => declared.startsWith("./") ? `./${withoutExtension(posix.normalize(declared))}` : declared;
/**
* Matches an import specifier against the configured module address, lexically: no package, alias or tsconfig
* resolution and no file system access.
* @param specifier - Specifier of an import declaration.
* @param file - Project-relative POSIX path of the importing file; resolves relative specifiers.
* @param declared - Either an exact specifier (matched verbatim) or a `./`-prefixed project-relative address, which
* matches relative imports that resolve to it once a trailing JS/TS extension is ignored.
*/
function matchesModule(specifier, file, declared) {
	if (!declared.startsWith("./")) return specifier === declared;
	if (!specifier.startsWith(".")) return false;
	return `./${withoutExtension(posix.join(posix.dirname(portable(file)), portable(specifier)))}` === addressKey(declared);
}
/**
* Cheap lexical pre-filter for {@link analyzeCalls}: a placeholder is reached through an import of the configured
* module, so a file without such an import is never parsed. Strings and comments that merely resemble an import only
* add candidates; a specifier with a backslash escape is kept because its cooked value is hidden from raw text.
* @returns False only when {@link analyzeCalls} is guaranteed to find no placeholders.
*/
function mayUsePlaceholders(code, file, declared) {
	for (const match of code.matchAll(FROM_SPECIFIER)) {
		const specifier = match[1] ?? match[2];
		if (specifier.includes("\\") || matchesModule(specifier, portable(file), declared)) return true;
	}
	return false;
}
/** Steps through parentheses, `as`, `satisfies`, `<T>` assertions and `!` to the inner expression. */
function unwrap(path$1) {
	while (path$1.isTSAsExpression() || path$1.isTSTypeAssertion() || path$1.isTSNonNullExpression() || path$1.isTSSatisfiesExpression() || path$1.isParenthesizedExpression()) path$1 = path$1.get("expression");
	return path$1;
}
/** The exported name of a named import, whether written as an identifier or a string literal. */
const importedName = (node) => node.imported.type === "Identifier" ? node.imported.name : node.imported.value;
/**
* Parses one module and returns its placeholder calls in traversal order.
* Recognized: value imports named `gql` or `graphql` (renames and string-literal import names included) from the
* configured module. Type-only and namespace imports, local aliases and shadowed names are not.
* @param code - Complete module source; `.tsx` files enable JSX.
* @param file - Project-relative POSIX path, used for resolving relative imports and in diagnostics.
* @param declared - Module address; see {@link matchesModule}.
* @throws {SyntaxError} When the module does not parse.
* @throws {Error} Prefixed with `file:line:col` when a placeholder import is reassigned or a call does not have
* exactly one plain string literal (or expression-free template literal) argument.
*/
function analyzeCalls(code, file, declared) {
	file = portable(file);
	const plugins = ["typescript", "decorators-legacy"];
	if (file.endsWith(".tsx")) plugins.push("jsx");
	const ast = parse(code, {
		sourceType: "module",
		plugins
	});
	const calls = [];
	const fail = (node, message) => {
		const { line, column } = node.loc.start;
		throw new Error(`${file}:${line}:${column + 1}: ${message}`);
	};
	traverse(ast, { CallExpression(path$1) {
		const callee = unwrap(path$1.get("callee"));
		if (!callee.isIdentifier()) return;
		const binding = callee.scope.getBinding(callee.node.name);
		if (!binding?.path.isImportSpecifier()) return;
		const specifier = binding.path;
		if (specifier.node.importKind === "type") return;
		const declaration = specifier.parentPath.node;
		const name = importedName(specifier.node);
		if (declaration.importKind === "type" || !PLACEHOLDERS.has(name) || !matchesModule(declaration.source.value, file, declared)) return;
		if (binding.constantViolations.length > 0) fail(path$1.node, `${name} import is reassigned; its operation cannot be analyzed`);
		const args = path$1.get("arguments");
		const argument = args.length === 1 ? unwrap(args[0]).node : void 0;
		const text = argument?.type === "StringLiteral" ? argument.value : argument?.type === "TemplateLiteral" && argument.expressions.length === 0 ? argument.quasis[0].value.cooked : void 0;
		if (typeof text !== "string") fail(path$1.node, `${name}() needs exactly one string literal; template expressions are not supported`);
		const textLine = argument.loc.start.line;
		calls.push({
			node: path$1.node,
			text,
			textLine,
			name,
			binding
		});
	} });
	return calls;
}

//#endregion
//#region src/graphql/compare-text.ts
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
* Orders strings by UTF-16 code unit, the order of `Array.prototype.sort()` without a comparator. Unlike
* `localeCompare`, the result does not depend on the machine's ICU data or locale, so generated files come out the same
* everywhere and both output trees list their modules in one order.
*/
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;

//#endregion
//#region src/graphql/discover-sources.ts
/** File extensions that hold operation documents. */
const OPERATION_DOCUMENT_EXTENSIONS = [".graphql", ".gql"];
/** Whether the file name is an operation document. */
const isOperationDocument = (file) => OPERATION_DOCUMENT_EXTENSIONS.some((extension) => file.endsWith(extension));
/** Whether the file name is a TypeScript module that can hold inline operations (declaration files cannot). */
const isInlineCandidate = (file) => /\.tsx?$/.test(file) && !file.endsWith(".d.ts");
/** True when `file` is `directory` itself or lies inside it. */
function isInside(directory, file) {
	const path$1 = relative(directory, file);
	return path$1 === "" || !isAbsolute(path$1) && path$1 !== ".." && !path$1.startsWith(`..${sep}`);
}
/**
* Builds the predicate for the `exclude` option: a file is excluded when the project-relative POSIX path of the file
* or of one of its parent directories matches a glob (`*`, `**`, `?`, `{a,b}`; a plain path matches itself).
*/
function createExcludeMatcher(projectDirectory, patterns = []) {
	const root = resolve(projectDirectory);
	return (file) => {
		if (!patterns.length) return false;
		const parts = relative(root, resolve(file)).split(sep);
		return parts.some((_part, index) => {
			const path$1 = parts.slice(0, index + 1).join("/");
			return patterns.some((pattern) => posix.matchesGlob(path$1, pattern.replace(/^\.\//, "")));
		});
	};
}
/**
* Reads the operation sources below a source directory: the `.graphql` / `.gql` files and, when `graphqlModule` is
* given, the inline `gql('…')` calls in `.ts` / `.tsx` files. Each inline source carries the `graphqlModule` it was
* imported from, which selects the output tree it belongs to. Skips `node_modules`, declaration files and the excluded
* paths (the schema and the generated output). A schema definition file elsewhere in the tree is read as an operation
* document and rejected by the analysis, so keep it in an excluded path. A TypeScript file is parsed only if it
* imports one of the `graphqlModule`s.
* @param projectDirectory - Project root.
* @param options.sourceDirectory - Directory to scan, relative to the root; a missing directory yields no sources.
* @param options.excluded - Absolute files or directories to skip.
* @param options.isExcluded - Further paths to skip, for example from `createExcludeMatcher`.
* @param options.graphqlModule - Import specifier (or `./`-prefixed project-relative address) of a generated `gql`
* module, or several; omitted, inline operations are not discovered. A call whose import several of them match is
* reported once, with the first.
* @returns Sources ordered by project-relative POSIX path (the calls of one file in source order); inline sources
* carry the 1-based `line` on which the literal opens and the `module` they were imported from.
* @throws {Error} Prefixed with `file:line:col` when a TypeScript file does not parse or a placeholder call is invalid.
*/
function discoverSources(projectDirectory, options) {
	const root = resolve(projectDirectory, options.sourceDirectory);
	const excluded = (options.excluded ?? []).map((path$1) => resolve(path$1));
	const modules = moduleAddresses(options.graphqlModule);
	const index = options.index;
	const isCandidate = (file) => isOperationDocument(file) || modules.length > 0 && isInlineCandidate(file);
	const files = new Map(index?.files);
	let candidates;
	if (index?.files) {
		candidates = [...index.dirty].filter((file) => isInside(root, file));
		for (const file of candidates) files.delete(file);
		candidates = candidates.filter((file) => {
			if (!isCandidate(file)) return false;
			try {
				return lstatSync(file, { throwIfNoEntry: false })?.isFile();
			} catch (error) {
				if (error.code === "ENOTDIR") return false;
				throw error;
			}
		});
	} else try {
		candidates = readdirSync(root, {
			recursive: true,
			withFileTypes: true
		}).filter((entry) => entry.isFile() && isCandidate(entry.name)).map((entry) => join(entry.parentPath, entry.name));
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		candidates = [];
	}
	const read = (file) => {
		const project = relative(resolve(projectDirectory), file).split(sep).join("/");
		const text = readFileSync(file, "utf8");
		if (isOperationDocument(file)) return [{
			file: project,
			text
		}];
		return modules.filter((module) => mayUsePlaceholders(text, project, module)).flatMap((module) => analyzeCalls(text, project, module).map((call) => ({
			position: call.node.start,
			source: {
				file: project,
				text: call.text,
				line: call.textLine,
				inline: true,
				module
			}
		}))).filter(({ position }, i, all) => all.findIndex((call) => call.position === position) === i).sort((a, b) => a.position - b.position).map(({ source }) => source);
	};
	for (const file of candidates) {
		if (relative(root, file).split(sep).includes("node_modules") || excluded.some((path$1) => isInside(path$1, file)) || options.isExcluded?.(file)) continue;
		const sources = read(file);
		if (sources.length) files.set(file, sources);
	}
	if (index) {
		index.files = files;
		index.dirty.clear();
	}
	return [...files.values()].flat().sort((a, b) => compareText(a.file, b.file));
}

//#endregion
export { isOperationDocument as a, analyzeCalls as c, isInside as i, mayUsePlaceholders as l, discoverSources as n, compareText as o, isInlineCandidate as r, addressKey as s, createExcludeMatcher as t, moduleAddresses as u };
//# sourceMappingURL=discover-sources.js.map