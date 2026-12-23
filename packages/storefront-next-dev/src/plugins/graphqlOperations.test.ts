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
import { EventEmitter } from 'node:events';
import {
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    unlinkSync,
    watch,
    writeFileSync,
    existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { createBuilder, type InlineConfig, type Plugin, type ResolvedConfig, type ViteDevServer } from 'vite';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../logger';
import { renderResolverTypes } from '../graphql/generate-resolver-types';
import { syncSchemaFile, type GraphqlSyncedSchema } from '../graphql/sync-schema';
import {
    GRAPHQL_RESOLVE_ONLY_ENV,
    graphqlOperationsPlugin,
    inlineOperationName,
    type GraphqlOperationsApi,
    transformInlineOperations,
    type GraphqlOperationsPluginOptions,
} from './graphqlOperations';

vi.mock('../logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() } }));
// Runs the real schema sync unless a test replaces it.
vi.mock('../graphql/generate-resolver-types', { spy: true });

vi.mock('../graphql/sync-schema', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../graphql/sync-schema')>();
    return { ...actual, syncSchemaFile: vi.fn(actual.syncSchemaFile) };
});

const SDL = 'type Product { id: ID! } type Query { products(ids: [String!]!): [Product!]! }';
const options = {
    schema: 'src/schema.graphql',
    inProcess: { outputDirectory: 'src/generated/in-process' },
};

const GQL_MODULE = '@/generated/in-process/gql';
const inlineOptions = { ...options, inProcess: { ...options.inProcess, graphqlModule: GQL_MODULE } };

/** Waits for a regeneration that is expected to change nothing. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

let root: string;

function put(path: string, text: string) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
}

type Hook = (this: unknown, ...args: unknown[]) => unknown;

function setup(pluginOptions: GraphqlOperationsPluginOptions = options) {
    const plugin: Plugin = graphqlOperationsPlugin(pluginOptions);
    (plugin.configResolved as Hook)({ root, resolve: { alias: [] } } as unknown as ResolvedConfig);
    const watcher = Object.assign(new EventEmitter(), { add: vi.fn() });
    const invalidated: string[] = [];
    const modules = new Map<string, object[]>();
    const moduleGraph = {
        getModulesByFile: (file: string) => modules.get(file),
        invalidateModule: (module: { file: string }) => invalidated.push(module.file),
    };
    const send = vi.fn();
    const server = {
        watcher,
        ws: { send },
        environments: { client: { moduleGraph }, ssr: { moduleGraph } },
    } as unknown as ViteDevServer;
    return {
        plugin,
        watcher,
        server,
        modules,
        invalidated,
        ws: send,
        buildStart: (context: object) => (plugin.buildStart as Hook).call(context),
        configureServer: (target: ViteDevServer) => (plugin.configureServer as Hook)(target),
        transform: (code: string, id: string) =>
            (plugin.transform as Hook).call(
                {
                    error: (message: string) => {
                        throw new Error(message);
                    },
                },
                code,
                id
            ) as { code: string; map: null } | null,
    };
}

beforeEach(() => {
    // Module ids are real paths, so the default project root is one too; the symlinked case has its own test.
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'gql-plugin-')));
    put('src/schema.graphql', SDL);
    put('src/ops/a.graphql', 'query A($ids: [String!]!) { products(ids: $ids) { id } }');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('graphqlOperationsPlugin', () => {
    it('applies the transform and the watcher to a project reached through a symlink', async () => {
        put(
            'src/page.ts',
            `import { gql } from '${GQL_MODULE}';\nexport const q = gql('query Inline { products(ids: []) { id } }');\n`
        );
        const link = `${root}-link`;
        symlinkSync(root, link, 'junction');
        try {
            const plugin = graphqlOperationsPlugin(inlineOptions);
            (plugin.configResolved as Hook)({ root: link, resolve: { alias: [] } } as unknown as ResolvedConfig);
            await (plugin.buildStart as Hook).call({});
            const result = (plugin.transform as Hook).call(
                {
                    error: (message: string) => {
                        throw new Error(message);
                    },
                },
                readFileSync(join(root, 'src/page.ts'), 'utf8'),
                join(root, 'src/page.ts')
            ) as { code: string } | null;
            expect(result?.code).toContain('InlineDocument');

            const watcher = Object.assign(new EventEmitter(), { add: vi.fn() });
            const send = vi.fn();
            (plugin.configureServer as Hook)({
                watcher,
                ws: { send },
                environments: { client: { moduleGraph: { getModulesByFile: () => undefined } } },
            });
            put('src/ops/b.graphql', 'query B($ids: [String!]!) { products(ids: $ids) { id } }');
            watcher.emit('add', join(link, 'src/ops/b.graphql'));
            await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'full-reload' }));
            expect(existsSync(join(root, 'src/generated/in-process/B.ts'))).toBe(true);
        } finally {
            unlinkSync(link);
        }
    });

    it('generates the in-process tree in buildStart', async () => {
        const { buildStart } = setup();
        await buildStart({});
        expect(existsSync(join(root, 'src/generated/in-process/A.ts'))).toBe(true);
        expect(existsSync(join(root, 'src/generated/persisted-operations.json'))).toBe(false);
    });

    it('generates nothing in buildStart while the config is only being resolved', async () => {
        const { buildStart } = setup();
        process.env[GRAPHQL_RESOLVE_ONLY_ENV] = '1';
        try {
            await buildStart({});
        } finally {
            delete process.env[GRAPHQL_RESOLVE_ONLY_ENV];
        }
        expect(existsSync(join(root, 'src/generated'))).toBe(false);
    });

    it('generates both trees and the manifest in buildStart', async () => {
        const { buildStart } = setup({
            ...options,
            http: { outputDirectory: 'src/generated/http', manifest: 'src/generated/persisted-operations.json' },
        });
        await buildStart({});
        expect(existsSync(join(root, 'src/generated/in-process/A.ts'))).toBe(true);
        expect(existsSync(join(root, 'src/generated/http/A.ts'))).toBe(true);
        expect(existsSync(join(root, 'src/generated/persisted-operations.json'))).toBe(true);
    });

    it('generates only the http tree when only the http block is configured', async () => {
        const { buildStart } = setup({ schema: options.schema, http: { outputDirectory: 'src/generated/http' } });
        await buildStart({});
        expect(existsSync(join(root, 'src/generated/http/A.ts'))).toBe(true);
        expect(existsSync(join(root, 'src/generated/in-process'))).toBe(false);
    });

    it('fails buildStart without an output block', async () => {
        const { buildStart } = setup({ schema: options.schema });
        const error = vi.fn((message: string) => {
            throw new Error(message);
        });
        await expect(buildStart({ error, environment: { mode: 'build' } })).rejects.toThrow(
            'GraphQL operations: Configure at least one output: inProcess, http or both'
        );
    });

    it('fails a build for an invalid operation but only logs it in dev', async () => {
        put('src/ops/bad.graphql', 'query Bad { missing }');
        const { buildStart } = setup();
        const error = vi.fn((message: string) => {
            throw new Error(message);
        });
        await expect(buildStart({ error, environment: { mode: 'build' } })).rejects.toThrow(/GraphQL operations: /);
        await expect(buildStart({ error, environment: { mode: 'dev' } })).resolves.toBeUndefined();
        expect(error).toHaveBeenCalledTimes(1);
    });

    it('reports a thrown non-Error value by its string form', async () => {
        // A type text that fails when the shape is analysed is not an unsupported shape.
        const failingText = Object.assign(new String('string'), {
            includes() {
                // A non-Error value is the case under test.
                // oxlint-disable-next-line typescript/only-throw-error
                throw 'scalar map unavailable';
            },
        }) as unknown as string;
        const scalars = { ID: failingText };
        const { buildStart } = setup({ ...options, scalars } as typeof options);
        const error = vi.fn((message: string) => {
            throw new Error(message);
        });
        put('src/ops/a.graphql', 'query A { products(ids: []) { id } }');
        await expect(buildStart({ error, environment: { mode: 'build' } })).rejects.toThrow(
            'GraphQL operations: scalar map unavailable'
        );
    });

    it('fails when the hook context has no environment', async () => {
        put('src/ops/bad.graphql', 'query Bad { missing }');
        const { buildStart } = setup();
        const error = vi.fn((message: string) => {
            throw new Error(message);
        });
        await expect(buildStart({ error })).rejects.toThrow(/GraphQL operations: /);
    });

    it('watches the schema and the source directory', () => {
        const { configureServer, server, watcher } = setup();
        configureServer(server);
        expect(watcher.add).toHaveBeenCalledWith([join(root, 'src/schema.graphql'), join(root, 'src')]);
    });

    it('regenerates when an operation document changes, invalidates the changed modules and reloads', async () => {
        const { buildStart, configureServer, server, watcher, modules, invalidated, ws } = setup();
        await buildStart({});
        configureServer(server);
        const file = join(root, 'src/generated/in-process/A.ts');
        modules.set(file.split(sep).join('/'), [{ file }]);
        put('src/ops/a.graphql', 'query A($ids: [String!]!) { products(ids: $ids) { id __typename } }');
        watcher.emit('change', join(root, 'src/ops/a.graphql'));
        await vi.waitFor(() => expect(ws).toHaveBeenCalledWith({ type: 'full-reload' }));
        expect(invalidated).toEqual([file, file]);
    });

    it('does not watch the exceptions file or regenerate for it without a schema module', async () => {
        const { buildStart, configureServer, server, watcher } = setup();
        await buildStart({});
        configureServer(server);
        const exceptions = join(root, 'src/schema.exceptions.json');
        expect(watcher.add).not.toHaveBeenCalledWith(exceptions);
        const generated = join(root, 'src/generated/in-process/A.ts');
        rmSync(generated);
        put('src/schema.exceptions.json', '[]');
        watcher.emit('change', exceptions);
        await settle();
        expect(existsSync(generated)).toBe(false);
    });

    it('watches the effect handlers module and regenerates the effect types when it changes', async () => {
        put('src/effects.server.ts', 'export const effectHandlers = { basket: (c, p: string) => undefined };');
        const effects = {
            ...options,
            effectTypes: {
                file: 'src/generated/effect-types.ts',
                handlers: { module: 'src/effects.server.ts', export: 'effectHandlers' },
            },
        };
        const { buildStart, configureServer, server, watcher, ws } = setup(effects);
        await buildStart({});
        configureServer(server);
        expect(watcher.add).toHaveBeenCalledWith(join(root, 'src/effects.server.ts'));
        const types = join(root, 'src/generated/effect-types.ts');
        expect(readFileSync(types, 'utf8')).toContain('basket: string;');
        put('src/effects.server.ts', 'export const effectHandlers = { basket: (c, p: number) => undefined };');
        watcher.emit('change', join(root, 'src/effects.server.ts'));
        await vi.waitFor(() => expect(ws).toHaveBeenCalled());
        expect(readFileSync(types, 'utf8')).toContain('basket: number;');
    });

    it('regenerates the effect types when a module an effect handler is imported from changes', async () => {
        put('src/handlers/basket.ts', 'export const onBasket = (c, p: string) => undefined;');
        put(
            'src/effects.server.ts',
            "import { onBasket } from './handlers/basket';\nexport const effectHandlers = { basket: onBasket };"
        );
        const effects = {
            ...options,
            effectTypes: {
                file: 'src/generated/effect-types.ts',
                handlers: { module: 'src/effects.server.ts', export: 'effectHandlers' },
            },
        };
        const { buildStart, configureServer, server, watcher, ws } = setup(effects);
        await buildStart({});
        configureServer(server);
        expect(watcher.add).toHaveBeenCalledWith(join(root, 'src/handlers/basket.ts'));
        const types = join(root, 'src/generated/effect-types.ts');
        expect(readFileSync(types, 'utf8')).toContain('basket: string;');
        put('src/handlers/basket.ts', 'export const onBasket = (c, p: number) => undefined;');
        watcher.emit('change', join(root, 'src/handlers/basket.ts'));
        await vi.waitFor(() => expect(ws).toHaveBeenCalled());
        expect(readFileSync(types, 'utf8')).toContain('basket: number;');
    });

    it('regenerates when the handlers module is fixed after the first generation failed', async () => {
        put('src/effects.server.ts', 'export const effectHandlers = { basket: (c, p) => undefined };');
        const effects = {
            ...options,
            effectTypes: {
                file: 'src/generated/effect-types.ts',
                handlers: { module: 'src/effects.server.ts', export: 'effectHandlers' },
            },
        };
        const { buildStart, configureServer, server, watcher, ws } = setup(effects);
        await buildStart({ environment: { mode: 'dev' } });
        const types = join(root, 'src/generated/effect-types.ts');
        expect(existsSync(types)).toBe(false);
        configureServer(server);
        put('src/effects.server.ts', 'export const effectHandlers = { basket: (c, p: string) => undefined };');
        watcher.emit('change', join(root, 'src/effects.server.ts'));
        await vi.waitFor(() => expect(ws).toHaveBeenCalled());
        expect(readFileSync(types, 'utf8')).toContain('basket: string;');
    });

    it('watches a module the handlers module starts to take handlers from', async () => {
        put('src/handlers/basket.ts', 'export const onBasket = (c, p: string) => undefined;');
        put('src/effects.server.ts', 'export const effectHandlers = { basket: (c, p: string) => undefined };');
        const effects = {
            ...options,
            effectTypes: {
                file: 'src/generated/effect-types.ts',
                handlers: { module: 'src/effects.server.ts', export: 'effectHandlers' },
            },
        };
        const { buildStart, configureServer, server, watcher, ws } = setup(effects);
        await buildStart({});
        configureServer(server);
        expect(watcher.add).not.toHaveBeenCalledWith(join(root, 'src/handlers/basket.ts'));
        put(
            'src/effects.server.ts',
            "import { onBasket } from './handlers/basket';\nexport const effectHandlers = { basket: onBasket };"
        );
        watcher.emit('change', join(root, 'src/effects.server.ts'));
        await vi.waitFor(() => expect(watcher.add).toHaveBeenCalledWith(join(root, 'src/handlers/basket.ts')));
        expect(ws).not.toHaveBeenCalled();
    });

    it('does not watch a handlers module without the option', () => {
        const { configureServer, server, watcher } = setup();
        configureServer(server);
        expect(watcher.add).toHaveBeenCalledTimes(1);
    });

    it('regenerates for added and removed documents', async () => {
        const { buildStart, configureServer, server, watcher, ws } = setup();
        await buildStart({});
        configureServer(server);
        put('src/ops/b.graphql', 'query B($ids: [String!]!) { products(ids: $ids) { id } }');
        watcher.emit('add', join(root, 'src/ops/b.graphql'));
        await vi.waitFor(() => expect(ws).toHaveBeenCalledTimes(1));
        expect(existsSync(join(root, 'src/generated/in-process/B.ts'))).toBe(true);
        rmSync(join(root, 'src/ops/b.graphql'));
        watcher.emit('unlink', join(root, 'src/ops/b.graphql'));
        await vi.waitFor(() => expect(ws).toHaveBeenCalledTimes(2));
        expect(existsSync(join(root, 'src/generated/in-process/B.ts'))).toBe(false);
    });

    it('regenerates when the schema changes', async () => {
        const { buildStart, configureServer, server, watcher, ws } = setup();
        await buildStart({});
        configureServer(server);
        put('src/schema.graphql', `${SDL} extend type Product { name: String }`);
        put('src/ops/a.graphql', 'query A($ids: [String!]!) { products(ids: $ids) { id name } }');
        watcher.emit('change', join(root, 'src/schema.graphql'));
        await vi.waitFor(() => expect(ws).toHaveBeenCalledWith({ type: 'full-reload' }));
    });

    it('writes the resolver types in buildStart and rewrites them when the schema changes', async () => {
        const file = 'src/generated/resolver-types.ts';
        const { buildStart, configureServer, server, watcher, ws } = setup({
            ...options,
            resolverTypes: { file },
        });
        await buildStart({});
        expect(readFileSync(join(root, file), 'utf8')).not.toContain('name?: Resolver<');
        configureServer(server);
        put('src/schema.graphql', `${SDL} extend type Product { name: String }`);
        watcher.emit('change', join(root, 'src/schema.graphql'));
        await vi.waitFor(() => expect(readFileSync(join(root, file), 'utf8')).toContain('name?: Resolver<'));
        await vi.waitFor(() => expect(ws).toHaveBeenCalledWith({ type: 'full-reload' }));
    });

    it('neither reloads nor invalidates when the regenerated output is identical', async () => {
        const { buildStart, configureServer, server, watcher, ws, invalidated } = setup();
        await buildStart({});
        configureServer(server);
        watcher.emit('change', join(root, 'src/ops/a.graphql'));
        await settle();
        expect(ws).not.toHaveBeenCalled();
        expect(invalidated).toEqual([]);
    });

    it('ignores unrelated files, generated output and files outside the source directory', () => {
        const { configureServer, server, watcher, ws } = setup();
        configureServer(server);
        watcher.emit('change', join(root, 'src/app.ts'));
        watcher.emit('change', join(root, 'src/generated/in-process/other.graphql'));
        watcher.emit('change', join(root, 'elsewhere/x.graphql'));
        expect(existsSync(join(root, 'src/generated'))).toBe(false);
        expect(ws).not.toHaveBeenCalled();
    });

    it('reports an invalid change to the overlay without reloading', async () => {
        const { buildStart, configureServer, server, watcher, ws } = setup();
        await buildStart({});
        configureServer(server);
        put('src/ops/a.graphql', 'query A { missing }');
        watcher.emit('change', join(root, 'src/ops/a.graphql'));
        await vi.waitFor(() => expect(ws).toHaveBeenCalled());
        expect(ws).toHaveBeenCalledTimes(1);
        expect(ws.mock.calls[0]?.[0]).toMatchObject({
            type: 'error',
            err: { message: expect.stringContaining('missing') },
        });
    });

    it('reports a missing schema to the overlay', async () => {
        const { configureServer, server, watcher, ws } = setup();
        configureServer(server);
        rmSync(join(root, 'src/schema.graphql'));
        watcher.emit('change', join(root, 'src/ops/a.graphql'));
        await vi.waitFor(() => expect(ws).toHaveBeenCalled());
        expect(ws.mock.calls[0]?.[0]).toMatchObject({ type: 'error' });
    });
});

describe('graphqlOperationsPlugin api', () => {
    const api = (pluginOptions: GraphqlOperationsPluginOptions = options) =>
        setup(pluginOptions).plugin.api as GraphqlOperationsApi;

    it('generate() writes the trees like the build start does', async () => {
        const { result, blocked } = await api().generate();
        expect(blocked).toBeUndefined();
        expect(result.operations).toEqual(['A']);
        expect(existsSync(join(root, 'src/generated/in-process/A.ts'))).toBe(true);
    });

    it('generate() reports the breaking schema change that nobody approved instead of throwing', async () => {
        vi.mocked(syncSchemaFile).mockResolvedValueOnce({
            written: false,
            blocked: [
                { level: 'BREAKING', type: 'FIELD_REMOVED', path: 'Query.old', message: 'Field old was removed' },
            ],
            accepted: [],
            dependencies: [],
        } as GraphqlSyncedSchema);
        put('src/schema.ts', 'export default undefined;');
        const { blocked } = await api({
            ...options,
            schema: { module: 'src/schema.ts', file: 'src/schema.graphql' },
        }).generate();
        expect(blocked).toMatch(/Field old was removed/);
    });

    it('check() lists the files a generation would write and writes none', async () => {
        const pending = await api().check();
        expect(pending.written).toEqual(
            expect.arrayContaining(['src/generated/in-process/A.ts', 'src/generated/in-process/gql.ts'])
        );
        expect(pending.removed).toEqual([]);
        expect(existsSync(join(root, 'src/generated'))).toBe(false);
    });

    it('check() lists a generated module that no operation produces anymore and keeps the file', async () => {
        const plugin = api();
        await plugin.generate();
        rmSync(join(root, 'src/ops/a.graphql'));
        const pending = await plugin.check();
        expect(pending.removed).toContain('src/generated/in-process/A.ts');
        expect(existsSync(join(root, 'src/generated/in-process/A.ts'))).toBe(true);
    });

    it('check() lists a schema file that a run would create instead of failing on its absence', async () => {
        put('src/schema.ts', 'export default undefined;');
        rmSync(join(root, 'src/schema.graphql'));
        vi.mocked(syncSchemaFile).mockResolvedValueOnce({
            written: true,
            blocked: [],
            accepted: [],
            dependencies: [],
        });
        const pending = await api({
            ...options,
            schema: { module: 'src/schema.ts', file: 'src/schema.graphql' },
        }).check();
        expect(pending).toEqual({ written: ['src/schema.graphql'], removed: [] });
        expect(existsSync(join(root, 'src/schema.graphql'))).toBe(false);
    });

    it('check() finds nothing after generate()', async () => {
        const plugin = api();
        await plugin.generate();
        expect(await plugin.check()).toEqual({ written: [], removed: [] });
    });

    it('check() names the schema file when the schema module differs from it, and leaves it as it is', async () => {
        put('src/schema.ts', 'export default undefined;');
        vi.mocked(syncSchemaFile).mockResolvedValueOnce({
            written: true,
            blocked: [],
            accepted: [],
            dependencies: [],
        });
        const pending = await api({
            ...options,
            schema: { module: 'src/schema.ts', file: 'src/schema.graphql' },
        }).check();
        expect(pending.written).toContain('src/schema.graphql');
        expect(vi.mocked(syncSchemaFile).mock.lastCall?.[0]).toMatchObject({ check: true });
        expect(readFileSync(join(root, 'src/schema.graphql'), 'utf8')).toBe(SDL);
    });

    it('check() reports the schema file instead of failing when an operation selects a field the schema file lacks', async () => {
        put('src/schema.ts', 'export default undefined;');
        put('src/ops/a.graphql', 'query A($ids: [String!]!) { products(ids: $ids) { id name } }');
        vi.mocked(syncSchemaFile).mockResolvedValueOnce({
            written: true,
            blocked: [],
            accepted: [],
            dependencies: [],
        });
        const pending = await api({
            ...options,
            schema: { module: 'src/schema.ts', file: 'src/schema.graphql' },
        }).check();
        expect(pending).toEqual({ written: ['src/schema.graphql'], removed: [] });
        expect(readFileSync(join(root, 'src/schema.graphql'), 'utf8')).toBe(SDL);
    });

    it('check() does not name the schema file when the schema module matches it', async () => {
        put('src/schema.ts', 'export default undefined;');
        vi.mocked(syncSchemaFile).mockResolvedValueOnce({
            written: false,
            blocked: [],
            accepted: [],
            dependencies: [],
        });
        const pending = await api({
            ...options,
            schema: { module: 'src/schema.ts', file: 'src/schema.graphql' },
        }).check();
        expect(pending.written).not.toContain('src/schema.graphql');
    });

    it('is not offered by the transform-only plugin', () => {
        expect(
            setup({
                generate: false,
                inProcess: { outputDirectory: 'src/generated/in-process', graphqlModule: GQL_MODULE },
            }).plugin.api
        ).toBeUndefined();
    });
});

const gqlImport = `import { gql } from '${GQL_MODULE}';\n`;
const page = (...queries: string[]) =>
    `${gqlImport}${queries.map((query, i) => `export const q${i} = gql('${query}');`).join('\n')}\n`;

describe('inlineOperationName', () => {
    it('returns the name of the sole operation, with or without fragments', () => {
        expect(inlineOperationName('query A { a }')).toBe('A');
        expect(inlineOperationName('fragment F on T { a } mutation Save { s }')).toBe('Save');
    });

    it('rejects anonymous, empty, multiple and invalid texts', () => {
        expect(() => inlineOperationName('{ a }')).toThrow('the operation is anonymous; give it a name');
        expect(() => inlineOperationName('fragment F on T { a }')).toThrow(
            'the text must hold exactly one operation, found 0'
        );
        expect(() => inlineOperationName('query A { a } query B { b }')).toThrow(
            'the text must hold exactly one operation, found 2'
        );
        expect(() => inlineOperationName('query A {')).toThrow(/Syntax Error/);
    });
});

describe('transformInlineOperations', () => {
    const outputDirectory = '/p/src/generated/in-process';
    const transform = (code: string, id = '/p/src/page.ts') =>
        transformInlineOperations(code, id, { root: '/p', outputDirectory, graphqlModule: GQL_MODULE });

    it('replaces the call with the document import and drops the unused placeholder import', () => {
        const result = transform(page('query A { a }'));
        expect(result).toEqual({
            code: `import { ADocument } from "./generated/in-process/A";\nexport const q0 = ADocument;\n`,
            map: null,
        });
    });

    it('names the document import like Codegen does and keeps the operation name in the module path', () => {
        const result = transform(page('query add_item { a }'));
        expect(result?.code).toBe(
            `import { Add_ItemDocument } from "./generated/in-process/add_item";\nexport const q0 = Add_ItemDocument;\n`
        );
    });

    it('leaves calls of another gql module alone', () => {
        const code = `import { gql } from '@/generated/http/gql';\nexport const a = gql('query A { a }');\n`;
        expect(transform(code)).toBeNull();
    });

    it('imports relative to the importing file', () => {
        const result = transform(page('query A { a }'), '/p/src/routes/deep/page.ts');
        expect(result?.code).toContain('from "../../generated/in-process/A";');
    });

    it('handles gql and its graphql alias, renames and several operations in one file', () => {
        const code = `import { gql as q, graphql } from '${GQL_MODULE}';
export const a = q('query A { a }');
export const b = graphql(\`query B { b }\`);
export const c = q('query A { a }');
`;
        expect(transform(code)?.code).toBe(`import { ADocument } from "./generated/in-process/A";
import { BDocument } from "./generated/in-process/B";
export const a = ADocument;
export const b = BDocument;
export const c = ADocument;
`);
    });

    it('keeps the other specifiers of the import and the placeholder while it is still referenced', () => {
        const code = `import def, { gql, graphql } from '${GQL_MODULE}';
export const a = gql('query A { a }');
export const keep = graphql;
`;
        expect(transform(code)?.code).toBe(`import { ADocument } from "./generated/in-process/A";
import def, { graphql } from '${GQL_MODULE}';
export const a = ADocument;
export const keep = graphql;
`);
        const referenced = `import { gql } from '${GQL_MODULE}';
export const a = gql('query A { a }');
export const keep = gql;
`;
        expect(transform(referenced)?.code).toContain(`import { gql } from '${GQL_MODULE}';`);
    });

    it('removes a placeholder import that is the last statement and one in a second declaration', () => {
        const trailing = `export const a = gql('query A { a }');\nimport { gql } from '${GQL_MODULE}'`;
        expect(transform(trailing)?.code).toBe(
            `export const a = ADocument;\nimport { ADocument } from "./generated/in-process/A";`
        );
        const twice = `import { gql } from '${GQL_MODULE}';
import { graphql } from '${GQL_MODULE}';
export const a = gql('query A { a }');
export const b = graphql('query B { b }');
`;
        expect(transform(twice)?.code).toBe(`import { ADocument } from "./generated/in-process/A";
import { BDocument } from "./generated/in-process/B";
export const a = ADocument;
export const b = BDocument;
`);
    });

    it('prefixes the local name when the plain name is already used and avoids further clashes', () => {
        const code = `import { ADocument } from './generated/in-process/A';
import { gql } from '${GQL_MODULE}';
const __sfnext_ADocument = 1;
export const a = [ADocument, gql('query A { a }')];
`;
        const result = transform(code)?.code;
        expect(result).toBe(
            code
                .replace(
                    `import { gql } from '${GQL_MODULE}';\n`,
                    'import { ADocument as ___sfnext_ADocument } from "./generated/in-process/A";\n'
                )
                .replace("gql('query A { a }')", '___sfnext_ADocument')
        );
    });

    it('uses the prefixed name when only the plain name is taken', () => {
        const code = `import { gql } from '${GQL_MODULE}';\nconst ADocument = 1;\nexport const a = [ADocument, gql('query A { a }')];\n`;
        expect(transform(code)?.code).toContain(
            'import { ADocument as __sfnext_ADocument } from "./generated/in-process/A";'
        );
    });

    it('returns null for modules without placeholder calls', () => {
        expect(transform('export const a = 1;')).toBeNull();
        expect(transform(`import { gql } from '${GQL_MODULE}';\nexport const a = gql;\n`)).toBeNull();
        expect(transform(`import { gql } from 'other';\ngql('query A { a }');`)).toBeNull();
    });

    it('rejects an invalid call with its location', () => {
        expect(() => transform(`${gqlImport}\nexport const a = gql(source);`)).toThrow(
            /^src\/page\.ts:3:18: gql\(\) needs exactly one string literal/
        );
    });

    it('rejects an inline text without exactly one named operation, naming the placeholder used', () => {
        expect(() =>
            transform(`import { graphql as q } from '${GQL_MODULE}';\n\nexport const a = q('{ a }');`)
        ).toThrow('src/page.ts:3:18: graphql(): the operation is anonymous; give it a name');
        expect(() => transform(page('query A { a } query B { b }'))).toThrow(
            'src/page.ts:2:19: gql(): the text must hold exactly one operation, found 2'
        );
    });
});

describe('graphqlOperationsPlugin with inline operations', () => {
    const PAGE = 'src/routes/page.ts';

    beforeEach(() => {
        put(PAGE, page('query Inline { products(ids: []) { id } }'));
    });

    it('generates the inline operation and its gql overload in buildStart', async () => {
        const { buildStart } = setup(inlineOptions);
        await buildStart({});
        expect(existsSync(join(root, 'src/generated/in-process/Inline.ts'))).toBe(true);
        expect(readFileSync(join(root, 'src/generated/in-process/gql.ts'), 'utf8')).toContain(
            'export function gql(source: "query Inline { products(ids: []) { id } }"): typeof InlineDocument;'
        );
    });

    it('replaces placeholder calls in project TypeScript files and returns no source map', () => {
        const { transform } = setup(inlineOptions);
        const code = readFileSync(join(root, PAGE), 'utf8');
        expect(transform(code, `${join(root, PAGE)}?v=1`)).toEqual({
            code: 'import { InlineDocument } from "../generated/in-process/Inline";\nexport const q0 = InlineDocument;\n',
            map: null,
        });
        expect(transform(code, `${join(root, 'src/page.tsx')}`)?.code).toContain('"./generated/in-process/Inline"');
    });

    it('does not transform without graphqlModule, other file types, or files outside the sources and in the output', () => {
        const code = readFileSync(join(root, PAGE), 'utf8');
        expect(setup().transform(code, join(root, PAGE))).toBeNull();
        const { transform } = setup(inlineOptions);
        expect(transform(code, join(root, 'src/routes/page.js'))).toBeNull();
        expect(transform(code, join(root, 'elsewhere/page.ts'))).toBeNull();
        expect(transform(code, join(root, 'src/generated/in-process/x.ts'))).toBeNull();
        expect(transform('export const a = 1;', join(root, PAGE))).toBeNull();
    });

    it('neither transforms nor regenerates for excluded paths', () => {
        const excludedOptions = { ...inlineOptions, exclude: ['src/routes'] };
        const code = readFileSync(join(root, PAGE), 'utf8');
        const { transform, configureServer, server, watcher, ws } = setup(excludedOptions);
        expect(transform(code, join(root, PAGE))).toBeNull();
        configureServer(server);
        watcher.emit('change', join(root, PAGE));
        watcher.emit('change', join(root, 'src/routes/other.graphql'));
        expect(ws).not.toHaveBeenCalled();
    });

    it('fails the transform with the location of an invalid call', () => {
        const { transform } = setup(inlineOptions);
        expect(() => transform(`${gqlImport}gql(source);`, join(root, PAGE))).toThrow(
            /^src\/routes\/page\.ts:2:1: gql\(\) needs exactly one string literal/
        );
    });

    it('runs before other transforms so it sees the TypeScript source', () => {
        expect(setup(inlineOptions).plugin.enforce).toBe('pre');
    });

    it('regenerates when a TypeScript file with placeholders changes and invalidates the new overloads', async () => {
        const { buildStart, configureServer, server, watcher, modules, invalidated, ws } = setup(inlineOptions);
        await buildStart({});
        configureServer(server);
        const gqlFile = join(root, 'src/generated/in-process/gql.ts');
        modules.set(gqlFile.split(sep).join('/'), [{ file: gqlFile }]);
        put(PAGE, page('query Inline { products(ids: []) { id } }', 'query More { products(ids: []) { id } }'));
        watcher.emit('change', join(root, PAGE));
        await vi.waitFor(() => expect(ws).toHaveBeenCalledWith({ type: 'full-reload' }));
        expect(existsSync(join(root, 'src/generated/in-process/More.ts'))).toBe(true);
        expect(invalidated).toEqual([gqlFile, gqlFile]);
    });

    it('regenerates when a new TypeScript file with placeholders is added', async () => {
        const { buildStart, configureServer, server, watcher } = setup(inlineOptions);
        await buildStart({});
        configureServer(server);
        put('src/other.tsx', page('query Other { products(ids: []) { id } }'));
        watcher.emit('add', join(root, 'src/other.tsx'));
        await vi.waitFor(() => expect(existsSync(join(root, 'src/generated/in-process/Other.ts'))).toBe(true));
    });

    it('regenerates when the last placeholder is removed or the file is deleted, pruning the operation', async () => {
        const { buildStart, configureServer, server, watcher, ws } = setup(inlineOptions);
        await buildStart({});
        configureServer(server);
        put(PAGE, 'export const none = 1;\n');
        watcher.emit('change', join(root, PAGE));
        await vi.waitFor(() => expect(ws).toHaveBeenCalledTimes(1));
        expect(existsSync(join(root, 'src/generated/in-process/Inline.ts'))).toBe(false);
        expect(readFileSync(join(root, 'src/generated/in-process/gql.ts'), 'utf8')).not.toContain('Inline');
        expect(ws).toHaveBeenCalledTimes(1);

        put(PAGE, page('query Again { products(ids: []) { id } }'));
        watcher.emit('change', join(root, PAGE));
        await vi.waitFor(() => expect(existsSync(join(root, 'src/generated/in-process/Again.ts'))).toBe(true));
        rmSync(join(root, PAGE));
        watcher.emit('unlink', join(root, PAGE));
        await vi.waitFor(() => expect(existsSync(join(root, 'src/generated/in-process/Again.ts'))).toBe(false));
        expect(existsSync(join(root, 'src/generated/in-process/Again.ts'))).toBe(false);
    });

    it('ignores TypeScript files without placeholders, declaration files, generated output and a missing graphqlModule', async () => {
        const { buildStart, configureServer, server, watcher, ws } = setup(inlineOptions);
        await buildStart({});
        configureServer(server);
        put('src/plain.ts', 'export const a = 1;');
        put('src/types.d.ts', page('query D { products(ids: []) { id } }'));
        put('src/generated/in-process/x.ts', page('query G { products(ids: []) { id } }'));
        put('elsewhere/x.ts', page('query E { products(ids: []) { id } }'));
        for (const file of ['src/plain.ts', 'src/types.d.ts', 'src/generated/in-process/x.ts', 'elsewhere/x.ts'])
            watcher.emit('change', join(root, file));
        watcher.emit('unlink', join(root, 'src/never-existed.ts'));
        await settle();
        expect(ws).not.toHaveBeenCalled();

        const plain = setup();
        await plain.buildStart({});
        plain.configureServer(plain.server);
        plain.watcher.emit('change', join(root, PAGE));
        await settle();
        expect(plain.ws).not.toHaveBeenCalled();
    });
});

describe('graphqlOperationsPlugin with a schema module', () => {
    const moduleOptions = { ...options, schema: { module: 'src/schema.ts', file: 'src/schema.graphql' } };
    const schemaModule = (field: string) =>
        `import { buildSchema } from 'graphql';\nexport default buildSchema('type Product { id: ID! } type Query { ${field}(ids: [String!]!): [Product!]! }');\n`;

    beforeEach(() => {
        mkdirSync(join(root, 'node_modules'));
        symlinkSync(
            realpathSync(join(import.meta.dirname, '../../node_modules/graphql')),
            join(root, 'node_modules/graphql'),
            'junction'
        );
        rmSync(join(root, 'src/schema.graphql'));
        put('src/schema.ts', schemaModule('products'));
    });

    it('prints the schema module to the SDL file before generating in buildStart', async () => {
        const { buildStart } = setup(moduleOptions);
        await buildStart({});
        expect(readFileSync(join(root, 'src/schema.graphql'), 'utf8')).toContain('products(ids: [String!]!)');
        expect(existsSync(join(root, 'src/generated/in-process/A.ts'))).toBe(true);
    });

    it('fails a build when the schema module cannot be loaded but only logs it in dev', async () => {
        put('src/schema.ts', 'export default 1;');
        const { buildStart } = setup(moduleOptions);
        const error = vi.fn((message: string) => {
            throw new Error(message);
        });
        await expect(buildStart({ error, environment: { mode: 'build' } })).rejects.toThrow(
            /GraphQL operations: .*GraphQLSchema/
        );
        await expect(buildStart({ error, environment: { mode: 'dev' } })).resolves.toBeUndefined();
    });

    describe('schema contract', () => {
        const exceptionsFile = () => join(root, 'src/schema.exceptions.json');
        const rejectingError = vi.fn((message: string) => {
            throw new Error(message);
        });

        beforeEach(async () => {
            await setup(moduleOptions).buildStart({});
            put('src/schema.ts', schemaModule('items'));
        });

        it('fails a build for a breaking change without an approved exception and points to the exceptions file', async () => {
            const { buildStart } = setup(moduleOptions);
            await expect(buildStart({ error: rejectingError, environment: { mode: 'build' } })).rejects.toThrow(
                new RegExp(
                    `breaking changes that are not approved[\\s\\S]*Field 'products' was removed[\\s\\S]*${escapeRegExp(join('src', 'schema.exceptions.json'))}[\\s\\S]*${escapeRegExp(join('src', 'schema.draft.graphql'))}`
                )
            );
            expect(readFileSync(join(root, 'src/schema.graphql'), 'utf8')).toContain('products(');
        });

        it('only logs it in dev', async () => {
            const error = vi.spyOn(logger, 'error');
            const { buildStart } = setup(moduleOptions);
            await expect(buildStart({ error: rejectingError, environment: { mode: 'dev' } })).resolves.toBeUndefined();
            expect(error).toHaveBeenCalledWith(expect.stringContaining('breaking changes that are not approved'));
        });

        const generatedB = () => join(root, 'src/generated/in-process/B.ts');
        const operationB = 'query B($ids: [String!]!) { products(ids: $ids) { id } }';

        it('still generates the operations against the accepted schema before it fails the build', async () => {
            put('src/ops/b.graphql', operationB);
            const { buildStart } = setup(moduleOptions);
            await expect(buildStart({ error: rejectingError, environment: { mode: 'build' } })).rejects.toThrow(
                /breaking changes that are not approved/
            );
            expect(existsSync(generatedB())).toBe(true);
        });

        it('keeps generating in dev while blocked, reloads for what it generated and reports the block to the overlay', async () => {
            const { buildStart, configureServer, server, watcher, ws } = setup(moduleOptions);
            await buildStart({ environment: { mode: 'dev' } });
            configureServer(server);
            put('src/ops/b.graphql', operationB);
            watcher.emit('add', join(root, 'src/ops/b.graphql'));
            await vi.waitFor(() => expect(existsSync(generatedB())).toBe(true));
            await vi.waitFor(() =>
                expect(ws).toHaveBeenCalledWith({
                    type: 'error',
                    err: expect.objectContaining({ message: expect.stringContaining('not approved') }),
                })
            );
            expect(ws).toHaveBeenCalledWith({ type: 'full-reload' });
        });

        it('does not sync again for the draft it writes itself', async () => {
            const error = vi.spyOn(logger, 'error');
            const { buildStart, configureServer, server, watcher } = setup(moduleOptions);
            await buildStart({ environment: { mode: 'dev' } });
            configureServer(server);
            error.mockClear();
            for (const event of ['add', 'change', 'unlink'] as const)
                watcher.emit(event, join(root, 'src/schema.draft.graphql'));
            await settle();
            expect(error).not.toHaveBeenCalled();
        });

        it('does not sync again for events about the contract and the exceptions it wrote itself', async () => {
            const error = vi.spyOn(logger, 'error');
            const { buildStart, configureServer, server, watcher } = setup(moduleOptions);
            await buildStart({ environment: { mode: 'dev' } });
            configureServer(server);
            error.mockClear();
            for (const event of ['add', 'change', 'unlink'] as const)
                for (const file of ['src/schema.graphql', 'src/schema.exceptions.json'])
                    watcher.emit(event, join(root, file));
            await settle();
            expect(error).not.toHaveBeenCalled();
        });

        it('syncs again when the exceptions file is changed by someone else', async () => {
            const error = vi.spyOn(logger, 'error');
            const { buildStart, configureServer, server, watcher } = setup(moduleOptions);
            await buildStart({ environment: { mode: 'dev' } });
            configureServer(server);
            error.mockClear();
            writeFileSync(exceptionsFile(), `${readFileSync(exceptionsFile(), 'utf8')}\n\n`);
            watcher.emit('change', exceptionsFile());
            await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('not approved')));
        });

        it('reloads the page once the blocking change is reverted, so the error overlay goes away', async () => {
            const { buildStart, configureServer, server, watcher, ws } = setup(moduleOptions);
            await buildStart({ environment: { mode: 'dev' } });
            configureServer(server);
            watcher.emit('change', join(root, 'src/schema.ts'));
            await vi.waitFor(() => expect(ws).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' })));
            ws.mockClear();
            put('src/schema.ts', schemaModule('products'));
            watcher.emit('change', join(root, 'src/schema.ts'));
            await vi.waitFor(() => expect(ws).toHaveBeenCalledWith({ type: 'full-reload' }));
            expect(ws).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
            ws.mockClear();
            watcher.emit('change', join(root, 'src/schema.ts'));
            await settle();
            expect(ws).not.toHaveBeenCalled();
        });

        it('does not loop on the files it writes when a real file watcher reports them', async () => {
            const error = vi.spyOn(logger, 'error');
            const { buildStart, configureServer, server, watcher } = setup(moduleOptions);
            await buildStart({ environment: { mode: 'dev' } });
            configureServer(server);
            const native = watch(join(root, 'src'), { recursive: true }, (_event, name) => {
                if (name) watcher.emit('change', join(root, 'src', name));
            });
            try {
                // The native watcher needs a moment before it reports a change made right after it started.
                await new Promise((resolve) => setTimeout(resolve, 300));
                error.mockClear();
                put('src/schema.ts', schemaModule('things'));
                await vi.waitFor(() => expect(error.mock.calls.length).toBeGreaterThan(0), { timeout: 10_000 });
                await new Promise((resolve) => setTimeout(resolve, 1500));
                // One run for the save; a platform that reports one write twice may add one.
                expect(error.mock.calls.length).toBeLessThanOrEqual(2);
            } finally {
                native.close();
            }
        }, 20_000);

        it('accepts the change once it is approved and says which breaking changes it accepted', async () => {
            const info = vi.spyOn(logger, 'info');
            const { buildStart } = setup(moduleOptions);
            await buildStart({ error: rejectingError, environment: { mode: 'dev' } });
            put('src/ops/a.graphql', 'query A($ids: [String!]!) { items(ids: $ids) { id } }');
            const stubs = JSON.parse(readFileSync(exceptionsFile(), 'utf8')) as { approved: boolean }[];
            writeFileSync(exceptionsFile(), JSON.stringify(stubs.map((stub) => ({ ...stub, approved: true }))));
            await buildStart({ error: rejectingError, environment: { mode: 'build' } });
            expect(readFileSync(join(root, 'src/schema.graphql'), 'utf8')).toContain('items(');
            expect(info).toHaveBeenCalledWith(
                expect.stringMatching(/accepted 1 breaking change[\s\S]*Field 'products' was removed/)
            );
            expect(existsSync(exceptionsFile())).toBe(false);
        });
    });

    it('syncs again in dev when the approved exceptions file changes', async () => {
        put('src/schema.ts', schemaModule('products'));
        await setup(moduleOptions).buildStart({});
        put('src/schema.ts', schemaModule('items'));
        put('src/ops/a.graphql', 'query A($ids: [String!]!) { items(ids: $ids) { id } }');
        const exceptions = join(root, 'src/schema.exceptions.json');
        const { buildStart, configureServer, server, watcher } = setup(moduleOptions);
        await buildStart({ environment: { mode: 'dev' } });
        configureServer(server);
        expect(watcher.add).toHaveBeenCalledWith(exceptions);

        const stubs = JSON.parse(readFileSync(exceptions, 'utf8')) as { approved: boolean }[];
        writeFileSync(exceptions, JSON.stringify(stubs.map((stub) => ({ ...stub, approved: true }))));
        watcher.emit('change', exceptions);
        await vi.waitFor(() => expect(readFileSync(join(root, 'src/schema.graphql'), 'utf8')).toContain('items('));
        expect(existsSync(exceptions)).toBe(false);
    });

    it('watches the module and regenerates when it or a file it imports changes', async () => {
        put('src/fields.ts', "export const extra = '';\n");
        put(
            'src/schema.ts',
            `import { buildSchema } from 'graphql';\nimport { extra } from './fields';\nexport default buildSchema(\`type Product { id: ID! } type Query { products(ids: [String!]!): [Product!]! \${extra} }\`);\n`
        );
        const { buildStart, configureServer, server, watcher, ws } = setup(moduleOptions);
        await buildStart({});
        configureServer(server);
        expect(watcher.add).toHaveBeenCalledWith(join(root, 'src/schema.ts'));

        put('src/fields.ts', "export const extra = 'items(ids: [String!]!): [Product!]!';\n");
        put('src/ops/a.graphql', 'query A($ids: [String!]!) { items(ids: $ids) { id } }');
        watcher.emit('change', join(root, 'src/fields.ts'));
        await vi.waitFor(() => expect(readFileSync(join(root, 'src/schema.graphql'), 'utf8')).toContain('items('));
        await vi.waitFor(() =>
            expect(readFileSync(join(root, 'src/generated/in-process/A.ts'), 'utf8')).toContain('items')
        );
        expect(ws).toHaveBeenCalledWith({ type: 'full-reload' });
    });

    it('recovers in dev when a schema module that failed to load on the first sync is fixed', async () => {
        put('src/schema.ts', 'export default 1;');
        const { buildStart, configureServer, server, watcher } = setup(moduleOptions);
        await buildStart({ error: vi.fn(), environment: { mode: 'dev' } });
        configureServer(server);
        expect(existsSync(join(root, 'src/schema.graphql'))).toBe(false);

        put('src/schema.ts', schemaModule('products'));
        watcher.emit('change', join(root, 'src/schema.ts'));
        await vi.waitFor(() =>
            expect(readFileSync(join(root, 'src/schema.graphql'), 'utf8')).toContain('products(ids: [String!]!)')
        );
    });

    it('reports a failing schema module to the dev server', async () => {
        const { buildStart, configureServer, server, watcher, ws } = setup(moduleOptions);
        await buildStart({});
        configureServer(server);
        put('src/schema.ts', 'export default 1;');
        watcher.emit('change', join(root, 'src/schema.ts'));
        await vi.waitFor(() => expect(ws).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' })));
    });
});

describe('graphqlOperationsPlugin regeneration queue', () => {
    const queueOptions = { ...options, schema: { module: 'src/schema.ts', file: 'src/schema.graphql' } };
    const SYNCED: GraphqlSyncedSchema = { written: false, blocked: [], accepted: [], dependencies: [] };
    type Deferred = { resolve: (synced: GraphqlSyncedSchema) => void; reject: (error: Error) => void };

    /** Makes the next `syncSchemaFile` calls wait until the test settles them. */
    function deferSyncs() {
        const deferred: Deferred[] = [];
        vi.mocked(syncSchemaFile).mockImplementation(
            () =>
                new Promise<GraphqlSyncedSchema>((resolve, reject) => {
                    deferred.push({ resolve, reject });
                })
        );
        return deferred;
    }
    const edit = (watcher: EventEmitter) => watcher.emit('change', join(root, 'src/ops/a.graphql'));
    const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

    beforeEach(() => {
        vi.mocked(syncSchemaFile).mockClear();
    });
    afterEach(() => {
        vi.mocked(syncSchemaFile).mockReset();
    });

    it('reuses schema and resolver types on operation edits and repairs missing output', async () => {
        vi.mocked(syncSchemaFile).mockResolvedValue(SYNCED);
        vi.mocked(renderResolverTypes).mockClear();
        const file = 'src/generated/resolver-types.ts';
        const { buildStart, configureServer, server, watcher, ws } = setup({
            ...queueOptions,
            resolverTypes: { file },
        });
        await buildStart({});
        configureServer(server);
        const types = readFileSync(join(root, file), 'utf8');
        rmSync(join(root, file));
        put('src/ops/a.graphql', 'query Edited { products(ids: []) { id } }');
        edit(watcher);
        await vi.waitFor(() => expect(ws).toHaveBeenCalledWith({ type: 'full-reload' }));
        expect(existsSync(join(root, 'src/generated/in-process/Edited.ts'))).toBe(true);
        expect(readFileSync(join(root, file), 'utf8')).toBe(types);
        expect(syncSchemaFile).toHaveBeenCalledTimes(1);
        expect(renderResolverTypes).toHaveBeenCalledTimes(1);
        put('src/schema.graphql', `${SDL} extend type Product { name: String }`);
        watcher.emit('change', join(root, 'src/schema.graphql'));
        await vi.waitFor(() => expect(readFileSync(join(root, file), 'utf8')).toContain('name?: Resolver<'));
        expect(syncSchemaFile).toHaveBeenCalledTimes(2);
        expect(renderResolverTypes).toHaveBeenCalledTimes(2);
    });

    function createTestBuilder(builder?: InlineConfig['builder'], ...plugins: Plugin[]) {
        const input = join(root, 'src/entry.js');
        put('src/entry.js', 'export const value = 1;');
        return createBuilder({
            root,
            configFile: false,
            logLevel: 'silent',
            builder,
            plugins: [graphqlOperationsPlugin(queueOptions), ...plugins],
            environments: { client: {}, ssr: { build: { ssr: input } } },
            build: { write: false, rollupOptions: { input } },
        });
    }

    it('lets a later Vite post hook select the only environment to build', async () => {
        vi.mocked(syncSchemaFile).mockResolvedValue(SYNCED);
        const events: string[] = [];
        const vite = await createTestBuilder(undefined, {
            name: 'select-ssr',
            buildApp: {
                order: 'post',
                async handler(builder) {
                    events.push('post');
                    assert.isDefined(builder.environments.ssr);
                    await builder.build(builder.environments.ssr);
                },
            },
            buildStart() {
                events.push(this.environment.name);
            },
        });
        await vite.buildApp();
        expect(events).toEqual(['post', 'ssr']);
        expect(vite.environments.client?.isBuilt).toBe(false);
        expect(syncSchemaFile).toHaveBeenCalledTimes(1);
    });

    it.each(['custom', 'default', 'partial'])('regenerates in a task deferred by a %s build', async (kind) => {
        vi.mocked(syncSchemaFile).mockResolvedValue(SYNCED);
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let deferred: Promise<unknown> | undefined;
        const vite = await createTestBuilder(
            kind === 'custom'
                ? {
                      async buildApp(builder) {
                          assert.isDefined(builder.environments.client);
                          assert.isDefined(builder.environments.ssr);
                          const { client, ssr } = builder.environments;
                          deferred = gate.then(() => builder.build(ssr));
                          await builder.build(client);
                      },
                  }
                : undefined,
            {
                name: 'defer-rebuild',
                buildStart() {
                    if (kind !== 'default' || deferred) return;
                    const { client } = vite.environments;
                    assert.isDefined(client);
                    deferred = gate.then(() => vite.build(client));
                },
                buildApp:
                    kind === 'partial'
                        ? {
                              order: 'post',
                              async handler(builder) {
                                  const { client, ssr } = builder.environments;
                                  assert.isDefined(client);
                                  assert.isDefined(ssr);
                                  deferred = gate.then(() => builder.build(ssr));
                                  await builder.build(client);
                              },
                          }
                        : undefined,
            }
        );
        await vite.buildApp();
        expect(syncSchemaFile).toHaveBeenCalledTimes(1);
        put('src/ops/a.graphql', 'query Deferred { products(ids: []) { id } }');
        release();
        await deferred;
        expect(existsSync(join(root, 'src/generated/in-process/Deferred.ts'))).toBe(true);
        expect(syncSchemaFile).toHaveBeenCalledTimes(2);
    });

    it('discards a successful generation when the first environment later fails', async () => {
        vi.mocked(syncSchemaFile).mockResolvedValue(SYNCED);
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let deferred: Promise<unknown> | undefined;
        const vite = await createTestBuilder(undefined, {
            name: 'fail-client',
            transform() {
                if (this.environment.name !== 'client') return;
                const { ssr } = vite.environments;
                assert.isDefined(ssr);
                deferred = gate.then(() => vite.build(ssr));
                throw new Error('client failed');
            },
        });
        await expect(vite.buildApp()).rejects.toThrow('client failed');
        expect(syncSchemaFile).toHaveBeenCalledTimes(1);
        put('src/ops/a.graphql', 'query Recovered { products(ids: []) { id } }');
        release();
        await deferred;
        expect(existsSync(join(root, 'src/generated/in-process/Recovered.ts'))).toBe(true);
        expect(syncSchemaFile).toHaveBeenCalledTimes(2);
    });

    it.each([undefined, {}])('shares generation in Vite default builds with builder %j', async (builder) => {
        vi.mocked(syncSchemaFile).mockResolvedValue(SYNCED);
        const vite = await createTestBuilder(builder);
        await vite.buildApp();
        const environments = Object.values(vite.environments);
        expect(environments).toHaveLength(2);
        expect(environments.every((env) => env.isBuilt)).toBe(true);
        expect(syncSchemaFile).toHaveBeenCalledTimes(1);

        put('src/ops/a.graphql', 'query Edited { products(ids: []) { id } }');
        assert.isDefined(vite.environments.client);
        await vite.build(vite.environments.client);
        expect(syncSchemaFile).toHaveBeenCalledTimes(2);
        expect(existsSync(join(root, 'src/generated/in-process/Edited.ts'))).toBe(true);
    });

    it('shares generation across build environments and starts fresh for the next build', async () => {
        vi.mocked(syncSchemaFile).mockResolvedValue(SYNCED);
        const { plugin, buildStart } = setup(queueOptions);
        const start = (name: string, watching = false) =>
            buildStart({ environment: { mode: 'build', name, config: { build: { watch: watching } } } });
        expect(plugin.sharedDuringBuild).toBe(true);
        const builder = {
            async buildApp() {
                await Promise.all([start('client'), start('ssr')]);
                await start('worker');
                await start('client', true);
            },
        };
        (plugin.configResolved as Hook)({ root, resolve: { alias: [] }, builder });
        await builder.buildApp();
        expect(syncSchemaFile).toHaveBeenCalledTimes(2);
        put('src/ops/a.graphql', 'query Edited { products(ids: []) { id } }');
        await start('client');
        expect(existsSync(join(root, 'src/generated/in-process/Edited.ts'))).toBe(true);
        expect(syncSchemaFile).toHaveBeenCalledTimes(3);
        await builder.buildApp();
        expect(syncSchemaFile).toHaveBeenCalledTimes(5);
    });

    it('retries generation on a standalone build after an application build fails', async () => {
        vi.mocked(syncSchemaFile).mockRejectedValueOnce(new Error('sync failed')).mockResolvedValue(SYNCED);
        const vite = await createTestBuilder();
        await expect(vite.buildApp()).rejects.toThrow('sync failed');
        assert.isDefined(vite.environments.client);
        await vite.build(vite.environments.client);
        expect(syncSchemaFile).toHaveBeenCalledTimes(2);
    });

    it('retries failed generation inside the same custom Vite build', async () => {
        vi.mocked(syncSchemaFile).mockRejectedValueOnce(new Error('sync failed')).mockResolvedValue(SYNCED);
        const vite = await createTestBuilder({
            async buildApp(builder) {
                const { client, ssr } = builder.environments;
                assert.isDefined(client);
                assert.isDefined(ssr);
                await expect(builder.build(client)).rejects.toThrow('sync failed');
                put('src/ops/a.graphql', 'query Retried { products(ids: []) { id } }');
                await builder.build(client);
                await builder.build(ssr);
            },
        });
        await vite.buildApp();
        expect(existsSync(join(root, 'src/generated/in-process/Retried.ts'))).toBe(true);
        expect(syncSchemaFile).toHaveBeenCalledTimes(2);
    });

    it('respects a custom Vite builder that only builds the client', async () => {
        vi.mocked(syncSchemaFile).mockResolvedValue(SYNCED);
        const vite = await createTestBuilder({
            async buildApp(builder) {
                expect(this).toBe(builder.config.builder);
                assert.isDefined(builder.environments.client);
                await builder.build(builder.environments.client);
            },
        });
        await vite.buildApp();
        expect(vite.environments.client?.isBuilt).toBe(true);
        expect(vite.environments.ssr?.isBuilt).toBe(false);
        expect(syncSchemaFile).toHaveBeenCalledTimes(1);
    });

    it('batches pending edits into one sync after the active run finishes', async () => {
        const deferred = deferSyncs();
        const { configureServer, server, watcher } = setup(queueOptions);
        configureServer(server);

        edit(watcher);
        watcher.emit('change', join(root, 'src/schema.ts'));
        watcher.emit('change', join(root, 'src/schema.ts'));
        edit(watcher);
        await flush();
        expect(syncSchemaFile).toHaveBeenCalledTimes(1);

        deferred[0]?.resolve(SYNCED);
        await vi.waitFor(() => expect(syncSchemaFile).toHaveBeenCalledTimes(2));
        put('src/ops/a.graphql', 'query Pending { products(ids: []) { id } }');
        deferred[1]?.resolve(SYNCED);
        await vi.waitFor(() => expect(existsSync(join(root, 'src/generated/in-process/Pending.ts'))).toBe(true));
        await flush();
        expect(syncSchemaFile).toHaveBeenCalledTimes(2);
    });

    it('reports a failed run to the dev server and still runs the next one', async () => {
        const deferred = deferSyncs();
        const { configureServer, server, watcher, ws } = setup(queueOptions);
        configureServer(server);

        edit(watcher);
        edit(watcher);
        await flush();
        deferred[0]?.reject(new Error('schema module broke'));

        await vi.waitFor(() =>
            expect(ws).toHaveBeenCalledWith({
                type: 'error',
                err: { message: expect.stringContaining('schema module broke'), stack: '' },
            })
        );
        await vi.waitFor(() => expect(syncSchemaFile).toHaveBeenCalledTimes(2));
        deferred[1]?.resolve(SYNCED);
        await vi.waitFor(() => expect(ws).toHaveBeenCalledWith({ type: 'full-reload' }));
    });
});

