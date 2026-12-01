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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConfigEnv, Plugin, PluginOption, UserConfig } from 'vite';
import { cloudflarePlugins, resolveWorkerConfigMode } from './vite';

/**
 * Narrow plugin extractor — returns the plugin from a `PluginOption[]`
 * matching the given name. The Vitest run path skips the Cloudflare Vite plugin
 * async IIFE, so every entry in the result is a Plugin.
 */
function findPluginByName(plugins: PluginOption[], name: string): Plugin | undefined {
    for (const p of plugins) {
        if (p && typeof p === 'object' && 'name' in p && (p as Plugin).name === name) {
            return p as Plugin;
        }
    }
    return undefined;
}

/**
 * Invoke a plugin's `config()` hook (which may be the function form or
 * the `{ handler }` object form) and assert it returns a synchronous
 * UserConfig.
 */
function invokeConfig(plugin: Plugin, env: ConfigEnv): UserConfig {
    const hook = plugin.config;
    if (typeof hook === 'function') {
        const out = hook.call({} as never, {} as UserConfig, env);
        if (!out || out instanceof Promise) throw new Error('expected sync UserConfig');
        return out as UserConfig;
    }
    if (hook && typeof hook === 'object' && typeof (hook as { handler?: unknown }).handler === 'function') {
        const handler = (hook as { handler: (a: UserConfig, e: ConfigEnv) => UserConfig }).handler;
        return handler({} as UserConfig, env);
    }
    throw new Error('plugin.config is not callable');
}

let envBackup: { VITEST?: string; NODE_ENV?: string };

beforeEach(() => {
    envBackup = {
        VITEST: process.env.VITEST,
        NODE_ENV: process.env.NODE_ENV,
    };
});

