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
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @sfdc-extension-line SFDC_EXT_GRAPHQL_SCHEMA
import { RESOLVER_TYPE_IMPORTS } from '../src/graphql/schema/resolver-mappers';
import { graphqlOperationsConfig } from './graphql-operations';

const SCHEMA_MODULE = 'src/graphql/schema/schema-module.server.ts';
const IN_PROCESS = {
    outputDirectory: 'src/graphql/generated/in-process',
    graphqlModule: '@/graphql/generated/in-process/gql',
};
const EXCLUDE = ['src/graphql/__fixtures__'];

/** A project root: with `withSchemaModule` the schema module exists, otherwise only the SDL file could. */
const roots: string[] = [];
function projectRoot(withSchemaModule: boolean): string {
    const root = mkdtempSync(join(tmpdir(), 'graphql-operations-'));
    roots.push(root);
    if (withSchemaModule) {
        mkdirSync(resolve(root, 'src/graphql/schema'), { recursive: true });
        writeFileSync(resolve(root, SCHEMA_MODULE), '');
    }
    return root;
}

afterEach(() => {
    vi.unstubAllEnvs();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('graphqlOperationsConfig without a schema module', () => {
    it('validates against the SDL file and generates the in-process tree only', () => {
        vi.stubEnv('VITEST', '');
        const root = projectRoot(false);

        expect(graphqlOperationsConfig(root)).toEqual({
            root,
            options: {
                schema: 'src/graphql/generated/schema.graphql',
                sourceDirectory: 'src',
                exclude: EXCLUDE,
                inProcess: IN_PROCESS,
            },
        });
    });

    it('only transforms under Vitest and names the SDL file as the schema source', () => {
        vi.stubEnv('VITEST', 'true');
        const root = projectRoot(false);

        expect(graphqlOperationsConfig(root)).toEqual({
            root,
            schemaModule: 'src/graphql/generated/schema.graphql',
            options: { generate: false, sourceDirectory: 'src', exclude: EXCLUDE, inProcess: IN_PROCESS },
        });
    });
});

// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_SCHEMA
describe('graphqlOperationsConfig with the schema module', () => {
    const root = resolve(import.meta.dirname, '..');

    it('names a schema module that exists in this project', () => {
        vi.stubEnv('VITEST', '');

        expect(graphqlOperationsConfig(root)).toMatchObject({
            root,
            extension: 'SFDC_EXT_GRAPHQL_SCHEMA',
            options: { schema: { module: SCHEMA_MODULE } },
        });
    });

    it('only transforms under Vitest, so a test run never rewrites the committed generated files', () => {
        vi.stubEnv('VITEST', 'true');

        expect(graphqlOperationsConfig(root)).toMatchObject({
            root,
            extension: 'SFDC_EXT_GRAPHQL_SCHEMA',
            schemaModule: SCHEMA_MODULE,
            options: { generate: false, sourceDirectory: 'src', exclude: EXCLUDE, inProcess: IN_PROCESS },
        });
    });

    it('configures generation with the project paths outside Vitest', () => {
        vi.stubEnv('VITEST', '');

        expect(graphqlOperationsConfig(root).options).toMatchObject({
            schema: { module: SCHEMA_MODULE, file: 'src/graphql/generated/schema.graphql' },
            sourceDirectory: 'src',
            exclude: EXCLUDE,
            inProcess: IN_PROCESS,
            resolverTypes: { file: 'src/graphql/generated/resolver-types.ts', ...RESOLVER_TYPE_IMPORTS },
            effectTypes: {
                file: 'src/graphql/generated/effect-types.ts',
                handlers: { module: 'src/graphql/execute/effects.server.ts', export: 'effectHandlers' },
            },
        });
    });

    // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    it('adds the HTTP tree and the persisted-operations manifest', () => {
        vi.stubEnv('VITEST', '');
        const http = { outputDirectory: 'src/graphql/generated/http', graphqlModule: '@/graphql/generated/http/gql' };

        expect(graphqlOperationsConfig(root).options).toMatchObject({
            http: { ...http, manifest: 'src/graphql/generated/persisted-operations.json' },
        });
    });

    it('transforms the HTTP tree under Vitest without a manifest', () => {
        vi.stubEnv('VITEST', 'true');

        expect(graphqlOperationsConfig(root).options).toMatchObject({
            http: { outputDirectory: 'src/graphql/generated/http', graphqlModule: '@/graphql/generated/http/gql' },
        });
    });
    // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
});
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_SCHEMA
