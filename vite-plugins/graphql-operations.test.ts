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
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESOLVER_TYPE_IMPORTS } from '../src/graphql/schema/resolver-mappers';
import { graphqlOperations } from './graphql-operations';

const roots: string[] = [];
const project = (withSchema: boolean) => {
    const root = mkdtempSync(join(tmpdir(), 'graphql-operations-'));
    roots.push(root);
    if (withSchema) {
        mkdirSync(join(root, 'src/graphql/schema'), { recursive: true });
        writeFileSync(join(root, 'src/graphql/schema/schema-module.server.ts'), 'export default undefined;');
    }
    return root;
};
const plugin = { name: 'storefront-next:graphql-operations' };

beforeEach(() => {
    // These tests run under Vitest, which the plugin reads as "do not generate"; a project build does not set it.
    vi.stubEnv('VITEST', '');
});

afterEach(() => {
    vi.unstubAllEnvs();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('graphqlOperations', () => {
    it('returns no plugin and does not load the SDK entry when the schema module is absent', async () => {
        const load = vi.fn();

        await expect(graphqlOperations(project(false), load)).resolves.toBeNull();
        expect(load).not.toHaveBeenCalled();
    });

    it('returns no plugin and logs a notice when the graphql package cannot be resolved', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        const load = vi.fn().mockRejectedValue(
            Object.assign(new Error("Cannot find package 'graphql' imported from /app/dist/graphql.js"), {
                code: 'ERR_MODULE_NOT_FOUND',
            })
        );

        await expect(graphqlOperations(project(true), load)).resolves.toBeNull();
        expect(info).toHaveBeenCalledTimes(1);
        info.mockRestore();
    });

    it('returns no plugin when the visitor package the SDK entry imports is not installed', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        const load = vi
            .fn()
            .mockRejectedValue(
                Object.assign(
                    new Error(
                        "Cannot find package '@graphql-codegen/visitor-plugin-common' imported from /n/storefront-next-dev/dist/graphql.js"
                    ),
                    { code: 'ERR_MODULE_NOT_FOUND' }
                )
            );

        await expect(graphqlOperations(project(true), load)).resolves.toBeNull();
        expect(info).toHaveBeenCalledWith(expect.stringContaining('@graphql-codegen/visitor-plugin-common'));
        info.mockRestore();
    });

    it('returns no plugin when the SDK entry is not exported', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        const load = vi
            .fn()
            .mockRejectedValue(
                Object.assign(
                    new Error(
                        'Package subpath \'./graphql\' is not defined by "exports" in /n/storefront-next-dev/package.json'
                    ),
                    { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }
                )
            );

        await expect(graphqlOperations(project(true), load)).resolves.toBeNull();
        info.mockRestore();
    });

    it('rethrows a module missing inside the SDK instead of skipping codegen', async () => {
        const error = Object.assign(
            new Error("Cannot find package 'typescript' imported from /n/storefront-next-dev/dist/graphql.js"),
            { code: 'ERR_MODULE_NOT_FOUND' }
        );
        const load = vi.fn().mockRejectedValue(error);

        await expect(graphqlOperations(project(true), load)).rejects.toBe(error);
    });

    it('rethrows any other load failure', async () => {
        const load = vi.fn().mockRejectedValue(new Error('boom'));

        await expect(graphqlOperations(project(true), load)).rejects.toThrow('boom');
    });

    it('only transforms under Vitest, so a test run never rewrites the committed generated files', async () => {
        vi.stubEnv('VITEST', 'true');
        const graphqlOperationsPlugin = vi.fn(() => plugin);

        await graphqlOperations(project(true), () => Promise.resolve({ graphqlOperationsPlugin } as never));

        expect(graphqlOperationsPlugin).toHaveBeenCalledWith({
            generate: false,
            sourceDirectory: 'src',
            exclude: ['src/graphql/__fixtures__'],
            inProcess: {
                outputDirectory: 'src/graphql/generated/in-process',
                graphqlModule: '@/graphql/generated/in-process/gql',
            },
            http: { outputDirectory: 'src/graphql/generated/http', graphqlModule: '@/graphql/generated/http/gql' },
        });
    });

    it('configures the SDK plugin with the project paths when the feature is present', async () => {
        const graphqlOperationsPlugin = vi.fn(() => plugin);

        const result = await graphqlOperations(project(true), () =>
            Promise.resolve({ graphqlOperationsPlugin } as never)
        );

        expect(result).toBe(plugin);
        expect(graphqlOperationsPlugin).toHaveBeenCalledWith({
            schema: {
                module: 'src/graphql/schema/schema-module.server.ts',
                file: 'src/graphql/generated/schema.graphql',
            },
            sourceDirectory: 'src',
            exclude: ['src/graphql/__fixtures__'],
            inProcess: {
                outputDirectory: 'src/graphql/generated/in-process',
                graphqlModule: '@/graphql/generated/in-process/gql',
            },
            http: {
                outputDirectory: 'src/graphql/generated/http',
                graphqlModule: '@/graphql/generated/http/gql',
                manifest: 'src/graphql/generated/persisted-operations.json',
            },
            resolverTypes: { file: 'src/graphql/generated/resolver-types.ts', ...RESOLVER_TYPE_IMPORTS },
        });
    });

    it('loads the real SDK entry for this project', async () => {
        const projectRoot = resolve(import.meta.dirname, '..');

        expect((await graphqlOperations(projectRoot))?.name).toBe('storefront-next:graphql-operations');
    });
});
