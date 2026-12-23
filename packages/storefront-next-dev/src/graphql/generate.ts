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
 * Generates the typed operation trees and the persisted-operations manifest for a project from its GraphQL schema file
 * and operation documents (`.graphql` / `.gql` files and inline `gql('…')` calls). Used by the `graphqlOperations` Vite plugin at build start and on every relevant change.
 */
import { readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { buildSchema } from 'graphql';
import { addressKey, moduleAddresses, type ModuleAddresses } from './analyze-calls';
import { DEFAULT_SCALAR_TYPES, type ScalarTypes } from './operation-shape';
import { createExcludeMatcher, discoverSources, isInside, type SourceIndex } from './discover-sources';
import type { GraphqlEffectTypesOptions } from './generate-effect-types';
import { generateOperations } from './generate-operations';
import { renderResolverTypes, type GraphqlResolverTypesOptions } from './generate-resolver-types';
import { generatedHeader } from './generated-header';
import type { GraphqlSkippedOperation } from './generate-in-process';
import { pruneGeneratedModules } from './prune-modules';
import { contractPaths } from './sync-schema';
import { fileWouldChange, writeFileIfChanged } from './write-if-changed';

/** The in-process output tree: the typed documents `createInProcessExecutor` runs. */
export interface GraphqlInProcessOutputOptions {
    /** Directory the tree is written to, relative to the project root. Owned by the generator. */
    outputDirectory: string;
    /**
     * Import specifier of the tree's `gql` module (`<outputDirectory>/gql.ts`) as written in source, for example
     * `@/graphql/generated/in-process/gql`, or a `./`-prefixed project-relative address that matches relative imports.
     * Several spellings of the module (an alias and a relative path, say) go in an array. Only `gql` / `graphql` calls
     * imported from it become inline operations of this tree. Omitted, there are none.
     */
    graphqlModule?: ModuleAddresses;
    /** Module the generated type imports read `InProcessDocument`, `Deferred` and `Streamed` from. Default: the runtime GraphQL entry. */
    typesModule?: string;
}

/** The HTTP output tree: typed documents and request values for regular GraphQL clients. Needs the GraphQL Code Generator plugins. */
export interface GraphqlHttpOutputOptions {
    /** Directory the tree is written to, relative to the project root. Owned by the generator. */
    outputDirectory: string;
    /** Import specifier(s) of the tree's `gql` module; see `GraphqlInProcessOutputOptions.graphqlModule`. None may also be listed for the in-process tree. */
    graphqlModule?: ModuleAddresses;
    /** `persisted-operations.json`: JSON manifest of every operation (ID, name, document), relative to the project root. Not written when omitted. */
    manifest?: string;
}

export interface GraphqlOperationsOptions {
    /**
     * The schema operations are validated against, relative to the project root. Either the path of an SDL file you
     * maintain, or `{ module, file }`: a module whose default export is the executable `GraphQLSchema` (or a function
     * that returns one) and the SDL file the plugin prints it to before each generation. In `sfnext dev` the plugin
     * regenerates when the module or anything it imports changes.
     */
    schema: string | { module: string; file: string };
    /** Directory scanned for `.graphql` / `.gql` operation documents and inline calls, relative to the project root. Default `src`. */
    sourceDirectory?: string;
    /** Globs, relative to the project root (`*`, double star, `?`, `{a,b}`), of files and directories that are not scanned for operations, for example `src/graphql/__fixtures__`. A plain path matches itself and everything inside it. Excluded files are neither watched nor transformed. */
    exclude?: string[];
    /** Scalar-to-TypeScript map added to the defaults (`String`, `ID`, `Int`, `Float`, `Boolean`, `JSON`); an entry replaces the default of the same name. */
    scalars?: ScalarTypes;
    /** Header year of generated files; defaults to the current year. */
    copyrightYear?: number;
    /** Generates the in-process tree. At least one of `inProcess` and `http` is required. */
    inProcess?: GraphqlInProcessOutputOptions;
    /** Generates the HTTP tree. At least one of `inProcess` and `http` is required. */
    http?: GraphqlHttpOutputOptions;
    /**
     * Writes `Resolvers<ContextType>` and the argument types of every field of the schema, for typing the resolvers
     * of the schema module. Needs the GraphQL Code Generator plugins `typescript` and `typescript-resolvers`.
     */
    resolverTypes?: GraphqlResolverTypesOptions;
    /**
     * Writes `GraphqlEffects`, the interface of effect names and payloads, generated from the object of effect
     * handlers. Not written, and not checked, when omitted.
     */
    effectTypes?: GraphqlEffectTypesOptions;
    /**
     * Writes and deletes nothing; `written` and `removed` of the result list the files a normal run would write
     * (created or changed) and delete. Empty lists mean the generated files are up to date.
     */
    check?: boolean;
}

export type { GraphqlResolverTypesOptions } from './generate-resolver-types';
export type { GraphqlEffectTypesOptions } from './generate-effect-types';

export interface GraphqlOperationsResult {
    /** Names of the operations found. */
    operations: string[];
    /** Operations the in-process tree has no module for, with the reason. */
    skipped: GraphqlSkippedOperation[];
    /** Absolute paths of the TypeScript files that hold inline operations. */
    inlineFiles: string[];
    /** Absolute paths of the modules the effect types were read from; empty without `effectTypes`. */
    effectSources: string[];
    /** Project-relative POSIX paths of files created or changed. */
    written: string[];
    /** Project-relative POSIX paths of stale generated files deleted. */
    removed: string[];
}

/** An output tree with its resolved directory. */
export interface OutputTree {
    kind: 'in-process' | 'http';
    /** Absolute directory. */
    directory: string;
    /** Import specifiers of the tree's `gql` module, as configured; empty when it has none. */
    graphqlModules: string[];
}

const DEFAULT_SOURCE_DIRECTORY = 'src';

type SourcePathOptions = Pick<GraphqlOperationsOptions, 'sourceDirectory' | 'exclude' | 'inProcess' | 'http'>;

function resolveInside(root: string, path: string, label: string): string {
    const absolute = resolve(root, path);
    if (!isInside(root, absolute) || absolute === root) throw new Error(`${label} must be inside the project: ${path}`);
    return absolute;
}

/** Header years and line endings (a Windows checkout may convert them) must not make an otherwise identical file count as changed. */
const withoutYear = (text: string) => text.replace(/\r\n/g, '\n').replace(/^( \* Copyright )\d{4}/m, '$1');

const writeIfChanged = (file: string, text: string): boolean => writeFileIfChanged(file, text, withoutYear);

const wouldChange = (file: string, text: string): boolean => fileWouldChange(file, text, withoutYear);

function declaredModules(block: string, declared: ModuleAddresses | undefined): string[] {
    const modules = moduleAddresses(declared);
    if (modules.includes('')) throw new Error(`${block}.graphqlModule must not contain an empty address`);
    return modules;
}

/**
 * Resolves the absolute paths of the sources and of the output trees, which the generating and the transform-only
 * plugin both need, validating that all lie inside the project.
 * @throws {Error} When neither `inProcess` nor `http` is configured, when a path leaves the project, when the two
 * output directories are the same or contain each other, or when both trees list the same `graphqlModule`, or when a `graphqlModule` address is empty.
 */
export function resolveSourcePaths(projectDirectory: string, options: SourcePathOptions) {
    const root = resolve(projectDirectory);
    const trees: OutputTree[] = [];
    if (options.inProcess)
        trees.push({
            kind: 'in-process',
            directory: resolveInside(root, options.inProcess.outputDirectory, 'inProcess.outputDirectory'),
            graphqlModules: declaredModules('inProcess', options.inProcess.graphqlModule),
        });
    if (options.http)
        trees.push({
            kind: 'http',
            directory: resolveInside(root, options.http.outputDirectory, 'http.outputDirectory'),
            graphqlModules: declaredModules('http', options.http.graphqlModule),
        });
    if (!trees.length) throw new Error('Configure at least one output: inProcess, http or both');
    const [first, second] = trees;
    if (second && (isInside(first.directory, second.directory) || isInside(second.directory, first.directory)))
        throw new Error(
            'inProcess.outputDirectory and http.outputDirectory must not be the same or contain each other'
        );
    const shared = second?.graphqlModules
        .map((module) => [first.graphqlModules.find((other) => addressKey(other) === addressKey(module)), module])
        .find(([other]) => other !== undefined) as [string, string] | undefined;
    if (shared)
        throw new Error(
            `inProcess.graphqlModule and http.graphqlModule must differ: each selects its own tree, but both list ${
                shared[0] === shared[1]
                    ? `"${shared[0]}"`
                    : `"${shared[0]}" and "${shared[1]}", which match the same imports`
            }`
        );
    return {
        root,
        sourceDirectory: resolveInside(root, options.sourceDirectory ?? DEFAULT_SOURCE_DIRECTORY, 'sourceDirectory'),
        trees,
        isExcluded: createExcludeMatcher(root, options.exclude),
    };
}

/**
 * Resolves the absolute paths the generator reads and writes, validating that all lie inside the project and that no
 * output directory contains or equals the schema, the manifest or the source directory.
 */
export function resolveOperationPaths(projectDirectory: string, options: GraphqlOperationsOptions) {
    const { root, sourceDirectory, trees, isExcluded } = resolveSourcePaths(projectDirectory, options);
    const source = typeof options.schema === 'string' ? { file: options.schema, module: undefined } : options.schema;
    const schema = resolveInside(root, source.file, 'schema');
    const schemaModule = source.module ? resolveInside(root, source.module, 'schema module') : undefined;
    const manifest = options.http?.manifest ? resolveInside(root, options.http.manifest, 'manifest') : undefined;
    const resolverTypes = options.resolverTypes
        ? resolveInside(root, options.resolverTypes.file, 'resolverTypes.file')
        : undefined;
    const effectTypes = options.effectTypes
        ? resolveInside(root, options.effectTypes.file, 'effectTypes.file')
        : undefined;
    const effectHandlers = options.effectTypes
        ? resolveInside(root, options.effectTypes.handlers.module, 'effectTypes.handlers.module')
        : undefined;
    if (options.effectTypes?.tsconfig) resolveInside(root, options.effectTypes.tsconfig, 'effectTypes.tsconfig');
    for (const { directory } of trees)
        if (isInside(directory, schema) || (manifest && isInside(directory, manifest)) || directory === sourceDirectory)
            throw new Error(
                'An output directory must not contain the schema, the manifest or the whole source directory'
            );
    if (
        resolverTypes &&
        (resolverTypes === schema ||
            resolverTypes === schemaModule ||
            resolverTypes === manifest ||
            trees.some(({ directory }) => isInside(directory, resolverTypes)))
    )
        throw new Error(
            'resolverTypes.file must not be the schema, the schema module or the manifest, nor inside an output directory'
        );
    if (
        effectTypes &&
        (effectTypes === schema ||
            effectTypes === schemaModule ||
            effectTypes === manifest ||
            effectTypes === resolverTypes ||
            effectTypes === effectHandlers ||
            trees.some(({ directory }) => isInside(directory, effectTypes)))
    )
        throw new Error(
            'effectTypes.file must not be the schema, the schema module, the manifest, the resolver types file or the handlers module, nor inside an output directory'
        );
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
        isExcluded,
    };
}

