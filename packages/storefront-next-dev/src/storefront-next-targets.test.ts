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
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { PluginOption } from 'vite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fs from 'fs-extra';
import { initVercel } from './runtimes/vercel/init';
import { storefrontNextTargets, type StorefrontNextTargetsConfig } from './storefront-next-targets';

/**
 * Extract `.name` from each plugin entry. The return type is
 * `PluginOption[]` which includes `false | null | undefined | Promise`
 * — on the MRT path every entry is a synchronous Plugin object, so we
 * narrow with a runtime guard and cast cleanly for assertion.
 */
function pluginNames(plugins: PluginOption[]): string[] {
    return plugins
        .filter(
            (p): p is { name: string } =>
                typeof p === 'object' && p !== null && 'name' in p && typeof (p as { name?: unknown }).name === 'string'
        )
        .map((p) => p.name);
}

describe('storefrontNextTargets', () => {
    beforeEach(() => {
        // Ambient runtime selection must not leak in (e.g. tests run on a Vercel build)
        vi.stubEnv('VERCEL', '');
        vi.stubEnv('RUNTIME_TARGET', '');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    // TODO: Refactor these tests to be less fragile by:
    // - Removing most count assertions and checking for specific plugin names instead
    // - Only testing order if plugin order actually matters for functionality
    // - Testing presence/absence of specific plugins rather than exact counts
    // Base plugin count without SCAPI_PROXY_HOST (workspace plugin excluded):
    // baseConfig, extensionGate, i18n, managedRuntimeBundle, fixReactRouterManifestUrls, patchReactRouter,
    // platformEntry, transformTargetPlaceholder, actionHooks, watchConfigFiles,
    // buildMiddlewareRegistry, ssrSourcemapFix, compiledRoutes, eventInstrumentationValidator
    const BASE_PLUGIN_COUNT = 14;

    it('should return an array of targets with default config', () => {
        const targets = storefrontNextTargets();
        expect(Array.isArray(targets)).toBe(true);
        expect(targets.length).toBe(BASE_PLUGIN_COUNT);
        // Every MRT-runtime entry is a real Plugin object (no async/false branches).
        for (const target of targets) {
            expect(target).toBeTypeOf('object');
            expect(target).not.toBeNull();
            expect(target).toHaveProperty('name');
        }
    });

    it('should return an array of targets with empty config', () => {
        const targets = storefrontNextTargets({});
        expect(Array.isArray(targets)).toBe(true);
        expect(targets.length).toBe(BASE_PLUGIN_COUNT);
    });

    it('should include workspace plugin when SCAPI_PROXY_HOST is set', () => {
        process.env.SCAPI_PROXY_HOST = 'https://scw:25010';
        const targets = storefrontNextTargets();
        expect(targets.length).toBe(BASE_PLUGIN_COUNT + 1);
        const targetNames = pluginNames(targets);
        expect(targetNames).toContain('storefront-next-workspace');
        delete process.env.SCAPI_PROXY_HOST;
    });

    it('should not include workspace plugin when SCAPI_PROXY_HOST is not set', () => {
        delete process.env.SCAPI_PROXY_HOST;
        const targets = storefrontNextTargets();
        const targetNames = pluginNames(targets);
        expect(targetNames).not.toContain('storefront-next-workspace');
    });

    it('should not install a fulfillment contributors plugin', () => {
        const targetNames = pluginNames(storefrontNextTargets());

        expect(targetNames).not.toContain('storefront-next:fulfillment-contributors');
    });

    it('should not include readableChunkFileNames when readableChunkNames is false', () => {
        const targets = storefrontNextTargets({ readableChunkNames: false });
        expect(targets.length).toBe(BASE_PLUGIN_COUNT);
        const targetNames = pluginNames(targets);
        expect(targetNames).not.toContain('storefront-next:readable-chunk-file-names');
    });

    it('should include readableChunkFileNames when readableChunkNames is true', () => {
        const targets = storefrontNextTargets({ readableChunkNames: true });
        expect(targets.length).toBe(BASE_PLUGIN_COUNT + 1);
        const targetNames = pluginNames(targets);
        expect(targetNames).toContain('storefront-next:readable-chunk-file-names');
    });

    it('should have all required targets in correct order', () => {
        const targets = storefrontNextTargets({ readableChunkNames: true });
        const targetNames = pluginNames(targets);
        // Drop unrelated indices: the reorder below tracks the new shared/
        // mrt-only/static/event/readable composition. baseConfig and i18n
        // are still first; managed-runtime / RR fixes / platform entry
        // moved into the mrt-only block; ssrSourcemapFix runs at the end
        // of the mrt block; transform / action / watch / middleware sit
        // in the shared block AFTER mrt-only.

        // Check order and presence (workspace plugin excluded without SCAPI_PROXY_HOST)
        expect(targetNames[0]).toBe('storefront-next:base-config');
        expect(targetNames[1]).toBe('storefront-next:extension-gate');
        expect(targetNames[2]).toBe('storefront-next:i18n');
        expect(targetNames[3]).toBe('storefront-next:managed-runtime-bundle');
        expect(targetNames[4]).toBe('storefront-next:fix-react-router-manifest-urls');
        expect(targetNames[5]).toBe('storefront-next:patch-react-router');
        expect(targetNames[6]).toBe('storefront-next:platform-entry');
        expect(targetNames[7]).toBe('storefront-next:transform-target-placeholder');
        expect(targetNames[8]).toBe('storefront-next:action-hooks');
        expect(targetNames[9]).toBe('storefront-next:watch-config-files');
        expect(targetNames[10]).toBe('storefront-next:build-middleware-registry');
        expect(targetNames[11]).toBe('storefront-next:ssr-sourcemap-fix');
        expect(targetNames[12]).toBe('storefront-next:compiled-routes');
        expect(targetNames[13]).toBe('storefrontnext:event-instrumentation-validator');
        expect(targetNames[14]).toBe('storefront-next:readable-chunk-file-names');
    });

    it('should accept StorefrontNextTargetsConfig type with readableChunkNames', () => {
        const config: StorefrontNextTargetsConfig = {
            readableChunkNames: true,
        };
        const targets = storefrontNextTargets(config);
        expect(targets.length).toBe(BASE_PLUGIN_COUNT + 1);
    });

    it('should not include eventInstrumentationValidator when explicitly disabled', () => {
        const targets = storefrontNextTargets({ eventInstrumentationValidator: false });
        expect(targets.length).toBe(BASE_PLUGIN_COUNT - 1);
        const targetNames = pluginNames(targets);
        expect(targetNames).not.toContain('storefrontnext:event-instrumentation-validator');
    });

    it('should include staticRegistry when staticRegistry config is provided', () => {
        const targets = storefrontNextTargets({
            staticRegistry: {
                componentPath: '/path/to/components',
                registryPath: '/path/to/registry',
            },
        });
        expect(targets.length).toBe(BASE_PLUGIN_COUNT + 2);
        const targetNames = pluginNames(targets);
        expect(targetNames).toContain('storefrontnext:static-registry');
        expect(targetNames).toContain('storefrontnext:component-loaders');
    });

    it('should not include staticRegistry when only componentPath is provided', () => {
        const targets = storefrontNextTargets({
            staticRegistry: {
                componentPath: '/path/to/components',
            } as any,
        });
        expect(targets.length).toBe(BASE_PLUGIN_COUNT);
        const targetNames = pluginNames(targets);
        expect(targetNames).not.toContain('storefrontnext:static-registry');
    });

    it('should not include staticRegistry when only registryPath is provided', () => {
        const targets = storefrontNextTargets({
            staticRegistry: {
                registryPath: '/path/to/registry',
            } as any,
        });
        expect(targets.length).toBe(BASE_PLUGIN_COUNT);
        const targetNames = pluginNames(targets);
        expect(targetNames).not.toContain('storefrontnext:static-registry');
    });

    describe('graphql', () => {
        const SCHEMA_MODULE = 'src/graphql/schema/schema-module.server.ts';
        const graphql = (root?: string): NonNullable<StorefrontNextTargetsConfig['graphql']> => ({
            schemaModule: SCHEMA_MODULE,
            options: {
                generate: false,
                sourceDirectory: 'src',
                inProcess: { outputDirectory: 'src/graphql/generated/in-process', graphqlModule: '@/gql' },
            },
            ...(root ? { root } : {}),
        });
        const roots: string[] = [];
        const project = (withSchema: boolean) => {
            const root = mkdtempSync(join(tmpdir(), 'targets-graphql-'));
            roots.push(root);
            if (withSchema) {
                mkdirSync(join(root, 'src/graphql/schema'), { recursive: true });
                writeFileSync(join(root, SCHEMA_MODULE), 'export default undefined;');
            }
            return root;
        };
        afterEach(() => {
            for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
        });
        const resolved = async (plugins: PluginOption[]) =>
            pluginNames((await Promise.all(plugins.map((plugin) => Promise.resolve(plugin)))).flat() as PluginOption[]);

        it('adds the GraphQL operations plugin when the project has the schema module', async () => {
            const targets = storefrontNextTargets({ graphql: graphql(project(true)) });

            expect(targets).toHaveLength(BASE_PLUGIN_COUNT + 1);
            expect(await resolved(targets)).toContain('storefront-next:graphql-operations');
        });

        it('adds no plugin when the project has no schema module', async () => {
            const targets = storefrontNextTargets({ graphql: graphql(project(false)) });

            expect(await resolved(targets)).not.toContain('storefront-next:graphql-operations');
        });

        it('looks for the schema module in the project root of the config when graphql names none', async () => {
            const targets = storefrontNextTargets({ root: project(true), graphql: graphql() });

            expect(await resolved(targets)).toContain('storefront-next:graphql-operations');
        });

        it('adds the plugin on the Cloudflare runtime too', async () => {
            const targets = storefrontNextTargets({
                runtime: 'cloudflare',
                graphql: graphql(project(true)),
            });

            expect(await resolved(targets)).toContain('storefront-next:graphql-operations');
        });
    });

    describe('cloudflare runtime', () => {
        it('omits MRT-only plugins when runtime is cloudflare', () => {
            const targets = storefrontNextTargets({ runtime: 'cloudflare' });
            const names = pluginNames(targets);
            expect(names).not.toContain('storefront-next:managed-runtime-bundle');
            expect(names).not.toContain('storefront-next:patch-react-router');
            expect(names).not.toContain('storefront-next:fix-react-router-manifest-urls');
            expect(names).not.toContain('storefront-next:ssr-sourcemap-fix');
            expect(names).not.toContain('storefront-next-workspace');
        });

        it('includes shared and Cloudflare-specific plugins when runtime is cloudflare', () => {
            const targets = storefrontNextTargets({ runtime: 'cloudflare' });
            const names = pluginNames(targets);
            expect(names).toContain('storefront-next:base-config');
            expect(names).toContain('storefront-next:extension-gate');
            expect(names).toContain('storefront-next:i18n');
            expect(names).toContain('storefront-next:transform-target-placeholder');
            expect(names).toContain('storefront-next:action-hooks');
            expect(names).toContain('sfnext-cloudflare:base-config');
            expect(names).toContain('sfnext-cloudflare:scrub-ssr-manual-chunks');
            // Wraps RR's entry.server with the Cloudflare default — the plugin
            // composes platform features into either the customer's eject
            // or the SDK-shipped Cloudflare default.
            expect(names).toContain('storefront-next:platform-entry');
        });

        it('reads RUNTIME_TARGET env var as fallback', () => {
            process.env.RUNTIME_TARGET = 'cloudflare';
            try {
                const targets = storefrontNextTargets();
                const names = pluginNames(targets);
                expect(names).toContain('sfnext-cloudflare:base-config');
                expect(names).not.toContain('storefront-next:managed-runtime-bundle');
            } finally {
                delete process.env.RUNTIME_TARGET;
            }
        });

        it('throws when the explicit runtime arg conflicts with the RUNTIME_TARGET env var', () => {
            process.env.RUNTIME_TARGET = 'cloudflare';
            try {
                expect(() => storefrontNextTargets({ runtime: 'mrt' })).toThrow(/Conflicting runtime targets/);
            } finally {
                delete process.env.RUNTIME_TARGET;
            }
        });

        it('throws on a set-but-unknown RUNTIME_TARGET', () => {
            process.env.RUNTIME_TARGET = 'edge';
            try {
                expect(() => storefrontNextTargets()).toThrow(/Unknown runtime target "edge"/);
            } finally {
                delete process.env.RUNTIME_TARGET;
            }
        });

        it('defaults to mrt when neither arg nor env is set', () => {
            delete process.env.RUNTIME_TARGET;
            const targets = storefrontNextTargets();
            const names = pluginNames(targets);
            expect(names).toContain('storefront-next:managed-runtime-bundle');
            expect(names).not.toContain('sfnext-cloudflare:base-config');
        });
    });

    /**
     * Plugin-order regression suite. The Cloudflare Vite plugin must be
     * resolved into the "pre" ordering bucket so it runs ahead of
     * `@react-router/dev`'s plugin regardless of where the customer
     * places `storefrontNext()` in their `vite.config.ts` plugin array.
     *
     * Without this guarantee, the canonical template (which puts
     * `reactRouter()` BEFORE `storefrontNext()` because the MRT plugin
     * set reads RR's plugin context) would fail the Cloudflare build with a
     * missing Vite-manifest error.
     *
     * The Cloudflare Vite plugin is gated off under Vitest by `isTestMode()`
     * inside `Cloudflare/vite.ts` so it never actually loads here. To exercise
     * the contract we resolve the load helper directly and verify the
     * `enforce: 'pre'` flag is applied to the wrapped plugin.
     */
    describe('Cloudflare runtime — Cloudflare Vite plugin ordering', () => {
        it('wraps the Cloudflare Vite plugin with enforce: "pre" so it runs before reactRouter()', async () => {
            // Mock the Cloudflare Vite plugin module so the test never touches the
            // real peer dep (which may not be installed in CI). The real
            // the plugin factory returns an *array* of ~15 plugins (the named
            // orchestrator first, then RSC/dev/preview/etc.); our mock
            // mirrors that shape so the wrapper's `enforce: 'pre'` tag
            // lands on the first entry where the assertion looks for it.
            vi.doMock('@cloudflare/vite-plugin', () => ({
                cloudflare: (opts: unknown) => [
                    { name: 'vite-plugin-cloudflare', options: opts },
                    { name: 'vite-plugin-cloudflare:nodejs-compat' },
                ],
            }));

            // Re-import after the mock is registered. `vite-loader` is
            // dynamically importing the spec, so module-level caching of
            // the real plugin doesn't apply.
            const { cloudflarePlugins } = await import('./runtimes/cloudflare/vite');

            // Skip the test-mode gate inside `cloudflarePlugins` by clearing
            // the markers temporarily so the Cloudflare Vite plugin actually
            // gets composed into the returned array. We restore on exit.
            const previousVitest = process.env.VITEST;
            const previousNodeEnv = process.env.NODE_ENV;
            delete process.env.VITEST;
            delete process.env.NODE_ENV;

            // Avoid hitting the Cloudflare config loader's env-var validation by
            // populating the required keys for the duration of the test.
            const required: Record<string, string> = {
                PUBLIC__app__commerce__api__organizationId: 'f_ecom_test_001',
                PUBLIC__app__commerce__api__shortCode: 'test_001',
                PUBLIC__app__commerce__api__clientId: '00000000-0000-0000-0000-000000000000',
                PUBLIC__app__defaultSiteId: 'RefArch',
            };
            const previous: Record<string, string | undefined> = {};
            for (const [k, v] of Object.entries(required)) {
                previous[k] = process.env[k];
                process.env[k] = v;
            }

            try {
                const plugins = cloudflarePlugins({ root: process.cwd(), persistStatePath: false });
                // The Cloudflare Vite plugin entry is an async IIFE that
                // resolves to `Plugin[]` (the real plugin returns ~15
                // sub-plugins; Vite's `asyncFlatten` would unwrap them at
                // runtime). Resolve + flatten so we can assert against the
                // orchestrator entry.
                const awaited = (await Promise.all(plugins.map(async (p) => p))) as unknown[];
                const resolved = awaited.flat(10);
                const cloudflarePlugin = resolved.find((p): p is { name: string; enforce?: string } => {
                    if (typeof p !== 'object' || p === null) return false;
                    const candidate = p as { name?: unknown };
                    return typeof candidate.name === 'string' && candidate.name === 'vite-plugin-cloudflare';
                });
                expect(cloudflarePlugin).toBeDefined();
                expect(cloudflarePlugin?.enforce).toBe('pre');
            } finally {
                if (previousVitest !== undefined) process.env.VITEST = previousVitest;
                if (previousNodeEnv !== undefined) process.env.NODE_ENV = previousNodeEnv;
                for (const [k, v] of Object.entries(previous)) {
                    if (v === undefined) delete process.env[k];
                    else process.env[k] = v;
                }
                vi.doUnmock('@cloudflare/vite-plugin');
                vi.resetModules();
            }
        });

        /**
         * `command` threads from {@link StorefrontNextTargetsConfig} down to
         * `Cloudflare/vite.ts`'s `resolveWorkerConfigMode()`, which picks the
         * `loadWorkerConfig` mode for the Cloudflare Vite plugin's
         * config. `'build'` skips required-env validation entirely;
         * `'serve'` (or omitting `command`, which falls back to the
         * `NODE_ENV` guess) validates and throws when the required
         * `PUBLIC__*` vars are absent. Exercised here with zero
         * required vars set, so the two modes are distinguishable
         * purely by whether the Cloudflare Vite plugin promise resolves
         * or rejects.
         */
        it('threads `command` through to pick build vs. dev mode for the Cloudflare runtime config', async () => {
            vi.doMock('@cloudflare/vite-plugin', () => ({
                cloudflare: (opts: unknown) => [{ name: 'vite-plugin-cloudflare', options: opts }],
            }));

            const previousVitest = process.env.VITEST;
            const previousNodeEnv = process.env.NODE_ENV;
            delete process.env.VITEST;
            delete process.env.NODE_ENV;

            const requiredKeys = [
                'PUBLIC__app__commerce__api__organizationId',
                'PUBLIC__app__commerce__api__shortCode',
                'PUBLIC__app__commerce__api__clientId',
                'PUBLIC__app__defaultSiteId',
            ];
            const previous: Record<string, string | undefined> = {};
            for (const k of requiredKeys) {
                previous[k] = process.env[k];
                delete process.env[k];
            }

            try {
                const buildPlugins = storefrontNextTargets({
                    runtime: 'cloudflare',
                    command: 'build',
                    cloudflare: { persistStatePath: false },
                });
                await expect(Promise.all(buildPlugins.map(async (p) => p))).resolves.toBeDefined();

                const servePlugins = storefrontNextTargets({
                    runtime: 'cloudflare',
                    command: 'serve',
                    cloudflare: { persistStatePath: false },
                });
                await expect(Promise.all(servePlugins.map(async (p) => p))).rejects.toThrow();
            } finally {
                if (previousVitest !== undefined) process.env.VITEST = previousVitest;
                if (previousNodeEnv !== undefined) process.env.NODE_ENV = previousNodeEnv;
                for (const [k, v] of Object.entries(previous)) {
                    if (v === undefined) delete process.env[k];
                    else process.env[k] = v;
                }
                vi.doUnmock('@cloudflare/vite-plugin');
                vi.resetModules();
            }
        });
    });

    describe('Vercel runtime', () => {
        afterEach(() => {
            vi.unstubAllEnvs();
            vi.restoreAllMocks();
        });

        it('keeps the Managed Runtime plugins by default', () => {
            const names = pluginNames(storefrontNextTargets());
            expect(names).toContain('storefront-next:managed-runtime-bundle');
            expect(names).not.toContain('storefront-next:vercel');
        });

        it('fails until `sfnext vercel init` has been run', () => {
            vi.stubEnv('VERCEL', '1');
            const dir = fs.mkdtempSync(join(tmpdir(), 'sfnext-targets-'));
            vi.spyOn(process, 'cwd').mockReturnValue(dir);

            expect(() => storefrontNextTargets()).toThrow(/sfnext vercel init/);
            fs.removeSync(dir);
        });

        it('swaps the Managed Runtime bundle plugins for the Vercel plugin once initialized', () => {
            vi.stubEnv('VERCEL', '1');
            const dir = fs.mkdtempSync(join(tmpdir(), 'sfnext-targets-'));
            initVercel({ projectDirectory: dir });
            vi.spyOn(process, 'cwd').mockReturnValue(dir);

            const names = pluginNames(storefrontNextTargets());
            expect(names).toContain('storefront-next:vercel');
            expect(names).not.toContain('storefront-next:managed-runtime-bundle');
            expect(names).not.toContain('storefront-next:fix-react-router-manifest-urls');
            expect(names).toContain('storefront-next:patch-react-router');
            fs.removeSync(dir);
        });

        it('passes the resolved runtime to the platform entry plugin', () => {
            const loadServerEntry = () => {
                const plugin = storefrontNextTargets().find(
                    (t) => t.name === 'storefront-next:platform-entry'
                ) as unknown as {
                    config: (config: object, env: { mode: string }) => void;
                    configResolved: (config: object) => void;
                    load: (id: string) => string | null;
                };
                const entry = join('/project', 'app', 'entry.server.tsx');
                plugin.config({}, { mode: 'production' });
                plugin.configResolved({
                    __reactRouterPluginContext: {
                        reactRouterConfig: { appDirectory: '/project/app', buildDirectory: '/project/build' },
                        entryServerFilePath: entry,
                        entryClientFilePath: join('/project', 'app', 'entry.client.tsx'),
                    },
                });
                return plugin.load(entry) as string;
            };

            expect(loadServerEntry()).not.toContain('registerRuntime');

            vi.stubEnv('VERCEL', '1');
            const dir = fs.mkdtempSync(join(tmpdir(), 'sfnext-targets-'));
            initVercel({ projectDirectory: dir });
            vi.spyOn(process, 'cwd').mockReturnValue(dir);

            expect(loadServerEntry()).toContain('registerRuntime("vercel");');
            fs.removeSync(dir);
        });
    });
});
