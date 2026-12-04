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
 * GraphQL Code Generator preset that writes one typed operation tree (`<Name>.ts`, `index.ts`, `gql.ts`) and,
 * for the HTTP tree, optionally the persisted-operations manifest. It runs the same generator as the Vite plugin and
 * `generateGraphqlOperations`, so the output is identical for the same documents; Codegen supplies the schema and the
 * documents, and runs the output's `documentTransforms` on them, which the plugin does not. Use one `generates` entry
 * per tree.
 *
 * Preset config:
 * - `transport` (required): `'in-process'` for the documents `createInProcessExecutor` runs, `'http'` for regular
 *   GraphQL clients. The operations the in-process tree cannot hold are logged as warnings with the reason.
 * - `manifest` (optional, `'http'` only): project-relative path of `persisted-operations.json`; not written when omitted.
 * - `scalars` (optional): scalar-to-TypeScript map added to the defaults; an entry replaces the default of the same name.
 * - `typesModule` (optional, `'in-process'` only): module the generated type imports read `InProcessDocument`, `Deferred` and `Streamed` from.
 * - `copyrightYear` (optional): header year of the generated files; defaults to the current year. Codegen compares
 *   with the file on disk exactly, so a new year rewrites every file; pin the year to avoid that.
 *
 * The output's `documentTransforms` run on the documents before anything is generated. Each gets the output's config
 * merged with its own, and a failure names the transform. An inline operation keeps its literal as the `gql.ts`
 * overload, whatever the transforms made of it; the operation's module holds the transformed document. A transform
 * must return a new document for a change to take effect: a document returned as it came in is read from its text.
 * A document a transform adds needs no source text.
 *
 * Inline `gql('…')` operations need {@link loadInlineOperations} in the `documents` option; Codegen skips them
 * otherwise. The `.graphql` globs in `documents` must not match the generated files.
 *
 * Codegen deletes the modules of removed operations only in watch mode. Setting {@link removeStaleModules} as the
 * output's `hooks.afterOneFileWrite` deletes them after every run that writes, which `--check` and dry runs never do.
 * Codegen's `cwd` option must be the process working directory, which is its default: toSources and the hook resolve
 * paths against it. With another `cwd` the hook looks in the same-named directory below the process working
 * directory: it does nothing when there is none, and prunes generated modules there when there is one.
 */
import type { Types } from '@graphql-codegen/plugin-helpers';
import { buildASTSchema, type DocumentNode, print } from 'graphql';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { logger } from '../logger';
import { skippedOperationWarning } from './generate-in-process';
import { generateOperations, type OperationSource } from './generate-operations';
import type { ScalarTypes } from './operation-shape';
import { pruneGeneratedModules } from './prune-modules';

/** Options of the preset; see the module description. */
export interface GraphqlOperationsPresetConfig {
    transport: 'http' | 'in-process';
    manifest?: string;
    scalars?: ScalarTypes;
    typesModule?: string;
    copyrightYear?: number;
}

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
export function toSources(
    documents: ReadonlyArray<Pick<Types.DocumentFile, 'location' | 'rawSDL' | 'document'>>,
    cwd = process.cwd()
): OperationSource[] {
    return documents.flatMap(({ location, rawSDL, document }): OperationSource[] => {
        if (!location || rawSDL === undefined) return [];
        const inline = INLINE_LOCATION.exec(location);
        const path = inline ? (inline[1] as string) : location;
        const file = (isAbsolute(path) ? relative(cwd, path) : path).split(sep).join('/');
        const source: OperationSource = inline
            ? { file, text: rawSDL, line: Number(inline[2]), inline: true }
            : { file, text: rawSDL };
        return [document ? { ...source, document } : source];
    });
}

/**
 * Runs the configured document transforms in order, each on the result of the one before: a transform gets the output's
 * plugin config merged with its own (an empty config when it has none), and a failure names the transform. Without
 * documents nothing runs. This is the logic of Codegen's core, which does not export it.
 */
