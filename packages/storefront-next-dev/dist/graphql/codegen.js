import { t as logger } from "../chunks/logger.js";
import "./chunks/discover-sources.js";
import { n as generateOperations, r as skippedOperationWarning, t as pruneGeneratedModules } from "./chunks/prune-modules.js";
import { n as inlineOperations, r as loadInlineOperations } from "./chunks/codegen-loader.js";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { existsSync } from "node:fs";
import { buildASTSchema, print } from "graphql";

//#region src/graphql/codegen-preset.ts
/** `file:line` locations come from {@link loadInlineOperations}; any other location is a document file. */
const INLINE_LOCATION = /^(.*?):(\d+)$/;
/**
* Converts Codegen documents to generator sources. A location with a trailing `:line` is an inline operation; a plain
* path is an operation document. Documents without a location or text are skipped. A `document` is passed on to
* the source, which then analyzes it in place of the text; give it only for a document a transform replaced, because
* the sources of the documents Codegen loads all carry one, and a source analyzed from its document has no positions
* in its diagnostics unless the document's nodes kept theirs.
* @param documents - Documents with the text from which the sources are made.
* @param cwd - Project root that file paths are made relative to; defaults to the process working directory.
* @returns Sources with project-relative POSIX paths.
*/
function toSources(documents, cwd = process.cwd()) {
	return documents.flatMap(({ location, rawSDL, document }) => {
		if (!location || rawSDL === void 0) return [];
		const inline = INLINE_LOCATION.exec(location);
		const path$1 = inline ? inline[1] : location;
		const file = (isAbsolute(path$1) ? relative(cwd, path$1) : path$1).split(sep).join("/");
		const source = inline ? {
			file,
			text: rawSDL,
			line: Number(inline[2]),
			inline: true
		} : {
			file,
			text: rawSDL
		};
		return [document ? {
			...source,
			document
		} : source];
	});
}
/**
* Runs the configured document transforms in order, each on the result of the one before: a transform gets the output's
* plugin config merged with its own (an empty config when it has none), and a failure names the transform. Without
* documents nothing runs. This is the logic of Codegen's core, which does not export it.
*/
async function transformDocuments({ documents, documentTransforms = [], schema, config, pluginContext }) {
	let transformed = documents;
	if (documents.length === 0) return transformed;
	for (const { name, transformObject, config: own } of documentTransforms) try {
		transformed = await transformObject.transform({
			documents: transformed,
			schema,
			config: typeof own === "object" ? {
				...config,
				...own
			} : {},
			pluginContext
		});
	} catch (error) {
		throw new Error(`DocumentTransform "${name}" failed: \n\n  ${String(error instanceof Error ? error.message : error)}`);
	}
	return transformed;
}
/**
* The documents the generator takes, after the transforms. The source text stays that of the document at the same
* location before the transforms, which for an inline call is its literal. A document is passed on only when a
* transform replaced it: an untouched one is analyzed from its text, which keeps the positions of its diagnostics.
* The text and document of each input are recorded before the transforms run, so a transform that edits a document in
* place counts as replacing it. Several documents can share a location (two inline calls on one line): each output is
* paired with the next input of its location, which holds for transforms that keep the order of their documents.
*/
async function transformedDocuments(args) {
	const originals = /* @__PURE__ */ new Map();
	for (const { location, rawSDL, document } of args.documents) {
		const queue = originals.get(location) ?? [];
		queue.push({
			rawSDL,
			document
		});
		originals.set(location, queue);
	}
	return (await transformDocuments(args)).map(({ location, rawSDL, document }) => {
		const original = originals.get(location)?.shift();
		return {
			location,
			rawSDL: original?.rawSDL ?? rawSDL ?? (document && print(document)),
			document: document === original?.document ? void 0 : document
		};
	});
}
/**
* Codegen output that carries ready-made text, so no plugin runs. `contentComparison: 'disk'` makes Codegen compare the
* text with the file on disk instead of with its record of the last write: in watch mode it removes the module of a
* deleted operation, and without the disk comparison it would not write that module again when the operation returns.
*/
const emit = (filename, text, schema) => ({
	filename,
	contentComparison: "disk",
	plugins: [{ emit: {} }],
	schema,
	documents: [],
	config: {},
	pluginMap: { emit: { plugin: () => text } },
	skipDocumentsValidation: true
});
/** The file names of the last run, per absolute output directory; what {@link removeStaleModules} keeps. */
const currentModules = /* @__PURE__ */ new Map();
/**
* Lifecycle hook for the output entry (`hooks: { afterOneFileWrite: removeStaleModules }`): deletes the generated
* modules in the output directory of the written file that the last run no longer produces. Codegen calls
* `afterOneFileWrite` only for files it writes, so `--check` and dry runs delete nothing; a removed or renamed
* operation changes `index.ts`, which triggers the hook. Files that do not start with the generated-file header stay.
* @param filename - The written file, as Codegen reports it; resolved against the process working directory. When
*   Codegen runs with another `cwd`, that is the same-named directory below the process working directory: nothing
*   is deleted when it does not exist.
*/
function removeStaleModules(filename) {
	const directory = dirname(resolve(filename));
	const current = currentModules.get(directory);
	if (current && existsSync(directory)) pruneGeneratedModules(directory, current);
}
const preset = { async buildGeneratesSection({ baseOutputDir, presetConfig, schema, documents, documentTransforms, config, pluginContext }) {
	const { transport, manifest, scalars, typesModule, copyrightYear } = presetConfig;
	if (transport !== "http" && transport !== "in-process") throw new Error(`presetConfig.transport must be "http" or "in-process", received ${JSON.stringify(transport)}`);
	if (transport === "in-process" && manifest !== void 0) throw new Error("presetConfig.manifest belongs to the \"http\" transport");
	if (transport === "http" && typesModule !== void 0) throw new Error("presetConfig.typesModule belongs to the \"in-process\" transport");
	const generated = await generateOperations({
		schema: buildASTSchema(schema),
		sources: toSources(await transformedDocuments({
			documents,
			documentTransforms,
			schema,
			config,
			pluginContext
		})),
		scalars,
		copyrightYear,
		...transport === "http" ? { http: {} } : { inProcess: { typesModule } }
	});
	const tree = generated.http ?? generated.inProcess;
	for (const skipped of generated.inProcess?.skipped ?? []) logger.warn(skippedOperationWarning(skipped));
	currentModules.set(resolve(baseOutputDir), new Set(Object.keys(tree.files)));
	const outputs = Object.entries(tree.files).map(([name, text]) => emit(join(baseOutputDir, name), text, schema));
	if (manifest && generated.http) outputs.push(emit(manifest, generated.http.manifest, schema));
	return outputs;
} };
var codegen_preset_default = preset;

//#endregion
export { codegen_preset_default as default, inlineOperations, loadInlineOperations, preset, removeStaleModules };
//# sourceMappingURL=codegen.js.map