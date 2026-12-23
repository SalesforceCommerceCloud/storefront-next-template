import { t as logger } from "../chunks/logger.js";
import { t as GRAPHQL_RESOLVE_ONLY_ENV } from "../chunks/graphqlOperationsLoader.js";
import { a as isOperationDocument, c as analyzeCalls, i as isInside, l as mayUsePlaceholders, n as discoverSources, r as isInlineCandidate, s as addressKey, t as createExcludeMatcher, u as moduleAddresses } from "./chunks/discover-sources.js";
import { a as DEFAULT_SCALAR_TYPES, i as generatedHeader, n as generateOperations, o as documentExportName, r as skippedOperationWarning, t as pruneGeneratedModules } from "./chunks/prune-modules.js";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Kind, buildSchema, parse, printSchema } from "graphql";
import { AsyncLocalStorage } from "node:async_hooks";
import { assertNoSubscriptions } from "@salesforce/storefront-next-runtime/graphql/assert";

//#region src/graphql/generate-resolver-types.ts
const RESOLVER_PACKAGES = [
	"@graphql-codegen/core",
	"@graphql-codegen/typescript",
	"@graphql-codegen/typescript-resolvers"
];
/**
* Loads the Codegen packages the resolver types are generated with.
* @param load - Loads a module by specifier; tests replace it.
* @throws {Error} Naming the package and the install command when one is not installed.
*/
async function loadResolverCodegen(load = (specifier) => import(specifier)) {
	const modules = [];
	for (const specifier of RESOLVER_PACKAGES) try {
		modules.push(await load(specifier));
	} catch (error) {
		if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
		throw new Error(`The resolver types are generated with GraphQL Code Generator, but "${specifier}" is not installed. Install the plugins: pnpm add -D ${RESOLVER_PACKAGES.join(" ")}`, { cause: error });
	}
	const [core, typescript, resolvers] = modules;
	return {
		codegen: core.codegen,
		typescript,
		resolvers
	};
}
/**
* Codegen re-exports the type of an externally mapped enum as `export { Name };`, which `verbatimModuleSyntax` rejects.
* The file holds only types, so every such re-export is a type re-export.
*/
const TYPE_REEXPORT = /^export \{ (\w+) \};$/gm;
/** The entries of a name-to-specifier map whose name the schema defines. */
function definedIn(schema, map) {
	return map && Object.fromEntries(Object.entries(map).filter(([name]) => schema.getType(name) !== void 0));
}
/**
* Renders the resolver types file.
* @param options.schema - The composed schema.
* @param options.scalars - Scalar-to-TypeScript map, defaults included; Codegen types a scalar without an entry as `unknown`.
* @param options.header - The generated-file header.
* @param options.contextType - See `GraphqlResolverTypesOptions.contextType`.
* @param options.mappers - See `GraphqlResolverTypesOptions.mappers`.
* @param options.enumValues - See `GraphqlResolverTypesOptions.enumValues`.
* @returns TypeScript source, starting with the header.
* @throws {Error} When a Codegen package is missing or Codegen rejects the configuration.
*/
async function renderResolverTypes(options) {
	const { schema, scalars, header, contextType, mappers, enumValues } = options;
	const { codegen, typescript, resolvers } = await loadResolverCodegen();
	return `${header}${(await codegen({
		filename: "resolver-types.ts",
		schema: parse(printSchema(schema)),
		schemaAst: schema,
		documents: [],
		config: {
			scalars,
			useTypeImports: true,
			enumsAsTypes: true,
			contextType,
			mappers: definedIn(schema, mappers),
			enumValues: definedIn(schema, enumValues)
		},
		plugins: [{ typescript: {} }, { "typescript-resolvers": {} }],
		pluginMap: {
			typescript,
			"typescript-resolvers": resolvers
		}
	})).replace(TYPE_REEXPORT, "export type { $1 };")}`;
}