async function transformDocuments({
    documents,
    documentTransforms = [],
    schema,
    config,
    pluginContext,
}: Pick<
    Types.PresetFnArgs<unknown>,
    'documents' | 'documentTransforms' | 'schema' | 'config' | 'pluginContext'
>): Promise<Types.DocumentFile[]> {
    let transformed = documents;
    if (documents.length === 0) return transformed;
    for (const { name, transformObject, config: own } of documentTransforms) {
        try {
            transformed = await transformObject.transform({
                documents: transformed,
                schema,
                config: typeof own === 'object' ? { ...config, ...own } : {},
                pluginContext,
            });
        } catch (error) {
            throw new Error(
                `DocumentTransform "${name}" failed: \n\n  ${String(error instanceof Error ? error.message : error)}`
            );
        }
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
async function transformedDocuments(args: Parameters<typeof transformDocuments>[0]) {
    const originals = new Map<string | undefined, Array<Pick<Types.DocumentFile, 'rawSDL' | 'document'>>>();
    for (const { location, rawSDL, document } of args.documents) {
        const queue = originals.get(location) ?? [];
        queue.push({ rawSDL, document });
        originals.set(location, queue);
    }
    return (await transformDocuments(args)).map(({ location, rawSDL, document }) => {
        const original = originals.get(location)?.shift();
        return {
            location,
            rawSDL: original?.rawSDL ?? rawSDL ?? (document && print(document)),
            document: document === original?.document ? undefined : document,
        };
    });
}

/**
 * Codegen output that carries ready-made text, so no plugin runs. `contentComparison: 'disk'` makes Codegen compare the
 * text with the file on disk instead of with its record of the last write: in watch mode it removes the module of a
 * deleted operation, and without the disk comparison it would not write that module again when the operation returns.
 */
const emit = (filename: string, text: string, schema: DocumentNode): Types.GenerateOptions => ({
    filename,
    contentComparison: 'disk',
    plugins: [{ emit: {} }],
    schema,
    documents: [],
    config: {},
    pluginMap: { emit: { plugin: () => text } },
    skipDocumentsValidation: true,
});

/** The file names of the last run, per absolute output directory; what {@link removeStaleModules} keeps. */
const currentModules = new Map<string, ReadonlySet<string>>();

/**
 * Lifecycle hook for the output entry (`hooks: { afterOneFileWrite: removeStaleModules }`): deletes the generated
 * modules in the output directory of the written file that the last run no longer produces. Codegen calls
 * `afterOneFileWrite` only for files it writes, so `--check` and dry runs delete nothing; a removed or renamed
 * operation changes `index.ts`, which triggers the hook. Files that do not start with the generated-file header stay.
 * @param filename - The written file, as Codegen reports it; resolved against the process working directory. When
 *   Codegen runs with another `cwd`, that is the same-named directory below the process working directory: nothing
 *   is deleted when it does not exist.
 */
export function removeStaleModules(filename: string): void {
    const directory = dirname(resolve(filename));
    const current = currentModules.get(directory);
    if (current && existsSync(directory)) pruneGeneratedModules(directory, current);
}

export const preset: Types.OutputPreset<GraphqlOperationsPresetConfig> = {
    async buildGeneratesSection({
        baseOutputDir,
        presetConfig,
        schema,
        documents,
        documentTransforms,
        config,
        pluginContext,
    }) {
        const { transport, manifest, scalars, typesModule, copyrightYear } = presetConfig;
        if (transport !== 'http' && transport !== 'in-process')
            throw new Error(
                `presetConfig.transport must be "http" or "in-process", received ${JSON.stringify(transport)}`
            );
        if (transport === 'in-process' && manifest !== undefined)
            throw new Error('presetConfig.manifest belongs to the "http" transport');
        if (transport === 'http' && typesModule !== undefined)
            throw new Error('presetConfig.typesModule belongs to the "in-process" transport');
        const generated = await generateOperations({
            schema: buildASTSchema(schema),
            sources: toSources(
                await transformedDocuments({ documents, documentTransforms, schema, config, pluginContext })
            ),
            scalars,
            copyrightYear,
            ...(transport === 'http' ? { http: {} } : { inProcess: { typesModule } }),
        });
        const tree = (generated.http ?? generated.inProcess) as NonNullable<
            typeof generated.http | typeof generated.inProcess
        >;
        for (const skipped of generated.inProcess?.skipped ?? []) logger.warn(skippedOperationWarning(skipped));
        currentModules.set(resolve(baseOutputDir), new Set(Object.keys(tree.files)));
        const outputs = Object.entries(tree.files).map(([name, text]) => emit(join(baseOutputDir, name), text, schema));
        if (manifest && generated.http) outputs.push(emit(manifest, generated.http.manifest, schema));
        return outputs;
    },
};

export default preset;
