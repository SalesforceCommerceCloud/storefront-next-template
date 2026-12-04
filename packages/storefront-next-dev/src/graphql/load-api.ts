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
import {
    GRAPHQL_OPERATIONS_PLUGIN_NAME,
    GRAPHQL_RESOLVE_ONLY_ENV,
    type GraphqlOperationsApi,
} from '../plugins/graphqlOperations';

/**
 * Resolves the Vite config of a project and returns the `api` of its generating `graphqlOperations` plugin, so
 * `sfnext graphql generate` runs exactly what the build runs, with the project's aliases and options.
 *
 * The config is resolved in `production` mode: generation does not depend on the mode, and development-only
 * preflights of a config (for example one that demands API credentials) must not block it. Plugins run their `config`
 * and `configResolved` hooks, nothing else, and `buildStart` generation stays off (`GRAPHQL_RESOLVE_ONLY_ENV`).
 * @param projectDirectory - Directory of the `vite.config` file.
 * @returns The plugin api, or `undefined` when the config has no generating graphql operations plugin.
 * @throws {Error} When the Vite config cannot be loaded, or the plugin's api lacks `generate()` or `check()`.
 */
export async function loadGraphqlOperationsApi(projectDirectory: string): Promise<GraphqlOperationsApi | undefined> {
    // Loaded on demand: Vite needs esbuild, which must not load wherever this module is merely imported.
    const { resolveConfig } = await import('vite');
    // Plugins that start a child Vite server during `configResolved` would run `buildStart` and generate.
    process.env[GRAPHQL_RESOLVE_ONLY_ENV] = '1';
    let config: Awaited<ReturnType<typeof resolveConfig>>;
    try {
        config = await resolveConfig({ root: projectDirectory, logLevel: 'silent', mode: 'production' }, 'build');
    } finally {
        delete process.env[GRAPHQL_RESOLVE_ONLY_ENV];
    }
    const api = config.plugins.find((plugin) => plugin.name === GRAPHQL_OPERATIONS_PLUGIN_NAME)?.api;
    if (!api) return undefined;
    if (!isGraphqlOperationsApi(api)) {
        throw new Error(
            `The ${GRAPHQL_OPERATIONS_PLUGIN_NAME} plugin of ${projectDirectory} exposes an api without generate() and check().`
        );
    }
    return api;
}

/** `plugin.api` is untyped in Vite, so the shape that `sfnext graphql generate` calls is checked, not assumed. */
function isGraphqlOperationsApi(api: unknown): api is GraphqlOperationsApi {
    const { generate, check } = api as Partial<Record<keyof GraphqlOperationsApi, unknown>>;
    return typeof generate === 'function' && typeof check === 'function';
}
