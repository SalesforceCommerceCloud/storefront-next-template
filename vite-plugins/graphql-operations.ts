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
// @sfdc-extension-line SFDC_EXT_GRAPHQL_SCHEMA
import { existsSync } from 'node:fs';
// @sfdc-extension-line SFDC_EXT_GRAPHQL_SCHEMA
import { resolve } from 'node:path';
import type { StorefrontNextGraphqlConfig } from '@salesforce/storefront-next-dev';
// @sfdc-extension-line SFDC_EXT_GRAPHQL_SCHEMA
import { RESOLVER_TYPE_IMPORTS } from '../src/graphql/schema/resolver-mappers';

/**
 * SDL file the operations are validated against. In a project with the schema (extension `SFDC_EXT_GRAPHQL_SCHEMA`)
 * it is printed from the schema module; in a project without it (for example a storefront that calls a separate
 * BFF project through `execute`) it is the copy of the BFF project's file.
 */
const SCHEMA = 'src/graphql/generated/schema.graphql';

/** Output of the in-process tree, which `execute()` consumes. */
const IN_PROCESS = {
    outputDirectory: 'src/graphql/generated/in-process',
    graphqlModule: '@/graphql/generated/in-process/gql',
};

/** Documents under this directory are test inputs, not operations of the project. */
const EXCLUDE = ['src/graphql/__fixtures__'];

// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_SCHEMA
/** Key of the extension in `src/extensions/config.json`; while it is disabled the SDK adds no GraphQL plugin. */
const EXTENSION = 'SFDC_EXT_GRAPHQL_SCHEMA';

/** Module that exports the executable schema; its presence marks the schema as installed. */
const SCHEMA_MODULE = 'src/graphql/schema/schema-module.server.ts';

/** The types of the resolver maps: `Resolvers<GraphqlContext>` and the argument types of every field. */
const RESOLVER_TYPES = 'src/graphql/generated/resolver-types.ts';

/** The effects an operation can cause, generated from the object of effect handlers that applies them. */
const EFFECT_TYPES = {
    file: 'src/graphql/generated/effect-types.ts',
    handlers: { module: 'src/graphql/execute/effects.server.ts', export: 'effectHandlers' },
};

// @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
const HTTP = { outputDirectory: 'src/graphql/generated/http', graphqlModule: '@/graphql/generated/http/gql' };

// @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
const PERSISTED_MANIFEST = 'src/graphql/generated/persisted-operations.json';

/** Generation from the schema module: also prints `SCHEMA` and the resolver types. */
function engineConfig(root: string): StorefrontNextGraphqlConfig {
    // A test run reads the committed output as it is: generating at start-up would hide a stale file from the tests
    // that check it. `pnpm graphql:check` and the build own generation.
    if (process.env.VITEST) {
        return {
            root,
            extension: EXTENSION,
            schemaModule: SCHEMA_MODULE,
            options: {
                generate: false,
                sourceDirectory: 'src',
                exclude: EXCLUDE,
                inProcess: IN_PROCESS,
                // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
                http: HTTP,
            },
        };
    }
    return {
        root,
        extension: EXTENSION,
        options: {
            schema: { module: SCHEMA_MODULE, file: SCHEMA },
            sourceDirectory: 'src',
            exclude: EXCLUDE,
            inProcess: IN_PROCESS,
            // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
            http: { ...HTTP, manifest: PERSISTED_MANIFEST },
            resolverTypes: { file: RESOLVER_TYPES, ...RESOLVER_TYPE_IMPORTS },
            effectTypes: EFFECT_TYPES,
        },
    };
}
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_SCHEMA

/**
 * Generation from the SDL file alone: the in-process tree only, nothing is printed or synced. It names no extension
 * on purpose: a storefront that calls a separate BFF project has no registry entry for the schema, and the SDL file
 * is the only switch.
 */
function sdlConfig(root: string): StorefrontNextGraphqlConfig {
    if (process.env.VITEST) {
        return {
            root,
            schemaModule: SCHEMA,
            options: { generate: false, sourceDirectory: 'src', exclude: EXCLUDE, inProcess: IN_PROCESS },
        };
    }
    return { root, options: { schema: SCHEMA, sourceDirectory: 'src', exclude: EXCLUDE, inProcess: IN_PROCESS } };
}

/**
 * Where the GraphQL operations tooling reads and writes in this project. The SDK's `storefrontNext({ graphql })`
 * runs the tooling: it generates typed operations from the `.graphql` / `.gql` documents and the inline `gql('…')`
 * calls under `src/` (for example `src/graphql/operations/`), validated against the schema. Each `gql('…')` call is
 * replaced at build time by the generated `<Name>Document` of the tree its `gql` module belongs to. In `sfnext dev`
 * the output is regenerated and the page reloads when the schema, an operation document or a file with inline
 * operations changes.
 *
 * Output (commit it; review changes like any other source):
 * - `src/graphql/generated/in-process/<Name>.ts`: `<Name>Query` / `<Name>Mutation`, `<Name>QueryVariables` /
 *   `<Name>MutationVariables` and `<Name>Document` for `execute()`. `@defer` is typed as `Deferred`, `@stream` as
 *   `Streamed`. An operation the executor cannot run has no module here.
 * - `src/graphql/generated/in-process/gql.ts`: the `gql` / `graphql` placeholder, typed with one overload per inline
 *   operation.
 *
 * With the schema module (extension `SFDC_EXT_GRAPHQL_SCHEMA`) the tooling also writes
 * `src/graphql/generated/schema.graphql` (the schema printed as SDL) and `src/graphql/generated/resolver-types.ts`
 * (`Resolvers<GraphqlContext>` and the argument types of every field, for typing resolvers) and `src/graphql/generated/effect-types.ts`
 * (`GraphqlEffects`, generated from the effect handlers). With the HTTP transport
 * (extension `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP`) it writes `src/graphql/generated/http/<Name>.ts` (the same names
 * typed for a regular GraphQL client, plus `<Name>Fetch` / `<Name>Id` / `<Name>Persisted`), its `gql.ts` and
 * `src/graphql/generated/persisted-operations.json` (ID, name and document of every operation).
 *
 * Without the schema module the tooling validates against `src/graphql/generated/schema.graphql` as it is. Without
 * that file the SDK adds no plugin, so a project without GraphQL builds unchanged.
 *
 * Environment variables:
 * - `VITEST` (optional, set by Vitest): when set, the plugin only transforms inline operations and generates nothing.
 *
 * @param root Project root that holds `src/`.
 */
export function graphqlOperationsConfig(root: string): StorefrontNextGraphqlConfig {
    // @sfdc-extension-line SFDC_EXT_GRAPHQL_SCHEMA
    if (existsSync(resolve(root, SCHEMA_MODULE))) return engineConfig(root);
    return sdlConfig(root);
}