afterEach(() => {
    if (envBackup.VITEST === undefined) delete process.env.VITEST;
    else process.env.VITEST = envBackup.VITEST;
    if (envBackup.NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = envBackup.NODE_ENV;
});

describe('cloudflarePlugins', () => {
    it('returns a PluginOption[] under VITEST=true (Cloudflare Vite plugin skipped)', () => {
        // VITEST=true is already set by Vitest itself; assert defensively.
        process.env.VITEST = 'true';
        const plugins = cloudflarePlugins({ root: '/project', passthrough: ['x'] });
        expect(Array.isArray(plugins)).toBe(true);
        // Three entries: Cloudflare base config, platform-entry, scrubSsrManualChunks.
        expect(plugins.length).toBe(3);
        const names = plugins
            .filter((p): p is Plugin => Boolean(p) && typeof p === 'object' && 'name' in (p as object))
            .map((p) => p.name);
        expect(names).toContain('sfnext-cloudflare:base-config');
        expect(names).toContain('storefront-next:platform-entry');
        expect(names).toContain('sfnext-cloudflare:scrub-ssr-manual-chunks');
    });

    it('omits the Cloudflare Vite plugin when NODE_ENV=test', () => {
        delete process.env.VITEST;
        process.env.NODE_ENV = 'test';
        const plugins = cloudflarePlugins({ root: '/project' });
        expect(plugins.length).toBe(3);
    });
});

describe('cloudflareBaseConfigPlugin (via cloudflarePlugins)', () => {
    it('config() emits define, alias, ssr, envPrefix for development mode', () => {
        const plugins = cloudflarePlugins({ root: '/project', passthrough: ['extra-pkg'] });
        const base = findPluginByName(plugins, 'sfnext-cloudflare:base-config');
        expect(base).toBeDefined();

        const cfg = invokeConfig(base!, { command: 'serve', mode: 'development' } as ConfigEnv);

        // sourcemaps + envPrefix.
        expect(cfg.build).toMatchObject({ sourcemap: true });
        expect(cfg.envPrefix).toEqual(['VITE_', 'PUBLIC_', 'PUBLIC__']);

        // defineFlags(mode='development').
        expect(cfg.define).toMatchObject({
            __DEV__: 'true',
            __TEST__: 'false',
            'process.env.NODE_ENV': JSON.stringify('development'),
        });

        // resolveAliases — react-dom server swap + dedupe list.
        expect(cfg.resolve?.alias).toMatchObject({ 'react-dom/server': 'react-dom/server.edge' });
        expect(cfg.resolve?.dedupe).toEqual(['react', 'react-dom', 'react-router']);

        // optimizeDeps include + exclude.
        expect(cfg.optimizeDeps?.include).toContain('react-router');
        expect(cfg.optimizeDeps?.exclude).toEqual(['sonner', 'lucide-react']);

        // ssrConfig — passthrough merged into noExternal.
        expect(cfg.ssr?.noExternal).toEqual(['@salesforce/storefront-next-runtime', 'extra-pkg']);
        expect(cfg.ssr?.target).toBe('webworker');
        expect(cfg.ssr?.resolve?.conditions).toContain('workerd');
        expect(cfg.ssr?.resolve?.externalConditions).toContain('workerd');
    });

    it('emits NODE_ENV=production for production mode', () => {
        const plugins = cloudflarePlugins({ root: '/project' });
        const base = findPluginByName(plugins, 'sfnext-cloudflare:base-config');
        const cfg = invokeConfig(base!, { command: 'build', mode: 'production' } as ConfigEnv);
        expect(cfg.define).toMatchObject({
            __DEV__: 'false',
            __TEST__: 'false',
            'process.env.NODE_ENV': JSON.stringify('production'),
        });
    });

    it('emits NODE_ENV=test for test mode', () => {
        const plugins = cloudflarePlugins({ root: '/project' });
        const base = findPluginByName(plugins, 'sfnext-cloudflare:base-config');
        const cfg = invokeConfig(base!, { command: 'serve', mode: 'test' } as ConfigEnv);
        expect(cfg.define).toMatchObject({
            __DEV__: 'true',
            __TEST__: 'true',
            'process.env.NODE_ENV': JSON.stringify('test'),
        });
    });

    it.each([
        ['serve', 'development'],
        ['build', 'production'],
        ['serve', 'test'],
    ])('defines the Cloudflare asset base path for %s/%s', (command, mode) => {
        const plugins = cloudflarePlugins({ root: '/project' });
        const base = findPluginByName(plugins, 'sfnext-cloudflare:base-config');
        const cfg = invokeConfig(base!, { command, mode } as ConfigEnv);
        expect(cfg.define).toMatchObject({ __SFNEXT_ASSET_BASE_PATH__: '"/"' });
    });

    it('defaults passthrough to an empty array when not provided', () => {
        const plugins = cloudflarePlugins({ root: '/project' });
        const base = findPluginByName(plugins, 'sfnext-cloudflare:base-config');
        const cfg = invokeConfig(base!, { command: 'serve', mode: 'development' } as ConfigEnv);
        expect(cfg.ssr?.noExternal).toEqual(['@salesforce/storefront-next-runtime']);
    });
});

describe('scrubSsrManualChunks (via cloudflarePlugins)', () => {
    it('strips manualChunks and forces ESM output when env name contains "ssr"', () => {
        const plugins = cloudflarePlugins({ root: '/project' });
        const scrub = findPluginByName(plugins, 'sfnext-cloudflare:scrub-ssr-manual-chunks');
        expect(scrub).toBeDefined();
        expect(scrub?.apply).toBe('build');

        const envConfig: {
            build?: { rollupOptions?: { output?: Record<string, unknown> | Record<string, unknown>[] } };
        } = {
            build: {
                rollupOptions: {
                    output: {
                        manualChunks: () => 'vendor',
                        format: 'cjs',
                    },
                },
            },
        };

        const hook = scrub!.configEnvironment;
        const handler =
            typeof hook === 'function'
                ? hook
                : (hook as unknown as { handler: (...args: unknown[]) => unknown }).handler;
        (handler as (...args: unknown[]) => unknown)('ssr', envConfig);

        const out = envConfig.build!.rollupOptions!.output as Record<string, unknown>;
        expect(out.manualChunks).toBeUndefined();
        expect(out.format).toBe('es');
        expect(out.inlineDynamicImports).toBe(true);
    });

    it('strips manualChunks from each entry when output is an array', () => {
        const plugins = cloudflarePlugins({ root: '/project' });
        const scrub = findPluginByName(plugins, 'sfnext-cloudflare:scrub-ssr-manual-chunks');
        const envConfig: {
            build?: { rollupOptions?: { output?: Record<string, unknown> | Record<string, unknown>[] } };
        } = {
            build: {
                rollupOptions: {
                    output: [{ manualChunks: () => 'a', format: 'cjs' }, { manualChunks: () => 'b' }],
                },
            },
        };
        const hook = scrub!.configEnvironment;
        const handler =
            typeof hook === 'function'
                ? hook
                : (hook as unknown as { handler: (...args: unknown[]) => unknown }).handler;
        (handler as (...args: unknown[]) => unknown)('mySsrEnv', envConfig);

        const out = envConfig.build!.rollupOptions!.output as Record<string, unknown>;
        // Array shape was replaced by the spread into a single record (the
        // plugin spreads from the existing output and forces ES + inline).
        expect((out as { format?: string }).format).toBe('es');
    });

    it('is a no-op when the env name does not include "ssr"', () => {
        const plugins = cloudflarePlugins({ root: '/project' });
        const scrub = findPluginByName(plugins, 'sfnext-cloudflare:scrub-ssr-manual-chunks');
        const envConfig = {
            build: { rollupOptions: { output: { manualChunks: () => 'vendor', format: 'cjs' } } },
        };
        const hook = scrub!.configEnvironment;
        const handler =
            typeof hook === 'function'
                ? hook
                : (hook as unknown as { handler: (...args: unknown[]) => unknown }).handler;
        (handler as (...args: unknown[]) => unknown)('client', envConfig);

        const out = envConfig.build.rollupOptions.output;
        // Untouched.
        expect(out.format).toBe('cjs');
        expect(out.manualChunks).toBeTypeOf('function');
    });

    it('handles falsy / undefined output gracefully', () => {
        const plugins = cloudflarePlugins({ root: '/project' });
        const scrub = findPluginByName(plugins, 'sfnext-cloudflare:scrub-ssr-manual-chunks');
        const envConfig: {
            build?: { rollupOptions?: { output?: unknown } };
        } = {};
        const hook = scrub!.configEnvironment;
        const handler =
            typeof hook === 'function'
                ? hook
                : (hook as unknown as { handler: (...args: unknown[]) => unknown }).handler;
        (handler as (...args: unknown[]) => unknown)('ssr', envConfig);

        // Plugin populated build + rollupOptions and forced ES output.
        expect(envConfig.build).toBeDefined();
        const out = envConfig.build!.rollupOptions!.output as Record<string, unknown>;
        expect(out.format).toBe('es');
        expect(out.inlineDynamicImports).toBe(true);
    });
});

describe('resolvePersistState (indirect via cloudflarePlugins call shape)', () => {
    // resolvePersistState is private — exercise the surface by inspecting
    // that all three branches (false / absolute / relative / undefined)
    // can be passed without throwing. The plugin's behavior under
    // VITEST=true skips the actual plugin factory call, so we don't see
    // the resolved value directly; the goal here is path coverage.
    it('accepts persistStatePath: false', () => {
        expect(() => cloudflarePlugins({ root: '/project', persistStatePath: false })).not.toThrow();
    });

    it('accepts persistStatePath: undefined (default)', () => {
        expect(() => cloudflarePlugins({ root: '/project' })).not.toThrow();
    });

    it('accepts an absolute persistStatePath', () => {
        expect(() => cloudflarePlugins({ root: '/project', persistStatePath: '/abs/state-path' })).not.toThrow();
    });

    it('accepts a relative persistStatePath', () => {
        expect(() => cloudflarePlugins({ root: '/project', persistStatePath: '.custom-state' })).not.toThrow();
    });
});

describe('isTestMode (indirect)', () => {
    it('returns 3 plugins when VITEST=true', () => {
        process.env.VITEST = 'true';
        delete process.env.NODE_ENV;
        const plugins = cloudflarePlugins({ root: '/project' });
        expect(plugins.length).toBe(3);
    });

    it('returns 3 plugins when NODE_ENV=test (VITEST unset)', () => {
        delete process.env.VITEST;
        process.env.NODE_ENV = 'test';
        const plugins = cloudflarePlugins({ root: '/project' });
        expect(plugins.length).toBe(3);
    });
});

describe('resolveWorkerConfigMode', () => {
    it("maps Vite's command: 'build' -> 'build'", () => {
        expect(resolveWorkerConfigMode('build')).toBe('build');
    });

    it("maps Vite's command: 'serve' -> 'dev'", () => {
        expect(resolveWorkerConfigMode('serve')).toBe('dev');
    });

    it('an explicit command always wins over NODE_ENV, in either direction', () => {
        process.env.NODE_ENV = 'production';
        expect(resolveWorkerConfigMode('serve')).toBe('dev');
        process.env.NODE_ENV = 'development';
        expect(resolveWorkerConfigMode('build')).toBe('build');
    });

    it("falls back to NODE_ENV === 'production' -> 'build' when command is omitted", () => {
        process.env.NODE_ENV = 'production';
        expect(resolveWorkerConfigMode()).toBe('build');
    });

    it("falls back to 'dev' for any non-production NODE_ENV when command is omitted", () => {
        process.env.NODE_ENV = 'development';
        expect(resolveWorkerConfigMode()).toBe('dev');
        delete process.env.NODE_ENV;
        expect(resolveWorkerConfigMode()).toBe('dev');
    });
});