describe('graphqlOperationsPlugin with generate: false', () => {
    const PAGE = 'src/routes/page.ts';
    const transformOnly = {
        generate: false as const,
        inProcess: { outputDirectory: 'src/generated/in-process', graphqlModule: GQL_MODULE },
    };

    beforeEach(() => {
        put(PAGE, page('query Inline { products(ids: []) { id } }'));
        put('src/generated/in-process/Inline.ts', 'export const InlineDocument = {};\n');
    });

    it('fails with the way out when Codegen has not generated the operation module yet', () => {
        rmSync(join(root, 'src/generated/in-process/Inline.ts'));
        const { transform } = setup(transformOnly);
        const code = readFileSync(join(root, PAGE), 'utf8');
        expect(() => transform(code, join(root, PAGE))).toThrow(
            /^src\/routes\/page\.ts:\d+:\d+: gql\(\): no generated module for the operation "Inline" in src\/generated\/in-process; run graphql-codegen/
        );
    });

    it('does not require generated modules when it generates them itself', () => {
        rmSync(join(root, 'src/generated/in-process/Inline.ts'));
        const { transform } = setup(inlineOptions);
        const code = readFileSync(join(root, PAGE), 'utf8');
        expect(transform(code, join(root, PAGE))?.code).toContain('"../generated/in-process/Inline"');
    });

    it('generates nothing in buildStart and needs neither schema nor manifest', async () => {
        rmSync(join(root, 'src/schema.graphql'));
        const { buildStart } = setup(transformOnly);
        await expect(buildStart({})).resolves.toBeUndefined();
        expect(readdirSync(join(root, 'src/generated/in-process'))).toEqual(['Inline.ts']);
    });

    it('still replaces placeholder calls and skips files outside the sources, in the output and excluded', () => {
        const { transform } = setup({ ...transformOnly, exclude: ['src/routes/skipped'] });
        const code = readFileSync(join(root, PAGE), 'utf8');
        expect(transform(code, join(root, PAGE))?.code).toContain('"../generated/in-process/Inline"');
        expect(transform(code, join(root, 'src/generated/in-process/x.ts'))).toBeNull();
        expect(transform(code, join(root, 'elsewhere/x.ts'))).toBeNull();
        expect(transform(code, join(root, 'src/routes/skipped/x.ts'))).toBeNull();
    });

    it('still generates and transforms when `generate` is true or omitted', async () => {
        const { buildStart } = setup({ ...inlineOptions, generate: true });
        await buildStart({});
        expect(existsSync(join(root, 'src/generated/in-process/Inline.ts'))).toBe(true);
    });

    describe('dev server', () => {
        beforeEach(() => vi.useFakeTimers());
        afterEach(() => vi.useRealTimers());

        it('watches the output directory and reloads once after a burst of generated changes', () => {
            const { configureServer, server, watcher, ws } = setup(transformOnly);
            configureServer(server);
            expect(watcher.add).toHaveBeenCalledWith([join(root, 'src/generated/in-process')]);
            watcher.emit('add', join(root, 'src/generated/in-process/A.ts'));
            watcher.emit('change', join(root, 'src/generated/in-process/gql.ts'));
            watcher.emit('unlink', join(root, 'src/generated/in-process/B.ts'));
            expect(ws).not.toHaveBeenCalled();
            vi.advanceTimersByTime(50);
            expect(ws).toHaveBeenCalledTimes(1);
            expect(ws).toHaveBeenCalledWith({ type: 'full-reload' });
        });

        it('ignores changes outside the output directory and does not regenerate', () => {
            const { configureServer, server, watcher, ws } = setup(transformOnly);
            configureServer(server);
            put('src/ops/b.graphql', 'query B($ids: [String!]!) { products(ids: $ids) { id } }');
            watcher.emit('add', join(root, 'src/ops/b.graphql'));
            vi.advanceTimersByTime(1000);
            expect(ws).not.toHaveBeenCalled();
            expect(readdirSync(join(root, 'src/generated/in-process'))).toEqual(['Inline.ts']);
        });
    });
});