//#endregion
//#region src/graphql/schema-diff.ts
/** The accepted schema is not a valid schema: it does not parse, or it parses but fails SDL validation. */
var ContractSchemaError = class extends Error {
	constructor(cause) {
		super(cause.message, { cause });
		this.name = "ContractSchemaError";
	}
};
/** The identity of a change, which is what an exception has to match. */
function exceptionKey(change) {
	return JSON.stringify([
		change.type,
		change.path,
		change.message
	]);
}
/** Whether `error` is Node saying that `@graphql-inspector/core` itself, not one of its dependencies, is not installed. */
function isInspectorMissing(error) {
	const { code, message: message$1 } = error;
	return code === "ERR_MODULE_NOT_FOUND" && /Cannot find package '@graphql-inspector\/core'/.test(String(message$1));
}
/**
* Whether the optional `@graphql-inspector/core` is installed; without it the schema contract is not checked.
* @param load - Imports the package; replaced in tests.
* @throws {Error} When the package is installed but cannot be loaded, so a broken install does not switch the check off.
*/
async function hasInspector(load = () => import("@graphql-inspector/core")) {
	try {
		await load();
		return true;
	} catch (error) {
		if (isInspectorMissing(error)) return false;
		throw error;
	}
}
/**
* Every difference between two SDL texts, with the removal of an already deprecated field, enum value or input field
* reported as `DANGEROUS`. The inspector's rule for that also downgrades every removed type, which is why a removed type
* is reported as `BREAKING` here: a client can still select it, for example in a fragment on an interface member.
*/
async function diffSdl(contractSdl, nextSdl) {
	const [{ diff, DiffRule }, { buildSchema: buildSchema$1 }] = await Promise.all([import("@graphql-inspector/core"), import("graphql")]);
	let contract;
	try {
		contract = buildSchema$1(contractSdl);
	} catch (error) {
		throw new ContractSchemaError(error);
	}
	return (await diff(contract, buildSchema$1(nextSdl), [DiffRule.suppressRemovalOfDeprecatedField])).map((change) => ({
		type: String(change.type),
		level: change.type === "TYPE_REMOVED" ? "BREAKING" : change.criticality.level,
		path: change.path ?? "",
		message: change.message
	}));
}
/**
* Decides whether the next schema may replace the contract.
* @param options.contractSdl - The accepted schema, or `undefined` when there is none yet (the next schema is accepted).
* @param options.nextSdl - The schema the project builds now.
* @param options.exceptions - The exceptions read from the exceptions file.
* @throws {ContractSchemaError} When the contract SDL is not a valid schema.
* @throws {Error} When `@graphql-inspector/core` is not installed or the next SDL text is not a valid schema.
*/
async function reconcileSchema(options) {
	const { contractSdl, nextSdl, exceptions } = options;
	if (contractSdl === void 0) return {
		action: "accept",
		changes: [],
		blocking: [],
		exceptions: []
	};
	const changes = await diffSdl(contractSdl, nextSdl);
	const approved = new Set(exceptions.filter((exception) => exception.approved).map(exceptionKey));
	const blocking = changes.filter((change) => change.level === "BREAKING" && !approved.has(exceptionKey(change)));
	if (blocking.length === 0) return {
		action: "accept",
		changes,
		blocking,
		exceptions: []
	};
	const known = new Map(exceptions.map((exception) => [exceptionKey(exception), exception]));
	const kept = /* @__PURE__ */ new Map();
	for (const change of changes.filter((candidate) => candidate.level === "BREAKING")) {
		const key = exceptionKey(change);
		kept.set(key, known.get(key) ?? {
			type: change.type,
			path: change.path,
			message: change.message,
			approved: false
		});
	}
	return {
		action: "blocked",
		changes,
		blocking,
		exceptions: [...kept.values()]
	};
}

//#endregion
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

//#endregion
//#region src/graphql/sync-schema.ts
const SCHEMA_FILE_HEADER = "# Generated from the schema module by the graphqlOperations plugin. Do not edit.\n";
/** The files beside the SDL file that carry a decision about breaking changes: `schema.draft.graphql`, `schema.exceptions.json`. */
function contractPaths(file) {
	const stem = join(dirname(file), basename(file, extname(file)));
	return {
		draft: `${stem}.draft${extname(file)}`,
		exceptions: `${stem}.exceptions.json`
	};
}
/**
* The `graphql` package the project itself resolves: a schema built by it can only be printed by the same instance
* (graphql-js rejects types from another copy), whichever copy the SDK resolved.
*/
async function projectGraphql(root) {
	return await import(pathToFileURL(createRequire(join(root, "package.json")).resolve("graphql")).href);
}
/** Removes what an earlier decision left behind: the draft schema and the exceptions. */
function clearDecision(paths) {
	rmSync(paths.draft, { force: true });
	writeExceptions(paths.exceptions, []);
}
/** Reconciles the schemas; a contract that is not a valid schema is reported with its file, since a merge conflict is the usual cause. */
async function reconcile(file, options) {
	try {
		return await reconcileSchema(options);
	} catch (error) {
		if (!(error instanceof ContractSchemaError)) throw error;
		throw new Error(`${file}: ${error.message}\nThe schema contract must be valid GraphQL. If a merge conflict left markers in it, resolve them or restore the file from the base branch.`);
	}
}
/**
* Loads the schema module and writes its printed schema to the SDL file unless it is already up to date or holds back
* breaking changes nobody approved. Then the SDL file keeps the accepted schema, the draft file holds the new one and
* the exceptions file lists the breaking changes to approve. Leftovers of an earlier decision are removed whenever the
* schema becomes the contract or equals it again. Without the inspector the schema is written without a check.
* @param options.root - Project root, passed to Vite so the module loads like the rest of the project.
* @param options.module - Absolute path of the schema module. Its default export is a `GraphQLSchema`, or a function
* (sync or async) that returns one.
* @param options.file - Absolute path of the SDL file to write.
* @param options.alias - Import aliases of the project (for example `@/`), normally `config.resolve.alias`.
* @param options.check - Writes and deletes nothing; `written` says whether the SDL file differs from the module's
* schema (a breaking change nobody approved included), and `blocked` and `accepted` stay empty.
* @throws {Error} When the module cannot be loaded or does not export a schema, the schema declares subscriptions (they
* are not supported), the SDL file is not a valid schema (the message names it), the exceptions file is invalid (the
* message names it) or the inspector is installed but broken.
*/
async function syncSchemaFile(options) {
	const { runnerImport } = await import("vite");
	const { module, dependencies } = await runnerImport(options.module, {
		configFile: false,
		root: options.root,
		logLevel: "silent",
		resolve: { alias: options.alias }
	});
	const exported = module.default;
	const schema = typeof exported === "function" ? await exported() : exported;
	const graphql = await projectGraphql(options.root);
	if (!graphql.isSchema(schema)) throw new Error(`the schema module must default-export a GraphQLSchema or a function that returns one`);
	assertNoSubscriptions(schema);
	const text = `${SCHEMA_FILE_HEADER}${graphql.printSchema(schema)}\n`;
	const contract = existsSync(options.file) ? readFileSync(options.file, "utf8").replace(/\r\n/g, "\n") : void 0;
	const watched = dependencies.map((dependency) => resolve(dependency));
	const paths = contractPaths(options.file);
	if (options.check) return {
		written: contract !== text,
		blocked: [],
		accepted: [],
		dependencies: watched
	};
	if (contract === text) {
		clearDecision(paths);
		return {
			written: false,
			blocked: [],
			accepted: [],
			dependencies: watched
		};
	}
	const reconciliation = await hasInspector() ? await reconcile(options.file, {
		contractSdl: contract,
		nextSdl: text,
		exceptions: readExceptions(paths.exceptions)
	}) : void 0;
	if (reconciliation?.action === "blocked") {
		writeFileIfChanged(paths.draft, text);
		writeExceptions(paths.exceptions, reconciliation.exceptions);
		return {
			written: false,
			blocked: reconciliation.blocking,
			accepted: [],
			dependencies: watched
		};
	}
	writeFileIfChanged(options.file, text);
	clearDecision(paths);
	return {
		written: true,
		blocked: [],
		accepted: reconciliation?.changes.filter((change) => change.level === "BREAKING") ?? [],
		dependencies: watched
	};
}

