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
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RESOLVER_TYPE_IMPORTS } from '../src/graphql/schema/resolver-mappers';
import { graphqlOperationsConfig } from './graphql-operations';

const root = '/project';
const SCHEMA_MODULE = 'src/graphql/schema/schema-module.server.ts';

afterEach(() => {
    vi.unstubAllEnvs();
});

describe('graphqlOperationsConfig', () => {
    it('points the SDK at the project root and the schema module when generating', () => {
        vi.stubEnv('VITEST', '');

        expect(graphqlOperationsConfig(root)).toMatchObject({
            root,
            extension: 'SFDC_EXT_GRAPHQL_TRANSPORT_HTTP',
            options: { schema: { module: SCHEMA_MODULE } },
        });
    });

    it('points the SDK at the project root and names the schema module under Vitest, where the options have none', () => {
        vi.stubEnv('VITEST', 'true');

        expect(graphqlOperationsConfig(root)).toMatchObject({
            root,
            extension: 'SFDC_EXT_GRAPHQL_TRANSPORT_HTTP',
            schemaModule: SCHEMA_MODULE,
        });
    });

    it('only transforms under Vitest, so a test run never rewrites the committed generated files', () => {
        vi.stubEnv('VITEST', 'true');

        expect(graphqlOperationsConfig(root).options).toEqual({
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

    it('configures generation with the project paths outside Vitest', () => {
        vi.stubEnv('VITEST', '');

        expect(graphqlOperationsConfig(root).options).toEqual({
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

    it('names a schema module that exists in this project', () => {
        expect(existsSync(resolve(import.meta.dirname, '..', SCHEMA_MODULE))).toBe(true);
    });
});
