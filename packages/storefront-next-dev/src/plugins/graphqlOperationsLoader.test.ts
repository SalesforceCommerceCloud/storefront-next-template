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
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../logger';
import type { GraphqlOperationsPluginOptions } from './graphqlOperations';
import { GRAPHQL_RESOLVE_ONLY_ENV, loadGraphqlOperationsPlugin } from './graphqlOperationsLoader';

const SCHEMA_MODULE = 'src/graphql/schema/schema-module.server.ts';
const options: GraphqlOperationsPluginOptions = {
    generate: false,
    sourceDirectory: 'src',
    inProcess: { outputDirectory: 'out', graphqlModule: '@/gql' },
};
const plugin = { name: 'storefront-next:graphql-operations' };

const roots: string[] = [];
const project = (withSchema: boolean) => {
    const root = mkdtempSync(join(tmpdir(), 'graphql-loader-'));
    roots.push(root);
    if (withSchema) {
        mkdirSync(join(root, 'src/graphql/schema'), { recursive: true });
        writeFileSync(join(root, SCHEMA_MODULE), 'export default undefined;');
    }
    return root;
};
const notFound = (message: string) => Object.assign(new Error(message), { code: 'ERR_MODULE_NOT_FOUND' });

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('loadGraphqlOperationsPlugin', () => {
    beforeEach(() => {
        vi.stubEnv('VITEST', '');
    });

    it('returns no plugin and does not load the GraphQL entry when the schema module is absent', async () => {
        const load = vi.fn();

        await expect(
            loadGraphqlOperationsPlugin(project(false), { schemaModule: SCHEMA_MODULE, options }, load)
        ).resolves.toBeNull();
        expect(load).not.toHaveBeenCalled();
    });

    describe('with an extension key', () => {
        const registry = (root: string, entry: Record<string, unknown>) => {
            mkdirSync(join(root, 'src/extensions'), { recursive: true });
            writeFileSync(
                join(root, 'src/extensions/config.json'),
                JSON.stringify({ extensions: { SFDC_EXT_GRAPHQL: { folder: 'graphql', ...entry } } })
            );
            return root;
        };
        const config = { schemaModule: SCHEMA_MODULE, options, extension: 'SFDC_EXT_GRAPHQL' };

        it('returns no plugin and does not load the GraphQL entry when the extension is disabled', async () => {
            const load = vi.fn();
            const root = registry(project(true), { enabled: false });

            await expect(loadGraphqlOperationsPlugin(root, config, load)).resolves.toBeNull();
            expect(load).not.toHaveBeenCalled();
        });

        it('still creates the plugin of a disabled extension while a tool only resolves the config', async () => {
            const load = vi.fn().mockResolvedValue({ graphqlOperationsPlugin: () => plugin });
            const root = registry(project(true), { defaultOn: false });
            vi.stubEnv(GRAPHQL_RESOLVE_ONLY_ENV, '1');

            await expect(loadGraphqlOperationsPlugin(root, config, load)).resolves.toBe(plugin);
        });

        it('treats an extension that is off by default and not enabled as disabled', async () => {
            const load = vi.fn();
            const root = registry(project(true), { defaultOn: false });

            await expect(loadGraphqlOperationsPlugin(root, config, load)).resolves.toBeNull();
            expect(load).not.toHaveBeenCalled();
        });

        it('creates the plugin when the extension is enabled', async () => {
            const load = vi.fn().mockResolvedValue({ graphqlOperationsPlugin: () => plugin });
            const root = registry(project(true), { defaultOn: false, enabled: true });

            await expect(loadGraphqlOperationsPlugin(root, config, load)).resolves.toBe(plugin);
        });

        it('creates the plugin when the project has no registry or the registry does not list the extension', async () => {
            const load = vi.fn().mockResolvedValue({ graphqlOperationsPlugin: () => plugin });

            await expect(loadGraphqlOperationsPlugin(project(true), config, load)).resolves.toBe(plugin);

            const root = project(true);
            mkdirSync(join(root, 'src/extensions'), { recursive: true });
            writeFileSync(join(root, 'src/extensions/config.json'), JSON.stringify({ extensions: {} }));
            await expect(loadGraphqlOperationsPlugin(root, config, load)).resolves.toBe(plugin);
        });
    });

    describe('without schemaModule', () => {
        const CUSTOM_MODULE = 'lib/custom-schema.ts';
        const generating: GraphqlOperationsPluginOptions = {
            sourceDirectory: 'src',
            schema: { module: CUSTOM_MODULE, file: 'out/schema.graphql' },
            inProcess: { outputDirectory: 'out', graphqlModule: '@/gql' },
        };
        const projectWith = (...files: string[]) => {
            const root = project(false);
            for (const file of files) {
                mkdirSync(dirname(join(root, file)), { recursive: true });
                writeFileSync(join(root, file), 'export default undefined;');
            }
            return root;
        };
        const load = () => Promise.resolve({ graphqlOperationsPlugin: vi.fn(() => plugin) } as never);

        it('takes the schema module from the options, not from the conventional path', async () => {
            await expect(
                loadGraphqlOperationsPlugin(projectWith(CUSTOM_MODULE), { options: generating }, load)
            ).resolves.toBe(plugin);
            await expect(
                loadGraphqlOperationsPlugin(projectWith(SCHEMA_MODULE), { options: generating }, load)
            ).resolves.toBeNull();
        });

        it('lets an explicit schemaModule win over the one in the options', async () => {
            const root = projectWith(CUSTOM_MODULE);

            await expect(
                loadGraphqlOperationsPlugin(root, { schemaModule: SCHEMA_MODULE, options: generating }, load)
            ).resolves.toBeNull();
        });

        it('throws for transform-only options, which name no schema source', async () => {
            const loader = vi.fn();

            await expect(loadGraphqlOperationsPlugin(project(true), { options }, loader)).rejects.toThrow(
                'name the schema module with `schemaModule`'
            );
            expect(loader).not.toHaveBeenCalled();
        });

        describe('with a schema that is an SDL file', () => {
            const SDL = 'src/graphql/contract.graphql';
            const sdl: GraphqlOperationsPluginOptions = { ...generating, schema: SDL };

            it('creates the plugin when the SDL file exists', async () => {
                await expect(loadGraphqlOperationsPlugin(projectWith(SDL), { options: sdl }, load)).resolves.toBe(
                    plugin
                );
            });

            it('returns no plugin and does not load the entry when the SDL file is absent', async () => {
                const loader = vi.fn();

                await expect(
                    loadGraphqlOperationsPlugin(projectWith(SCHEMA_MODULE), { options: sdl }, loader)
                ).resolves.toBeNull();
                expect(loader).not.toHaveBeenCalled();
            });
        });
    });

    it('creates the plugin from the loaded entry with the given options', async () => {
        const graphqlOperationsPlugin = vi.fn(() => plugin);

        const result = await loadGraphqlOperationsPlugin(project(true), { schemaModule: SCHEMA_MODULE, options }, () =>
            Promise.resolve({ graphqlOperationsPlugin } as never)
        );

        expect(result).toBe(plugin);
        expect(graphqlOperationsPlugin).toHaveBeenCalledWith(options);
    });

    it.each([
        ['graphql', "Cannot find package 'graphql' imported from /app/dist/graphql-abc.js"],
        [
            '@graphql-codegen/visitor-plugin-common',
            "Cannot find package '@graphql-codegen/visitor-plugin-common' imported from /app/dist/graphql-abc.js",
        ],
        ['graphql (CommonJS)', "Cannot find module 'graphql'\nRequire stack:\n- /app/dist/graphql-abc.js"],
    ])('returns no plugin and logs a warning when %s is not installed', async (_name, message) => {
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        const code = message.startsWith('Cannot find module') ? 'MODULE_NOT_FOUND' : 'ERR_MODULE_NOT_FOUND';
        const load = vi.fn().mockRejectedValue(Object.assign(new Error(message), { code }));

        await expect(
            loadGraphqlOperationsPlugin(project(true), { schemaModule: SCHEMA_MODULE, options }, load)
        ).resolves.toBeNull();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('skipping GraphQL codegen'));
    });

    it('rethrows a module missing inside the SDK instead of skipping codegen', async () => {
        const error = notFound("Cannot find package 'typescript' imported from /app/dist/graphql-abc.js");
        const load = vi.fn().mockRejectedValue(error);

        await expect(
            loadGraphqlOperationsPlugin(project(true), { schemaModule: SCHEMA_MODULE, options }, load)
        ).rejects.toBe(error);
    });

    it.each([
        ['has another code', 'ERR_PACKAGE_PATH_NOT_EXPORTED'],
        ['has no code', undefined],
    ])("rethrows an error that names a peer but %s, as it is not the peer's absence", async (_name, code) => {
        const error = Object.assign(new Error("Cannot find package 'graphql' imported from /app/dist/graphql-abc.js"), {
            code,
        });
        const load = vi.fn().mockRejectedValue(error);

        await expect(
            loadGraphqlOperationsPlugin(project(true), { schemaModule: SCHEMA_MODULE, options }, load)
        ).rejects.toBe(error);
    });

    it('rethrows a not-found error that names no package', async () => {
        const error = notFound('something unrelated');
        const load = vi.fn().mockRejectedValue(error);

        await expect(
            loadGraphqlOperationsPlugin(project(true), { schemaModule: SCHEMA_MODULE, options }, load)
        ).rejects.toBe(error);
    });

    it('rethrows any other load failure', async () => {
        const load = vi.fn().mockRejectedValue(new Error('boom'));

        await expect(
            loadGraphqlOperationsPlugin(project(true), { schemaModule: SCHEMA_MODULE, options }, load)
        ).rejects.toThrow('boom');
    });

    it('rethrows a rejection that is not an error object', async () => {
        const load = vi.fn().mockRejectedValue('nope');

        await expect(
            loadGraphqlOperationsPlugin(project(true), { schemaModule: SCHEMA_MODULE, options }, load)
        ).rejects.toBe('nope');
    });

    it('loads the real GraphQL entry by default', async () => {
        const result = await loadGraphqlOperationsPlugin(project(true), {
            schemaModule: SCHEMA_MODULE,
            options,
        });

        expect(result?.name).toBe('storefront-next:graphql-operations');
    });
});
