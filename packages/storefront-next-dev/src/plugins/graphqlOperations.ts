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
 * Vite plugin that generates typed GraphQL operations and the persisted-operations manifest from a schema file,
 * `.graphql` / `.gql` operation documents and inline `gql('…')` calls (see `graphql/generate.ts`).
 *
 * - Build and dev server start: generates once in `buildStart`. A build fails on an invalid operation; the dev server
 *   logs the error and keeps running.
 * - Transform: with a `graphqlModule` (one specifier or a list of spellings) on an output block (`inProcess`, `http`), replaces each `gql('…')` /
 *   `graphql('…')` call imported from that module in `.ts` / `.tsx` files with the `<Name>Document` import of the
 *   operation module in that block's output tree. Without a `graphqlModule` the transform is off.
 * - Schema module: builds and schema edits sync the schema contract. Operation-only edits reuse a successful sync. A
 *   breaking change that nobody approved keeps the contract as it is, generation continues against it and the build
 *   fails (the dev server reports it instead); see `graphql/sync-schema.ts`.
 * - Dev server: watches the schema file, the schema module and what it imports, the exceptions file, the operation
 *   documents and the TypeScript files that hold (or held) inline operations. After a change it regenerates,
 *   invalidates the modules of the files that changed in every environment and sends a full reload. Nothing is
 *   invalidated or reloaded when the regenerated output is identical. A failure or a blocked schema change is shown in
 *   the error overlay, and the next successful run reloads the page to clear it. Files the schema sync wrote itself do
 *   not start another run.
 *
 * With `generate: false` another tool (GraphQL Code Generator with the SDK preset) owns the generated files: the plugin
 * then only transforms, needs neither the schema nor the manifest, and the dev server reloads when the generated
 * output changes.
 *
 * The plugin assumes no project layout: the schema, source directory and output trees are plugin options.
 */
import type { AliasOptions, BuildEnvironment, Plugin, ResolvedConfig, ViteDevServer } from 'vite';
import type { ImportDeclaration } from '@babel/types';
import { Kind, parse, type OperationDefinitionNode } from 'graphql';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { analyzeCalls, mayUsePlaceholders, type PlaceholderCall } from '../graphql/analyze-calls';
import { isInlineCandidate, isOperationDocument, isInside, type SourceIndex } from '../graphql/discover-sources';
import { documentExportName } from '../graphql/operation-names';
import {
    generateGraphqlOperations,
    resolveOperationPaths,
    resolveSourcePaths,
    type GraphqlOperationsResult,
    type GraphqlOperationsOptions,
    type GraphqlHttpOutputOptions,
    type GraphqlInProcessOutputOptions,
} from '../graphql/generate';
import { skippedOperationWarning } from '../graphql/generate-in-process';
import { contractPaths, syncSchemaFile } from '../graphql/sync-schema';
import { logger } from '../logger';
import { GRAPHQL_RESOLVE_ONLY_ENV } from './graphqlOperationsLoader';

export type { GraphqlOperationsOptions } from '../graphql/generate';

/** Options of the transform-only plugin, which leaves generation to another tool; see the module description. */
export type GraphqlTransformOptions = Pick<GraphqlOperationsOptions, 'sourceDirectory' | 'exclude'> & {
    /** The in-process tree to transform for and watch. At least one of `inProcess` and `http` is required. */
    inProcess?: Pick<GraphqlInProcessOutputOptions, 'outputDirectory' | 'graphqlModule'>;
    /** The HTTP tree to transform for and watch. At least one of `inProcess` and `http` is required. */
    http?: Pick<GraphqlHttpOutputOptions, 'outputDirectory' | 'graphqlModule'>;
    /** The plugin neither generates nor reads the schema or the manifest; it transforms and reloads on output changes. */
    generate: false;
};

export type GraphqlOperationsPluginOptions = (GraphqlOperationsOptions & { generate?: true }) | GraphqlTransformOptions;

/** Name of the plugin; `sfnext graphql generate` finds it in the resolved Vite config by it. */
export const GRAPHQL_OPERATIONS_PLUGIN_NAME = 'storefront-next:graphql-operations';

export { GRAPHQL_RESOLVE_ONLY_ENV };