describe('graphqlOperationsPlugin with both trees', () => {
    const PAGE = 'src/routes/page.ts';
    const HTTP_MODULE = '@/generated/http/gql';
    const both = {
        ...options,
        inProcess: { outputDirectory: 'src/generated/in-process', graphqlModule: GQL_MODULE },
        http: { outputDirectory: 'src/generated/http', graphqlModule: HTTP_MODULE },
    };
    const bothPage = `import { gql } from '${GQL_MODULE}';
import { gql as httpGql } from '${HTTP_MODULE}';
export const a = gql('query Inline { products(ids: []) { id } }');
export const b = httpGql('query HttpInline { products(ids: []) { id } }');
`;
    const failing = {
        error: vi.fn((message: string) => {
            throw new Error(message);
        }),
        environment: { mode: 'build' },
    };

    beforeEach(() => {
        put(PAGE, bothPage);
        put(
            'src/schema.graphql',
            `${SDL} directive @defer(if: Boolean = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT`
        );
    });

    it('replaces the calls of each gql module with the document of its own tree', async () => {
        const { buildStart, transform } = setup(both);
        await buildStart(failing);
        expect(transform(bothPage, join(root, PAGE))).toEqual({
            code: `import { HttpInlineDocument } from "../generated/http/HttpInline";
import { InlineDocument } from "../generated/in-process/Inline";
export const a = InlineDocument;
export const b = HttpInlineDocument;
`,
            map: null,
        });
        expect(existsSync(join(root, 'src/generated/in-process/Inline.ts'))).toBe(true);
        expect(existsSync(join(root, 'src/generated/http/HttpInline.ts'))).toBe(true);
    });

    it('reports a problem in the original source position, whatever an earlier module shortened', () => {
        const { transform } = setup(both);
        const code = `import { gql } from '${GQL_MODULE}';
import { gql as httpGql } from '${HTTP_MODULE}';
export const a = gql(
    'query Inline { products(ids: []) { id } }'
);
export const b = httpGql('query { products(ids: []) { id } }');
`;
        expect(() => transform(code, join(root, PAGE))).toThrow(
            /^src\/routes\/page\.ts:6:18: gql\(\): the operation is anonymous/
        );
    });

    it('imports the document of an operation that both trees have under a name of its own', () => {
        const { transform } = setup(both);
        const code = transform(
            `import { gql } from '${GQL_MODULE}';
import { gql as httpGql } from '${HTTP_MODULE}';
export const a = gql('query Same { products(ids: []) { id } }');
export const b = httpGql('query Same { products(ids: []) { id } }');
`,
            join(root, PAGE)
        )?.code;
        expect(code).toContain('import { SameDocument } from "../generated/in-process/Same";');
        expect(code).toContain('import { SameDocument as __sfnext_SameDocument } from "../generated/http/Same";');
        expect(code).toContain('export const a = SameDocument;');
        expect(code).toContain('export const b = __sfnext_SameDocument;');
    });

    it('replaces the calls of every spelling listed for one tree', () => {
        const { transform } = setup({
            ...both,
            http: { outputDirectory: 'src/generated/http', graphqlModule: [HTTP_MODULE, './src/generated/http/gql'] },
        });
        const code = transform(
            `import { gql } from '${HTTP_MODULE}';
import { gql as relative } from '../generated/http/gql';
export const a = gql('query ByAlias { products(ids: []) { id } }');
export const b = relative('query ByPath { products(ids: []) { id } }');
`,
            join(root, PAGE)
        )?.code;
        expect(code).toBe(`import { ByAliasDocument } from "../generated/http/ByAlias";
import { ByPathDocument } from "../generated/http/ByPath";
export const a = ByAliasDocument;
export const b = ByPathDocument;
`);
    });

    it('replaces a call once when one tree lists its module twice', () => {
        const { transform } = setup({
            ...both,
            http: { outputDirectory: 'src/generated/http', graphqlModule: [HTTP_MODULE, HTTP_MODULE] },
        });
        const code = transform(
            `import { gql } from '${HTTP_MODULE}';
export const a = gql('query Once { products(ids: []) { id } }');
`,
            join(root, PAGE)
        )?.code;
        expect(code).toBe(`import { OnceDocument } from "../generated/http/Once";
export const a = OnceDocument;
`);
    });

    it('transforms for the configured trees only', () => {
        const { transform } = setup({ ...both, http: { outputDirectory: 'src/generated/http' } });
        expect(transform(bothPage, join(root, PAGE))?.code).toContain('"../generated/in-process/Inline"');
        expect(transform(bothPage, join(root, PAGE))?.code).toContain(`from '${HTTP_MODULE}'`);
    });

    it('skips files inside either output tree', () => {
        const { transform } = setup(both);
        expect(transform(bothPage, join(root, 'src/generated/http/x.ts'))).toBeNull();
        expect(transform(bothPage, join(root, 'src/generated/in-process/x.ts'))).toBeNull();
    });

    it('logs an operation the in-process tree cannot hold and keeps it in the http tree', async () => {
        put(
            'src/ops/shape.graphql',
            'query Shape { products(ids: []) { id } ... @defer { products(ids: []) { id } } }'
        );
        const warn = vi.spyOn(logger, 'warn');
        const { buildStart } = setup(both);
        await buildStart(failing);
        expect(existsSync(join(root, 'src/generated/in-process/Shape.ts'))).toBe(false);
        expect(existsSync(join(root, 'src/generated/http/Shape.ts'))).toBe(true);
        expect(warn).toHaveBeenCalledWith(
            expect.stringMatching(
                /^GraphQL operations: Shape \(src\/ops\/shape\.graphql\) is not in the in-process output: /
            )
        );
    });

    it('fails the build for an inline call of the in-process module on such an operation', async () => {
        put(
            PAGE,
            `import { gql } from '${GQL_MODULE}';\nexport const a = gql('query Shape { products(ids: []) { id } ... @defer { products(ids: []) { id } } }');\n`
        );
        const { buildStart } = setup(both);
        await expect(buildStart(failing)).rejects.toThrow(/GraphQL operations: .*Shape: /);
    });

    it('regenerates for TypeScript files that use either gql module', async () => {
        const { buildStart, configureServer, server, watcher, ws } = setup(both);
        await buildStart({});
        configureServer(server);
        put(
            'src/other.ts',
            `import { gql } from '${HTTP_MODULE}';\nexport const a = gql('query Other { products(ids: []) { id } }');\n`
        );
        watcher.emit('add', join(root, 'src/other.ts'));
        await vi.waitFor(() => expect(ws).toHaveBeenCalledWith({ type: 'full-reload' }));
        expect(existsSync(join(root, 'src/generated/http/Other.ts'))).toBe(true);
        expect(existsSync(join(root, 'src/generated/in-process/Other.ts'))).toBe(true);
    });

    it('ignores changes inside either output tree', async () => {
        const { buildStart, configureServer, server, watcher, ws } = setup(both);
        await buildStart({});
        configureServer(server);
        put('src/generated/http/x.graphql', 'query X { products(ids: []) { id } }');
        put('src/generated/in-process/y.graphql', 'query Y { products(ids: []) { id } }');
        watcher.emit('change', join(root, 'src/generated/http/x.graphql'));
        watcher.emit('change', join(root, 'src/generated/in-process/y.graphql'));
        await settle();
        expect(ws).not.toHaveBeenCalled();
    });

    describe('with generate: false', () => {
        const transformOnly = {
            generate: false as const,
            inProcess: both.inProcess,
            http: both.http,
        };

        beforeEach(() => {
            put('src/generated/in-process/Inline.ts', 'export const InlineDocument = {};\n');
            put('src/generated/http/HttpInline.ts', 'export const HttpInlineDocument = {};\n');
        });

        it('requires the generated module of each tree', () => {
            rmSync(join(root, 'src/generated/http/HttpInline.ts'));
            const { transform } = setup(transformOnly);
            expect(() => transform(bothPage, join(root, PAGE))).toThrow(
                /no generated module for the operation "HttpInline" in src\/generated\/http; run graphql-codegen/
            );
        });

        it('transforms both modules', () => {
            const { transform } = setup(transformOnly);
            const code = transform(bothPage, join(root, PAGE))?.code;
            expect(code).toContain('"../generated/in-process/Inline"');
            expect(code).toContain('"../generated/http/HttpInline"');
        });

        it('watches both output directories and reloads for changes in either', () => {
            vi.useFakeTimers();
            try {
                const { configureServer, server, watcher, ws } = setup(transformOnly);
                configureServer(server);
                expect(watcher.add).toHaveBeenCalledWith([
                    join(root, 'src/generated/in-process'),
                    join(root, 'src/generated/http'),
                ]);
                watcher.emit('change', join(root, 'src/generated/http/HttpInline.ts'));
                vi.advanceTimersByTime(50);
                watcher.emit('change', join(root, 'src/generated/in-process/Inline.ts'));
                vi.advanceTimersByTime(50);
                expect(ws).toHaveBeenCalledTimes(2);
            } finally {
                vi.useRealTimers();
            }
        });

        it('rejects a configuration without an output block', () => {
            const { configureServer, server } = setup({ generate: false });
            expect(() => configureServer(server)).toThrow('Configure at least one output');
        });
    });
});