//#endregion
//#region src/graphql/generate.ts
const DEFAULT_SOURCE_DIRECTORY = "src";
function resolveInside(root, path$1, label) {
	const absolute = resolve(root, path$1);
	if (!isInside(root, absolute) || absolute === root) throw new Error(`${label} must be inside the project: ${path$1}`);
	return absolute;
}
/** Header years and line endings (a Windows checkout may convert them) must not make an otherwise identical file count as changed. */
const withoutYear = (text) => text.replace(/\r\n/g, "\n").replace(/^( \* Copyright )\d{4}/m, "$1");
const writeIfChanged = (file, text) => writeFileIfChanged(file, text, withoutYear);
const wouldChange = (file, text) => fileWouldChange(file, text, withoutYear);
function declaredModules(block, declared) {
	const modules = moduleAddresses(declared);
	if (modules.includes("")) throw new Error(`${block}.graphqlModule must not contain an empty address`);
	return modules;
}
/**
* Resolves the absolute paths of the sources and of the output trees, which the generating and the transform-only
* plugin both need, validating that all lie inside the project.
* @throws {Error} When neither `inProcess` nor `http` is configured, when a path leaves the project, when the two
* output directories are the same or contain each other, or when both trees list the same `graphqlModule`, or when a `graphqlModule` address is empty.
*/
function resolveSourcePaths(projectDirectory, options) {
	const root = resolve(projectDirectory);
	const trees = [];
	if (options.inProcess) trees.push({
		kind: "in-process",
		directory: resolveInside(root, options.inProcess.outputDirectory, "inProcess.outputDirectory"),
		graphqlModules: declaredModules("inProcess", options.inProcess.graphqlModule)
	});
	if (options.http) trees.push({
		kind: "http",
		directory: resolveInside(root, options.http.outputDirectory, "http.outputDirectory"),
		graphqlModules: declaredModules("http", options.http.graphqlModule)
	});
	if (!trees.length) throw new Error("Configure at least one output: inProcess, http or both");
	const [first, second] = trees;
	if (second && (isInside(first.directory, second.directory) || isInside(second.directory, first.directory))) throw new Error("inProcess.outputDirectory and http.outputDirectory must not be the same or contain each other");
	const shared = second?.graphqlModules.map((module) => [first.graphqlModules.find((other) => addressKey(other) === addressKey(module)), module]).find(([other]) => other !== void 0);
	if (shared) throw new Error(`inProcess.graphqlModule and http.graphqlModule must differ: each selects its own tree, but both list ${shared[0] === shared[1] ? `"${shared[0]}"` : `"${shared[0]}" and "${shared[1]}", which match the same imports`}`);
	return {
		root,
		sourceDirectory: resolveInside(root, options.sourceDirectory ?? DEFAULT_SOURCE_DIRECTORY, "sourceDirectory"),
		trees,
		isExcluded: createExcludeMatcher(root, options.exclude)
	};
}
/**
* Resolves the absolute paths the generator reads and writes, validating that all lie inside the project and that no
* output directory contains or equals the schema, the manifest or the source directory.
*/
function resolveOperationPaths(projectDirectory, options) {
	const { root, sourceDirectory, trees, isExcluded } = resolveSourcePaths(projectDirectory, options);
	const source = typeof options.schema === "string" ? {
		file: options.schema,
		module: void 0
	} : options.schema;
	const schema = resolveInside(root, source.file, "schema");
	const schemaModule = source.module ? resolveInside(root, source.module, "schema module") : void 0;
	const manifest = options.http?.manifest ? resolveInside(root, options.http.manifest, "manifest") : void 0;
	const resolverTypes = options.resolverTypes ? resolveInside(root, options.resolverTypes.file, "resolverTypes.file") : void 0;
	const effectTypes = options.effectTypes ? resolveInside(root, options.effectTypes.file, "effectTypes.file") : void 0;
	const effectHandlers = options.effectTypes ? resolveInside(root, options.effectTypes.handlers.module, "effectTypes.handlers.module") : void 0;
	if (options.effectTypes?.tsconfig) resolveInside(root, options.effectTypes.tsconfig, "effectTypes.tsconfig");
	for (const { directory } of trees) if (isInside(directory, schema) || manifest && isInside(directory, manifest) || directory === sourceDirectory) throw new Error("An output directory must not contain the schema, the manifest or the whole source directory");
	if (resolverTypes && (resolverTypes === schema || resolverTypes === schemaModule || resolverTypes === manifest || trees.some(({ directory }) => isInside(directory, resolverTypes)))) throw new Error("resolverTypes.file must not be the schema, the schema module or the manifest, nor inside an output directory");
	if (effectTypes && (effectTypes === schema || effectTypes === schemaModule || effectTypes === manifest || effectTypes === resolverTypes || effectTypes === effectHandlers || trees.some(({ directory }) => isInside(directory, effectTypes)))) throw new Error("effectTypes.file must not be the schema, the schema module, the manifest, the resolver types file or the handlers module, nor inside an output directory");
	return {
		root,
		schema,
		schemaModule,
		sourceDirectory,
		trees,
		manifest,
		resolverTypes,
		effectTypes,
		effectHandlers,
		isExcluded
	};
}
const posixRelative = (root, file) => relative(root, file).split(sep).join("/");
/**
* Generates the configured trees (each with its `gql` module) and the manifest. Files are rewritten only when their
* content changes (the header year does not count). Generated modules without a producing operation are deleted.
* @param projectDirectory - Project root.
* @param options - Schema, sources and output locations.
* @param index - Optional cache for one project and fixed generator options. Start with `{ dirty: new Set<string>() }`.
* Before each run add absolute paths for all added, changed and deleted operation sources to `dirty`. Discard the
* cache if events were missed or the project or options change. Schema content is read on every run.
* @returns The operation names, the operations the in-process tree skips, the files that hold inline operations, and
* the files written and removed.
* @throws {Error} When the schema cannot be read or built, an operation is invalid, a path leaves the project, no
* output is configured, or the HTTP tree is requested without the Codegen packages.
*/
async function generateGraphqlOperations(projectDirectory, options, index) {
	const paths = resolveOperationPaths(projectDirectory, options);
	const sources = discoverSources(paths.root, {
		index,
		sourceDirectory: options.sourceDirectory ?? DEFAULT_SOURCE_DIRECTORY,
		excluded: [
			paths.schema,
			contractPaths(paths.schema).draft,
			...paths.resolverTypes ? [paths.resolverTypes] : [],
			...paths.effectTypes ? [paths.effectTypes] : [],
			...paths.trees.map((tree) => tree.directory)
		],
		isExcluded: paths.isExcluded,
		graphqlModule: paths.trees.flatMap((tree) => tree.graphqlModules)
	});
	const sdl = readFileSync(paths.schema, "utf8");
	const schema = buildSchema(sdl);
	const generated = await generateOperations({
		schema,
		sources,
		scalars: options.scalars,
		copyrightYear: options.copyrightYear,
		inProcess: options.inProcess && {
			typesModule: options.inProcess.typesModule,
			graphqlModule: options.inProcess.graphqlModule
		},
		http: options.http && { graphqlModule: options.http.graphqlModule }
	});
	const written = [];
	const removed = [];
	const write = options.check ? wouldChange : writeIfChanged;
	for (const tree of paths.trees) {
		const files = (tree.kind === "http" ? generated.http : generated.inProcess)?.files;
		for (const [name, text] of Object.entries(files)) if (write(join(tree.directory, name), text)) written.push(posixRelative(paths.root, join(tree.directory, name)));
		removed.push(...pruneGeneratedModules(tree.directory, new Set(Object.keys(files)), { dryRun: options.check }).map((file) => posixRelative(paths.root, file)));
	}
	if (paths.manifest && generated.http && write(paths.manifest, generated.http.manifest)) written.push(posixRelative(paths.root, paths.manifest));
	if (paths.resolverTypes && options.resolverTypes) {
		const { contextType, mappers, enumValues } = options.resolverTypes;
		const text = index?.resolver?.sdl === sdl ? index.resolver.text : await renderResolverTypes({
			schema,
			scalars: {
				...DEFAULT_SCALAR_TYPES,
				...options.scalars
			},
			header: generatedHeader(options.copyrightYear ?? (/* @__PURE__ */ new Date()).getFullYear()),
			contextType,
			mappers,
			enumValues
		});
		if (index) index.resolver = {
			sdl,
			text
		};
		if (write(paths.resolverTypes, text)) written.push(posixRelative(paths.root, paths.resolverTypes));
	}
	let effectSources = [];
	if (paths.effectTypes && options.effectTypes) {
		const { readEffectTypes } = await import("./chunks/generate-effect-types.js");
		const { text, files } = await readEffectTypes({
			...options.effectTypes,
			root: paths.root,
			header: generatedHeader(options.copyrightYear ?? (/* @__PURE__ */ new Date()).getFullYear())
		});
		effectSources = files;
		if (write(paths.effectTypes, text)) written.push(posixRelative(paths.root, paths.effectTypes));
	}
	const inlineFiles = [...new Set(sources.filter((source) => source.inline).map((source) => resolve(paths.root, source.file)))];
	return {
		operations: generated.operations,
		skipped: generated.inProcess?.skipped ?? [],
		inlineFiles,
		effectSources,
		written,
		removed
	};
}

