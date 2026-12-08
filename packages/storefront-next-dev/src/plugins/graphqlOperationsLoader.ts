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
import type { Plugin } from 'vite';
import { logger } from '../logger';
import type { GraphqlOperationsPluginOptions } from './graphqlOperations';

/** The part of the `./graphql` entry the loader uses. */
type GraphqlEntry = { graphqlOperationsPlugin: (options: GraphqlOperationsPluginOptions) => Plugin };

/** How a project wires the GraphQL operations plugin into `storefrontNextTargets({ graphql })`. */
export interface StorefrontNextGraphqlConfig {
    /**
     * Module that exports the executable schema, relative to the project root. Its presence marks the GraphQL feature
     * as installed: without it there is no plugin. Defaults to `options.schema.module`; options without a schema
     * (transform-only) must name it.
     */
    schemaModule?: string;
    /** Options of the plugin, as `graphqlOperationsPlugin` takes them. */
    options: GraphqlOperationsPluginOptions;
    /** Project root that holds `src/`. Defaults to the `root` of `storefrontNextTargets`. */
    root?: string;
}

/**
 * Packages the `./graphql` entry imports when it loads. They are optional peers, so a project that does not use GraphQL
 * need not install them. The other peers load only when the generator needs them and report their own absence.
 */
const ENTRY_PEERS = new Set(['graphql', '@graphql-codegen/visitor-plugin-common']);

/** Whether the failure is one of the entry's optional peers being absent. */
function isPeerMissing(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    const { code, message } = error as NodeJS.ErrnoException;
    if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') return false;
    const specifier = /(?:package|module) '([^']+)'/.exec(message)?.[1];
    return specifier !== undefined && ENTRY_PEERS.has(specifier);
}

/** The schema module that marks the feature as installed: the configured one, else the one the options generate from. */
function schemaModuleOf({ schemaModule, options }: Pick<StorefrontNextGraphqlConfig, 'schemaModule' | 'options'>) {
    if (schemaModule) return schemaModule;
    const schema = 'schema' in options ? options.schema : undefined;
    if (typeof schema === 'object') return schema.module;
    throw new Error(
        'graphql: name the schema module with `schemaModule`; the options have no `schema.module` to take it from.'
    );
}

/**
 * Creates the GraphQL operations plugin, or `null` when the project does not use GraphQL: the schema module does not
 * exist, or `graphql` or `@graphql-codegen/visitor-plugin-common` is not installed (a warning is logged). The entry
 * is loaded on demand, so a project without the feature never loads the `graphql` package. Any other load failure,
 * such as a module missing inside the SDK, is rethrown.
 *
 * @param root - Project root that holds `src/`.
 * @param config - The project's wiring of the plugin.
 * @param load - Loader of the `./graphql` entry; overridable for tests.
 * @throws {Error} When `config` names no schema module.
 */
export async function loadGraphqlOperationsPlugin(
    root: string,
    config: Pick<StorefrontNextGraphqlConfig, 'schemaModule' | 'options'>,
    load: () => Promise<GraphqlEntry> = () => import('../graphql/index')
): Promise<Plugin | null> {
    if (!existsSync(resolve(root, schemaModuleOf(config)))) return null;
    try {
        return (await load()).graphqlOperationsPlugin(config.options);
    } catch (error) {
        if (!isPeerMissing(error)) throw error;
        // A warning, not info: it must reach a production build log, where info is suppressed.
        logger.warn(
            '[graphql-operations] graphql or @graphql-codegen/visitor-plugin-common is not installed; skipping GraphQL codegen.'
        );
        return null;
    }
}