const posixRelative = (root: string, file: string) => relative(root, file).split(sep).join('/');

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
export async function generateGraphqlOperations(
    projectDirectory: string,
    options: GraphqlOperationsOptions,
    index?: SourceIndex & { resolver?: { sdl: string; text: string } }
): Promise<GraphqlOperationsResult> {
    const paths = resolveOperationPaths(projectDirectory, options);
    const sources = discoverSources(paths.root, {
        index,
        sourceDirectory: options.sourceDirectory ?? DEFAULT_SOURCE_DIRECTORY,
        excluded: [
            paths.schema,
            // While a breaking change is blocked, the sync keeps the schema it would accept beside the contract.
            contractPaths(paths.schema).draft,
            ...(paths.resolverTypes ? [paths.resolverTypes] : []),
            ...(paths.effectTypes ? [paths.effectTypes] : []),
            ...paths.trees.map((tree) => tree.directory),
        ],
        isExcluded: paths.isExcluded,
        graphqlModule: paths.trees.flatMap((tree) => tree.graphqlModules),
    });
    const sdl = readFileSync(paths.schema, 'utf8');
    const schema = buildSchema(sdl);
    const generated = await generateOperations({
        schema,
        sources,
        scalars: options.scalars,
        copyrightYear: options.copyrightYear,
        inProcess: options.inProcess && {
            typesModule: options.inProcess.typesModule,
            graphqlModule: options.inProcess.graphqlModule,
        },
        http: options.http && { graphqlModule: options.http.graphqlModule },
    });
    const written: string[] = [];
    const removed: string[] = [];
    const write = options.check ? wouldChange : writeIfChanged;
    for (const tree of paths.trees) {
        // Exactly the configured trees were generated.
        const files = (tree.kind === 'http' ? generated.http : generated.inProcess)?.files as Record<string, string>;
        for (const [name, text] of Object.entries(files))
            if (write(join(tree.directory, name), text))
                written.push(posixRelative(paths.root, join(tree.directory, name)));
        removed.push(
            ...pruneGeneratedModules(tree.directory, new Set(Object.keys(files)), { dryRun: options.check }).map(
                (file) => posixRelative(paths.root, file)
            )
        );
    }
    if (paths.manifest && generated.http && write(paths.manifest, generated.http.manifest))
        written.push(posixRelative(paths.root, paths.manifest));
    if (paths.resolverTypes && options.resolverTypes) {
        const { contextType, mappers, enumValues } = options.resolverTypes;
        // The watcher fixes generator options for its lifetime. Keep checking the output for edits or deletion.
        const text =
            index?.resolver?.sdl === sdl
                ? index.resolver.text
                : await renderResolverTypes({
                      schema,
                      scalars: { ...DEFAULT_SCALAR_TYPES, ...options.scalars },
                      header: generatedHeader(options.copyrightYear ?? new Date().getFullYear()),
                      contextType,
                      mappers,
                      enumValues,
                  });
        if (index) index.resolver = { sdl, text };
        if (write(paths.resolverTypes, text)) written.push(posixRelative(paths.root, paths.resolverTypes));
    }
    let effectSources: string[] = [];
    if (paths.effectTypes && options.effectTypes) {
        // The module loads TypeScript, which only projects that generate effect types need.
        const { readEffectTypes } = await import('./generate-effect-types');
        const { text, files } = await readEffectTypes({
            ...options.effectTypes,
            root: paths.root,
            header: generatedHeader(options.copyrightYear ?? new Date().getFullYear()),
        });
        effectSources = files;
        if (write(paths.effectTypes, text)) written.push(posixRelative(paths.root, paths.effectTypes));
    }
    const inlineFiles = [
        ...new Set(sources.filter((source) => source.inline).map((source) => resolve(paths.root, source.file))),
    ];
    return {
        operations: generated.operations,
        skipped: generated.inProcess?.skipped ?? [],
        inlineFiles,
        effectSources,
        written,
        removed,
    };
}