/** What `check()` found out of date: project-relative POSIX paths. */
export interface GraphqlPendingChanges {
    /** Files a generation would create or change (the schema file included). */
    written: string[];
    /** Generated files a generation would delete because no operation produces them anymore. */
    removed: string[];
}

/**
 * What the generating plugin offers to tools outside Vite (`plugin.api`), for `sfnext graphql generate`. Available once
 * Vite resolved the config; absent on the transform-only plugin.
 */
export interface GraphqlOperationsApi {
    /** Runs the same sync and generation as the build start, including the breaking-change gate (`blocked`). */
    generate(): Promise<{ result: GraphqlOperationsResult; blocked?: string }>;
    /** Lists what `generate()` would write or delete, without touching a file. */
    check(): Promise<GraphqlPendingChanges>;
}

/** Milliseconds without a further change before the dev server reloads for regenerated output. */
const OUTPUT_RELOAD_DELAY = 50;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Reads the name of the one operation in an inline text; fragment definitions may accompany it.
 * @param text - Literal GraphQL source of a `gql('…')` call; schema validity is checked during generation.
 * @returns The operation name, which selects the generated module.
 * @throws {Error} For text that is empty, anonymous, holds more than one operation, or does not parse.
 */
export function inlineOperationName(text: string): string {
    const operations = parse(text).definitions.filter((definition) => definition.kind === Kind.OPERATION_DEFINITION);
    if (operations.length !== 1)
        throw new Error(`the text must hold exactly one operation, found ${operations.length}`);
    const { name } = operations[0] as OperationDefinitionNode;
    if (!name) throw new Error('the operation is anonymous; give it a name');
    return name.value;
}