//#endregion
//#region src/plugins/graphqlOperations.ts
/** Name of the plugin; `sfnext graphql generate` finds it in the resolved Vite config by it. */
const GRAPHQL_OPERATIONS_PLUGIN_NAME = "storefront-next:graphql-operations";
/** Milliseconds without a further change before the dev server reloads for regenerated output. */
const OUTPUT_RELOAD_DELAY = 50;
const message = (error) => error instanceof Error ? error.message : String(error);
/**
* Reads the name of the one operation in an inline text; fragment definitions may accompany it.
* @param text - Literal GraphQL source of a `gql('…')` call; schema validity is checked during generation.
* @returns The operation name, which selects the generated module.
* @throws {Error} For text that is empty, anonymous, holds more than one operation, or does not parse.
*/
function inlineOperationName(text) {
	const operations = parse(text).definitions.filter((definition) => definition.kind === Kind.OPERATION_DEFINITION);
	if (operations.length !== 1) throw new Error(`the text must hold exactly one operation, found ${operations.length}`);
	const { name } = operations[0];
	if (!name) throw new Error("the operation is anonymous; give it a name");
	return name.value;
}
/**
* Replaces the placeholder calls of one module with imports of the generated operation documents, each call resolving to
* the tree whose `gql` module it was imported from. The module is parsed once, so diagnostics point into the source as
* written. Inserted imports use importer-relative paths and a `__sfnext_` prefixed local name when the plain name is
* already used in the module, including by an import inserted for another tree. A placeholder import is removed once
* nothing else references it. Files are not generated or checked here.
* @param code - Untransformed TypeScript/TSX source.
* @param id - Absolute path of the module (without query), used for relative imports and in diagnostics.
* @param options.root - Project root; diagnostics show paths relative to it.
* @param options.targets - The `gql` modules to look for, each with the tree its operations live in.
* @param options.requireGenerated - Whether each operation's generated module must already exist; set when something
* other than this plugin generates it.
* @returns The rewritten source with a null source map, or null when the module has no placeholder call.
* @throws {Error} Prefixed with `file:line:col` for an invalid call, an inline text without exactly one named
* operation, or, with `requireGenerated`, an operation whose generated module is missing.
*/
function transformInlineTargets(code, id, options) {
	const file = relative(options.root, id).split(sep).join("/");
	const found = /* @__PURE__ */ new Map();
	options.targets.forEach((target, index) => {
		if (!mayUsePlaceholders(code, file, target.graphqlModule)) return;
		for (const call of analyzeCalls(code, file, target.graphqlModule)) if (!found.has(call.node.start)) found.set(call.node.start, {
			call,
			target,
			index
		});
	});
	const calls = [...found.values()].map((entry) => entry.call);
	if (!calls.length) return null;
	const used = new Set(code.match(/[A-Za-z_$][\w$]*/g));
	const locals = /* @__PURE__ */ new Map();
	const imports = /* @__PURE__ */ new Set();
	const edits = [];
	for (const { call, target, index } of found.values()) {
		const start = call.node.start;
		const end = call.node.end;
		let name;
		try {
			name = inlineOperationName(call.text);
		} catch (error) {
			const { line, column } = call.node.loc.start;
			throw new Error(`${file}:${line}:${column + 1}: ${call.name}(): ${message(error)}`);
		}
		if (options.requireGenerated && !existsSync(join(target.outputDirectory, `${name}.ts`))) {
			const { line, column } = call.node.loc.start;
			const directory = relative(options.root, target.outputDirectory).split(sep).join("/");
			throw new Error(`${file}:${line}:${column + 1}: ${call.name}(): no generated module for the operation "${name}" in ${directory}; run graphql-codegen`);
		}
		const exported = documentExportName(name);
		let local = locals.get(`${index}:${exported}`);
		if (!local) {
			local = used.has(exported) ? `__sfnext_${exported}` : exported;
			while (local !== exported && used.has(local)) local = `_${local}`;
			used.add(local);
			locals.set(`${index}:${exported}`, local);
			const path$1 = relative(dirname(id), join(target.outputDirectory, name)).split(sep).join("/");
			imports.add(`import { ${exported}${local === exported ? "" : ` as ${local}`} } from ${JSON.stringify(path$1.startsWith("./") || path$1.startsWith("../") ? path$1 : `./${path$1}`)};`);
		}
		edits.push({
			start,
			end,
			text: local
		});
	}
	const replaced = calls.map((call) => [call.node.start, call.node.end]);
	const bindings = new Set(calls.map((call) => call.binding));
	const declarations = new Set(calls.map((call) => call.binding.path.parent));
	for (const declaration of declarations) {
		const kept = declaration.specifiers.filter((specifier) => {
			const binding = [...bindings].find((candidate) => candidate.path.node === specifier);
			return !binding || binding.referencePaths.some((reference) => !replaced.some(([start, end$1]) => reference.node.start >= start && reference.node.end <= end$1));
		});
		const named = kept.filter((specifier) => specifier.type === "ImportSpecifier");
		const clause = [...kept.filter((specifier) => specifier.type !== "ImportSpecifier").map((specifier) => code.slice(specifier.start, specifier.end)), ...named.length ? [`{ ${named.map((specifier) => code.slice(specifier.start, specifier.end)).join(", ")} }`] : []].join(", ");
		let text = kept.length ? `import ${clause} from ${code.slice(declaration.source.start, declaration.source.end)};` : "";
		if (imports.size) {
			text = `${[...imports].sort().join("\n")}${text ? `\n${text}` : ""}`;
			imports.clear();
		}
		let end = declaration.end;
		if (!kept.length && code[end] === "\n") {
			end++;
			if (text) text += "\n";
		}
		edits.push({
			start: declaration.start,
			end,
			text
		});
	}
	let output = code;
	for (const edit of edits.sort((a, b) => b.start - a.start)) output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
	return {
		code: output,
		map: null
	};
}
/**
* The absolute path with symlinks in its directory resolved. Vite hands out real paths for modules, while the
* configured root, and the paths of watcher events, may be reached through a symlink. The file itself may be gone, then its directory is resolved.
*/
function canonical(file) {
	const absolute = resolve(file);
	try {
		return realpathSync.native(absolute);
	} catch {
		try {
			return join(realpathSync.native(dirname(absolute)), basename(absolute));
		} catch {
			return absolute;
		}
	}
}
/** The text of the file, or `undefined` when it does not exist or cannot be read. */
function readText(file) {
	try {
		return readFileSync(file, "utf8");
	} catch {
		return;
	}
}
function graphqlOperationsPlugin(pluginOptions) {
	/** The options of the generating plugin; undefined in transform-only mode, which has nothing to generate. */
	const generated = pluginOptions.generate === false ? void 0 : pluginOptions;
	let root = process.cwd();
	const index = { dirty: /* @__PURE__ */ new Set() };
	let schemaReady = false;
	const appBuild = new AsyncLocalStorage();
	let alias;
	let schemaDependencies = /* @__PURE__ */ new Set();
	/** The modules the effect types were read from at the last generation, handlers module included. */
	let effectDependencies = /* @__PURE__ */ new Set();
	/** Adds files to the dev server's watcher; set once the server is configured. */
	let watchFiles;
	/** What the schema sync left in the contract and the exceptions file; a watcher event for that content is the sync's own echo. */
	const syncedContent = /* @__PURE__ */ new Map();
	/** The resolved paths; generating mode validates all of them, transform-only mode has no schema or manifest to validate. */
	const resolvePaths = () => generated ? resolveOperationPaths(root, generated) : resolveSourcePaths(root, pluginOptions);
	/** The `gql` modules of the configured trees. */
	const graphqlModules = () => resolvePaths().trees.flatMap((tree) => tree.graphqlModules);
	/**
	* Prints the schema module to the SDL file; does nothing without a schema module.
	* @returns Why the schema module's schema was not accepted (breaking changes nobody approved), if so.
	*/
	async function syncSchema(options) {
		const paths = resolveOperationPaths(root, options);
		if (!paths.schemaModule) return void 0;
		schemaDependencies.add(canonical(paths.schemaModule));
		const synced = await syncSchemaFile({
			root,
			module: paths.schemaModule,
			file: paths.schema,
			alias
		});
		schemaDependencies = new Set([canonical(paths.schemaModule), ...synced.dependencies.map(canonical)]);
		const { draft, exceptions } = contractPaths(paths.schema);
		for (const file of [paths.schema, exceptions]) syncedContent.set(canonical(file), readText(file));
		if (synced.blocked.length) return `The schema module has breaking changes that are not approved:\n${synced.blocked.map((change) => `  - ${change.message}`).join("\n")}\nApprove them with "sfnext graphql schema-approve --all" (or set "approved": true on the entries you accept in ${relative(root, exceptions)}) and build again, or revert the changes in the schema module. The new schema is in ${relative(root, draft)}.`;
		if (synced.accepted.length) logger.info(`GraphQL schema: accepted ${synced.accepted.length} breaking change(s):\n${synced.accepted.map((change) => `  - ${change.message}`).join("\n")}`);
	}
	/**
	* Syncs the schema file, then generates against the accepted schema, which stays the contract while a breaking change is blocked.
	* `blocked` says why the schema module's schema is not the one generated against.
	*/
	async function run(options, operationsOnly = false) {
		let blocked;
		if (!operationsOnly || !schemaReady) {
			schemaReady = false;
			blocked = await syncSchema(options);
			schemaReady = !blocked;
		}
		const result = await generateGraphqlOperations(root, options, index);
		effectDependencies = new Set(result.effectSources.map(canonical));
		watchFiles?.(result.effectSources);
		for (const skipped of result.skipped) logger.warn(skippedOperationWarning(skipped));
		if (result.written.length || result.removed.length) logger.info(`GraphQL operations: ${result.operations.length} found, ${result.written.length} written, ${result.removed.length} removed`);
		return {
			result,
			blocked
		};
	}
	/**
	* The files a run would write or delete. When the schema module's schema differs from the schema file or the file is
	* missing, only the schema file is listed: the operations are validated against the file, which a run would replace
	* first, so comparing them with the outdated file would fail on fields the new schema has. Writes nothing.
	*/
	async function checkGenerated(options) {
		const paths = resolveOperationPaths(root, options);
		if (paths.schemaModule) {
			if ((await syncSchemaFile({
				root,
				module: paths.schemaModule,
				file: paths.schema,
				alias,
				check: true
			})).written || !existsSync(paths.schema)) return {
				written: [relative(root, paths.schema).split(sep).join("/")],
				removed: []
			};
		}
		const { written, removed } = await generateGraphqlOperations(root, {
			...options,
			check: true
		});
		return {
			written,
			removed
		};
	}
	function configureWatching(server, options) {
		const paths = resolveOperationPaths(root, options);
		const exceptions = contractPaths(paths.schema).exceptions;
		const exceptionsFile = canonical(exceptions);
		server.watcher.add([paths.schema, paths.sourceDirectory]);
		if (paths.schemaModule) {
			server.watcher.add(paths.schemaModule);
			server.watcher.add(exceptions);
		}
		const handlersModule = paths.effectHandlers && canonical(paths.effectHandlers);
		if (paths.effectHandlers) server.watcher.add(paths.effectHandlers);
		watchFiles = (files) => {
			for (const file of files) server.watcher.add(file);
		};
		watchFiles([...effectDependencies]);
		const modules = graphqlModules();
		/** Whether the file is a TypeScript file that has placeholders now or had them at the last generation. */
		const holdsInlineOperations = (absolute) => {
			if (!modules.length || !isInlineCandidate(absolute)) return false;
			if (index.files?.has(absolute) || index.dirty.has(absolute)) return true;
			try {
				const project = relative(root, absolute).split(sep).join("/");
				const code = readFileSync(absolute, "utf8");
				return modules.some((module) => mayUsePlaceholders(code, project, module));
			} catch {
				return false;
			}
		};
		const draft = canonical(contractPaths(paths.schema).draft);
		const isRelevant = (file) => {
			const absolute = canonical(file);
			if (absolute === draft) return false;
			return absolute === paths.schema || absolute === handlersModule || effectDependencies.has(absolute) || paths.schemaModule !== void 0 && absolute === exceptionsFile || schemaDependencies.has(absolute) || isInside(paths.sourceDirectory, absolute) && !paths.trees.some((tree) => isInside(tree.directory, absolute)) && !paths.isExcluded(absolute) && (isOperationDocument(absolute) || holdsInlineOperations(absolute));
		};
		/** @returns Whether the page was told to reload. */
		const finish = (result) => {
			const changed = [...result.written, ...result.removed].map((path$1) => resolve(root, path$1).split(sep).join("/"));
			if (!changed.length) return false;
			for (const environment of Object.values(server.environments)) for (const path$1 of changed) for (const module of environment.moduleGraph.getModulesByFile(path$1) ?? []) environment.moduleGraph.invalidateModule(module);
			server.ws.send({ type: "full-reload" });
			return true;
		};
		let overlayShown = false;
		const fail = (error) => {
			logger.error(`GraphQL operations: ${message(error)}`);
			server.ws.send({
				type: "error",
				err: {
					message: message(error),
					stack: ""
				}
			});
			overlayShown = true;
		};
		const regenerate = (operationsOnly) => run(options, operationsOnly).then(({ result, blocked }) => {
			const reloaded = finish(result);
			if (blocked) return fail(new Error(blocked));
			if (overlayShown && !reloaded) server.ws.send({ type: "full-reload" });
			overlayShown = false;
		}, fail);
		/** The sync wrote this file itself and nobody changed it since, so the event carries no news. */
		const isSyncEcho = (absolute) => syncedContent.has(absolute) && syncedContent.get(absolute) === readText(absolute);
		const pending = /* @__PURE__ */ new Set();
		let running = false;
		const drain = async () => {
			running = true;
			try {
				while (pending.size) {
					const changes = [...pending].filter((file) => !isSyncEcho(file));
					pending.clear();
					if (!changes.length) continue;
					const schemaChanged = changes.some((file) => file === paths.schema || file === exceptionsFile || schemaDependencies.has(file));
					if (schemaChanged) delete index.files;
					for (const file of changes) index.dirty.add(file);
					await regenerate(!schemaChanged);
				}
			} finally {
				running = false;
			}
		};
		const onChange = (file) => {
			if (!isRelevant(file)) return;
			pending.add(canonical(file));
			if (!running) drain();
		};
		for (const event of [
			"add",
			"change",
			"unlink"
		]) server.watcher.on(event, onChange);
	}
	/** Transform-only mode: reloads once, after a burst of output changes, so new and removed documents resolve. */
	function configureOutputWatching(server) {
		const { trees } = resolveSourcePaths(root, pluginOptions);
		server.watcher.add(trees.map((tree) => tree.directory));
		let timer;
		const onChange = (file) => {
			const absolute = canonical(file);
			if (!trees.some((tree) => isInside(tree.directory, absolute))) return;
			clearTimeout(timer);
			timer = setTimeout(() => server.ws.send({ type: "full-reload" }), OUTPUT_RELOAD_DELAY);
		};
		for (const event of [
			"add",
			"change",
			"unlink"
		]) server.watcher.on(event, onChange);
	}
	const plugin = {
		name: GRAPHQL_OPERATIONS_PLUGIN_NAME,
		enforce: "pre",
		sharedDuringBuild: true,
		api: generated && {
			generate: () => {
				delete index.files;
				return run(generated);
			},
			check: () => checkGenerated(generated)
		},
		configResolved(config) {
			root = canonical(config.root);
			alias = config.resolve.alias;
			if (generated && config.builder) {
				const receiver = config.builder;
				const { buildApp } = receiver;
				receiver.buildApp = async (builder) => {
					const scope = {};
					try {
						await appBuild.run(scope, () => buildApp.call(receiver, builder));
					} finally {
						delete scope.generation;
						scope.remaining = [];
					}
				};
			}
		},
		buildApp: {
			order: "post",
			handler(builder) {
				const last = builder.config.getSortedPlugins("buildApp").at(-1);
				const environments = Object.values(builder.environments);
				if (last === plugin && environments.length > 1 && environments.every((env) => !env.isBuilt)) appBuild.enterWith({ remaining: environments });
				return Promise.resolve();
			}
		},
		async buildStart() {
			if (!generated || process.env[GRAPHQL_RESOLVE_ONLY_ENV]) return;
			try {
				const env = this.environment;
				const active = appBuild.getStore();
				let build = {};
				if (active && env.mode === "build" && !env.config.build.watch) if (active.remaining && (active.remaining.shift() !== env || active.previous?.isBuilt === false)) {
					active.remaining = [];
					delete active.generation;
				} else {
					active.previous = env;
					build = active;
				}
				if (!build.generation) {
					delete index.files;
					build.generation = run(generated).then(({ blocked }) => {
						if (blocked) throw new Error(blocked);
					}).catch((error) => {
						delete build.generation;
						throw error;
					});
				}
				await build.generation;
			} catch (error) {
				if (this.environment?.mode === "dev") logger.error(`GraphQL operations: ${message(error)}`);
				else this.error(`GraphQL operations: ${message(error)}`);
			}
		},
		configureServer: generated ? (server) => configureWatching(server, generated) : configureOutputWatching,
		transform(code, id) {
			const file = canonical(id.split("?")[0]);
			if (!isInlineCandidate(file)) return null;
			const paths = resolvePaths();
			const inlineTrees = paths.trees.filter((tree) => tree.graphqlModules.length > 0);
			if (!inlineTrees.length || !isInside(paths.sourceDirectory, file) || paths.trees.some((tree) => isInside(tree.directory, file)) || paths.isExcluded(file)) return null;
			let output;
			try {
				output = transformInlineTargets(code, file, {
					root,
					targets: inlineTrees.flatMap((tree) => tree.graphqlModules.map((graphqlModule) => ({
						outputDirectory: tree.directory,
						graphqlModule
					}))),
					requireGenerated: !generated
				});
			} catch (error) {
				return this.error(message(error));
			}
			return output;
		}
	};
	return plugin;
}

//#endregion
export { generateGraphqlOperations, graphqlOperationsPlugin, syncSchemaFile };
//# sourceMappingURL=index.js.map