/** One output tree a module's placeholder calls can resolve to. */
export interface InlineTarget {
    /** Absolute directory of the generated operation modules of the tree. */
    outputDirectory: string;
    /** Import specifier of the tree's `gql` module; see `GraphqlInProcessOutputOptions`. Calls of other modules are left alone. */
    graphqlModule: string;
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
export function transformInlineTargets(
    code: string,
    id: string,
    options: { root: string; targets: readonly InlineTarget[]; requireGenerated?: boolean }
): { code: string; map: null } | null {
    const file = relative(options.root, id).split(sep).join('/');
    const found = new Map<number, { call: PlaceholderCall; target: InlineTarget; index: number }>();
    options.targets.forEach((target, index) => {
        if (!mayUsePlaceholders(code, file, target.graphqlModule)) return;
        for (const call of analyzeCalls(code, file, target.graphqlModule))
            if (!found.has(call.node.start as number)) found.set(call.node.start as number, { call, target, index });
    });
    const calls = [...found.values()].map((entry) => entry.call);
    if (!calls.length) return null;
    const used = new Set(code.match(/[A-Za-z_$][\w$]*/g));
    const locals = new Map<string, string>();
    const imports = new Set<string>();
    const edits: Array<{ start: number; end: number; text: string }> = [];
    for (const { call, target, index } of found.values()) {
        const start = call.node.start as number;
        const end = call.node.end as number;
        let name: string;
        try {
            name = inlineOperationName(call.text);
        } catch (error) {
            const { line, column } = (call.node.loc as NonNullable<typeof call.node.loc>).start;
            throw new Error(`${file}:${line}:${column + 1}: ${call.name}(): ${message(error)}`);
        }
        if (options.requireGenerated && !existsSync(join(target.outputDirectory, `${name}.ts`))) {
            const { line, column } = (call.node.loc as NonNullable<typeof call.node.loc>).start;
            const directory = relative(options.root, target.outputDirectory).split(sep).join('/');
            throw new Error(
                `${file}:${line}:${column + 1}: ${call.name}(): no generated module for the operation "${name}" in ${directory}; run graphql-codegen`
            );
        }
        const exported = documentExportName(name);
        let local = locals.get(`${index}:${exported}`);
        if (!local) {
            local = used.has(exported) ? `__sfnext_${exported}` : exported;
            while (local !== exported && used.has(local)) local = `_${local}`;
            used.add(local);
            locals.set(`${index}:${exported}`, local);
            const path = relative(dirname(id), join(target.outputDirectory, name)).split(sep).join('/');
            imports.add(
                `import { ${exported}${local === exported ? '' : ` as ${local}`} } from ${JSON.stringify(path.startsWith('./') || path.startsWith('../') ? path : `./${path}`)};`
            );
        }
        edits.push({ start, end, text: local });
    }
    const replaced = calls.map((call) => [call.node.start as number, call.node.end as number] as const);
    const bindings = new Set(calls.map((call) => call.binding));
    const declarations = new Set(calls.map((call) => call.binding.path.parent as ImportDeclaration));
    for (const declaration of declarations) {
        const kept = declaration.specifiers.filter((specifier) => {
            const binding = [...bindings].find((candidate) => candidate.path.node === specifier);
            return (
                !binding ||
                binding.referencePaths.some(
                    (reference) =>
                        !replaced.some(
                            ([start, end]) =>
                                (reference.node.start as number) >= start && (reference.node.end as number) <= end
                        )
                )
            );
        });
        const named = kept.filter((specifier) => specifier.type === 'ImportSpecifier');
        const other = kept.filter((specifier) => specifier.type !== 'ImportSpecifier');
        const clause = [
            ...other.map((specifier) => code.slice(specifier.start as number, specifier.end as number)),
            ...(named.length
                ? [
                      `{ ${named.map((specifier) => code.slice(specifier.start as number, specifier.end as number)).join(', ')} }`,
                  ]
                : []),
        ].join(', ');
        let text = kept.length
            ? `import ${clause} from ${code.slice(declaration.source.start as number, declaration.source.end as number)};`
            : '';
        if (imports.size) {
            text = `${[...imports].sort().join('\n')}${text ? `\n${text}` : ''}`;
            imports.clear();
        }
        let end = declaration.end as number;
        if (!kept.length && code[end] === '\n') {
            end++;
            if (text) text += '\n';
        }
        edits.push({ start: declaration.start as number, end, text });
    }
    let output = code;
    for (const edit of edits.sort((a, b) => b.start - a.start))
        output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
    return { code: output, map: null };
}

/** {@link transformInlineTargets} for the one `gql` module of one tree. */
export function transformInlineOperations(
    code: string,
    id: string,
    options: { root: string; outputDirectory: string; graphqlModule: string; requireGenerated?: boolean }
): { code: string; map: null } | null {
    const { outputDirectory, graphqlModule, ...rest } = options;
    return transformInlineTargets(code, id, { ...rest, targets: [{ outputDirectory, graphqlModule }] });
}

/**
 * The absolute path with symlinks in its directory resolved. Vite hands out real paths for modules, while the
 * configured root, and the paths of watcher events, may be reached through a symlink. The file itself may be gone, then its directory is resolved.
 */
function canonical(file: string): string {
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
function readText(file: string): string | undefined {
    try {
        return readFileSync(file, 'utf8');
    } catch {
        return undefined;
    }
}

export function graphqlOperationsPlugin(pluginOptions: GraphqlOperationsPluginOptions): Plugin {
    /** The options of the generating plugin; undefined in transform-only mode, which has nothing to generate. */
    const generated = pluginOptions.generate === false ? undefined : pluginOptions;
    let root = process.cwd();
    const index: SourceIndex = { dirty: new Set() };
    let schemaReady = false;
    type AppBuild = {
        generation?: Promise<void>;
        remaining?: BuildEnvironment[];
        previous?: BuildEnvironment;
    };
    const appBuild = new AsyncLocalStorage<AppBuild>();
    let alias: AliasOptions | undefined;
    let schemaDependencies = new Set<string>();
    /** The modules the effect types were read from at the last generation, handlers module included. */
    let effectDependencies = new Set<string>();
    /** Adds files to the dev server's watcher; set once the server is configured. */
    let watchFiles: ((files: string[]) => void) | undefined;
    /** What the schema sync left in the contract and the exceptions file; a watcher event for that content is the sync's own echo. */
    const syncedContent = new Map<string, string | undefined>();

    /** The resolved paths; generating mode validates all of them, transform-only mode has no schema or manifest to validate. */
    const resolvePaths = () =>
        generated ? resolveOperationPaths(root, generated) : resolveSourcePaths(root, pluginOptions);

    /** The `gql` modules of the configured trees. */
    const graphqlModules = (): string[] => resolvePaths().trees.flatMap((tree) => tree.graphqlModules);

    /**
     * Prints the schema module to the SDL file; does nothing without a schema module.
     * @returns Why the schema module's schema was not accepted (breaking changes nobody approved), if so.
     */
    async function syncSchema(options: GraphqlOperationsOptions): Promise<string | undefined> {
        const paths = resolveOperationPaths(root, options);
        if (!paths.schemaModule) return undefined;
        // The module is watched from the start, so that fixing a module that failed to load triggers the next sync.
        schemaDependencies.add(canonical(paths.schemaModule));
        const synced = await syncSchemaFile({ root, module: paths.schemaModule, file: paths.schema, alias });
        schemaDependencies = new Set([canonical(paths.schemaModule), ...synced.dependencies.map(canonical)]);
        const { draft, exceptions } = contractPaths(paths.schema);
        for (const file of [paths.schema, exceptions]) syncedContent.set(canonical(file), readText(file));
        if (synced.blocked.length)
            return (
                `The schema module has breaking changes that are not approved:\n` +
                `${synced.blocked.map((change) => `  - ${change.message}`).join('\n')}\n` +
                `Approve them with "sfnext graphql schema-approve --all" (or set "approved": true on the entries you accept in ${relative(root, exceptions)}) and build again, ` +
                `or revert the changes in the schema module. The new schema is in ${relative(root, draft)}.`
            );
        if (synced.accepted.length)
            logger.info(
                `GraphQL schema: accepted ${synced.accepted.length} breaking change(s):\n${synced.accepted
                    .map((change) => `  - ${change.message}`)
                    .join('\n')}`
            );
        return undefined;
    }

    /**
     * Syncs the schema file, then generates against the accepted schema, which stays the contract while a breaking change is blocked.
     * `blocked` says why the schema module's schema is not the one generated against.
     */
    async function run(
        options: GraphqlOperationsOptions,
        operationsOnly = false
    ): Promise<{ result: GraphqlOperationsResult; blocked?: string }> {
        let blocked: string | undefined;
        if (!operationsOnly || !schemaReady) {
            // Retry failed or blocked syncs on the next edit, including operation edits.
            schemaReady = false;
            blocked = await syncSchema(options);
            schemaReady = !blocked;
        }
        const result = await generateGraphqlOperations(root, options, index);
        effectDependencies = new Set(result.effectSources.map(canonical));
        watchFiles?.(result.effectSources);
        for (const skipped of result.skipped) logger.warn(skippedOperationWarning(skipped));
        if (result.written.length || result.removed.length)
            logger.info(
                `GraphQL operations: ${result.operations.length} found, ${result.written.length} written, ${result.removed.length} removed`
            );
        return { result, blocked };
    }

    /**
     * The files a run would write or delete. When the schema module's schema differs from the schema file or the file is
     * missing, only the schema file is listed: the operations are validated against the file, which a run would replace
     * first, so comparing them with the outdated file would fail on fields the new schema has. Writes nothing.
     */
    async function checkGenerated(options: GraphqlOperationsOptions): Promise<GraphqlPendingChanges> {
        const paths = resolveOperationPaths(root, options);
        if (paths.schemaModule) {
            const synced = await syncSchemaFile({
                root,
                module: paths.schemaModule,
                file: paths.schema,
                alias,
                check: true,
            });
            if (synced.written || !existsSync(paths.schema))
                return { written: [relative(root, paths.schema).split(sep).join('/')], removed: [] };
        }
        const { written, removed } = await generateGraphqlOperations(root, { ...options, check: true });
        return { written, removed };
    }

    function configureWatching(server: ViteDevServer, options: GraphqlOperationsOptions) {
        const paths = resolveOperationPaths(root, options);
        const exceptions = contractPaths(paths.schema).exceptions;
        const exceptionsFile = canonical(exceptions);
        server.watcher.add([paths.schema, paths.sourceDirectory]);
        if (paths.schemaModule) {
            server.watcher.add(paths.schemaModule);
            server.watcher.add(exceptions);
        }
        // The effect types are read from the handlers module and the modules its handlers come from, so a change in any of them regenerates them.
        const handlersModule = paths.effectHandlers && canonical(paths.effectHandlers);
        if (paths.effectHandlers) server.watcher.add(paths.effectHandlers);
        watchFiles = (files) => {
            for (const file of files) server.watcher.add(file);
        };
        watchFiles([...effectDependencies]);
        const modules = graphqlModules();

        /** Whether the file is a TypeScript file that has placeholders now or had them at the last generation. */
        const holdsInlineOperations = (absolute: string) => {
            if (!modules.length || !isInlineCandidate(absolute)) return false;
            if (index.files?.has(absolute) || index.dirty.has(absolute)) return true;
            try {
                const project = relative(root, absolute).split(sep).join('/');
                const code = readFileSync(absolute, 'utf8');
                return modules.some((module) => mayUsePlaceholders(code, project, module));
            } catch {
                return false;
            }
        };

        const draft = canonical(contractPaths(paths.schema).draft);
        const isRelevant = (file: string) => {
            const absolute = canonical(file);
            // The draft is what the sync itself writes while a change is blocked; it never decides anything.
            if (absolute === draft) return false;
            return (
                absolute === paths.schema ||
                absolute === handlersModule ||
                effectDependencies.has(absolute) ||
                // Approving a breaking change in the exceptions file is what unblocks the schema sync.
                (paths.schemaModule !== undefined && absolute === exceptionsFile) ||
                schemaDependencies.has(absolute) ||
                (isInside(paths.sourceDirectory, absolute) &&
                    !paths.trees.some((tree) => isInside(tree.directory, absolute)) &&
                    !paths.isExcluded(absolute) &&
                    (isOperationDocument(absolute) || holdsInlineOperations(absolute)))
            );
        };

        /** @returns Whether the page was told to reload. */
        const finish = (result: GraphqlOperationsResult): boolean => {
            // Vite keys its module graph by forward-slash paths, also on Windows.
            const changed = [...result.written, ...result.removed].map((path) =>
                resolve(root, path).split(sep).join('/')
            );
            if (!changed.length) return false;
            for (const environment of Object.values(server.environments))
                for (const path of changed)
                    for (const module of environment.moduleGraph.getModulesByFile(path) ?? [])
                        environment.moduleGraph.invalidateModule(module);
            server.ws.send({ type: 'full-reload' });
            return true;
        };

        let overlayShown = false;
        const fail = (error: unknown) => {
            logger.error(`GraphQL operations: ${message(error)}`);
            server.ws.send({ type: 'error', err: { message: message(error), stack: '' } });
            overlayShown = true;
        };

        const regenerate = (operationsOnly: boolean) =>
            run(options, operationsOnly).then(({ result, blocked }) => {
                const reloaded = finish(result);
                if (blocked) return fail(new Error(blocked));
                // The error overlay stays until the page reloads, so a run that fixes the problem has to reload it.
                if (overlayShown && !reloaded) server.ws.send({ type: 'full-reload' });
                overlayShown = false;
            }, fail);

        /** The sync wrote this file itself and nobody changed it since, so the event carries no news. */
        const isSyncEcho = (absolute: string) =>
            syncedContent.has(absolute) && syncedContent.get(absolute) === readText(absolute);

        // One run at a time: overlapping schema syncs could finish out of order and leave an older schema behind.
        // The echo check runs when the run's turn comes, by which time the run that wrote the file has recorded its content.
        const pending = new Set<string>();
        let running = false;
        const drain = async () => {
            running = true;
            try {
                while (pending.size) {
                    const changes = [...pending].filter((file) => !isSyncEcho(file));
                    pending.clear();
                    if (!changes.length) continue;
                    // A schema edit can arrive before related operation events. Read the whole snapshot together.
                    const schemaChanged = changes.some(
                        (file) => file === paths.schema || file === exceptionsFile || schemaDependencies.has(file)
                    );
                    if (schemaChanged) delete index.files;
                    for (const file of changes) index.dirty.add(file);
                    await regenerate(!schemaChanged);
                }
            } finally {
                running = false;
            }
        };
        const onChange = (file: string) => {
            if (!isRelevant(file)) return;
            pending.add(canonical(file));
            if (!running) void drain();
        };
        for (const event of ['add', 'change', 'unlink'] as const) server.watcher.on(event, onChange);
    }

    /** Transform-only mode: reloads once, after a burst of output changes, so new and removed documents resolve. */
    function configureOutputWatching(server: ViteDevServer) {
        const { trees } = resolveSourcePaths(root, pluginOptions);
        server.watcher.add(trees.map((tree) => tree.directory));
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onChange = (file: string) => {
            const absolute = canonical(file);
            if (!trees.some((tree) => isInside(tree.directory, absolute))) return;
            clearTimeout(timer);
            timer = setTimeout(() => server.ws.send({ type: 'full-reload' }), OUTPUT_RELOAD_DELAY);
        };
        for (const event of ['add', 'change', 'unlink'] as const) server.watcher.on(event, onChange);
    }

    const plugin: Plugin = {
        name: GRAPHQL_OPERATIONS_PLUGIN_NAME,
        enforce: 'pre',
        sharedDuringBuild: true,
        api:
            generated &&
            ({
                generate: () => {
                    delete index.files;
                    return run(generated);
                },
                check: () => checkGenerated(generated),
            } satisfies GraphqlOperationsApi),
        configResolved(config: ResolvedConfig) {
            root = canonical(config.root);
            alias = config.resolve.alias;
            // Custom builders can build environments concurrently or sequentially.
            if (generated && config.builder) {
                const receiver = config.builder;
                const { buildApp } = receiver;
                receiver.buildApp = async (builder) => {
                    const scope: AppBuild = {};
                    try {
                        await appBuild.run(scope, () => buildApp.call(receiver, builder));
                    } finally {
                        // Detached tasks inherit the context even after the callback returns.
                        delete scope.generation;
                        scope.remaining = [];
                    }
                };
            }
        },
        buildApp: {
            order: 'post',
            handler(builder) {
                // Only the last post hook knows whether Vite will run its sequential fallback.
                // Enter its continuation synchronously, leaving the caller's context unchanged.
                const last = builder.config.getSortedPlugins('buildApp').at(-1);
                const environments = Object.values(builder.environments);
                if (last === plugin && environments.length > 1 && environments.every((env) => !env.isBuilt)) {
                    appBuild.enterWith({ remaining: environments });
                }
                return Promise.resolve();
            },
        },
        async buildStart() {
            if (!generated || process.env[GRAPHQL_RESOLVE_ONLY_ENV]) return;
            try {
                // Only share within an application build. Standalone and watch builds always read fresh inputs.
                const env = this.environment;
                const active = appBuild.getStore();
                let build: AppBuild = {};
                if (active && env.mode === 'build' && !env.config.build.watch) {
                    // A detached task may inherit this store. Only reuse for the next environment
                    // in Vite's fallback, and only after the previous build succeeded.
                    if (active.remaining && (active.remaining.shift() !== env || active.previous?.isBuilt === false)) {
                        active.remaining = [];
                        delete active.generation;
                    } else {
                        active.previous = env;
                        build = active;
                    }
                }
                if (!build.generation) {
                    delete index.files;
                    build.generation = run(generated)
                        .then(({ blocked }) => {
                            if (blocked) throw new Error(blocked);
                        })
                        .catch((error: unknown) => {
                            // A custom builder can repair the inputs and retry within the same callback.
                            delete build.generation;
                            throw error;
                        });
                }
                await build.generation;
            } catch (error) {
                if (this.environment?.mode === 'dev') logger.error(`GraphQL operations: ${message(error)}`);
                else this.error(`GraphQL operations: ${message(error)}`);
            }
        },
        configureServer: generated ? (server) => configureWatching(server, generated) : configureOutputWatching,
        transform(code, id) {
            const file = canonical(id.split('?')[0] as string);
            if (!isInlineCandidate(file)) return null;
            const paths = resolvePaths();
            const inlineTrees = paths.trees.filter((tree) => tree.graphqlModules.length > 0);
            if (
                !inlineTrees.length ||
                !isInside(paths.sourceDirectory, file) ||
                paths.trees.some((tree) => isInside(tree.directory, file)) ||
                paths.isExcluded(file)
            )
                return null;
            let output: ReturnType<typeof transformInlineTargets>;
            try {
                output = transformInlineTargets(code, file, {
                    root,
                    targets: inlineTrees.flatMap((tree) =>
                        tree.graphqlModules.map((graphqlModule) => ({ outputDirectory: tree.directory, graphqlModule }))
                    ),
                    requireGenerated: !generated,
                });
            } catch (error) {
                return this.error(message(error));
            }
            return output;
        },
    };
    return plugin;
}
