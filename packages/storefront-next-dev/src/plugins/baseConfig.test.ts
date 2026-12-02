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
import { join } from 'node:path';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import type { UserConfig, ConfigEnv, Plugin } from 'vite';
import { baseConfigPlugin } from './baseConfig';

const { mockCreateRequire, mockResolveDependency } = vi.hoisted(() => ({
    mockCreateRequire: vi.fn(),
    mockResolveDependency: vi.fn(),
}));

vi.mock('node:module', () => ({ createRequire: mockCreateRequire }));

const clientPeers = ['i18next', 'react-i18next', 'i18next-browser-languagedetector'];

function invokeConfigHook(plugin: Plugin, inputConfig: UserConfig = {}): UserConfig {
    const configHook = plugin.config;
    if (typeof configHook !== 'function') {
        throw new Error('baseConfigPlugin().config is expected to be a function');
    }
    const environment: ConfigEnv = { command: 'serve', mode: 'development' };
    const result = configHook.call({} as never, inputConfig, environment);
    if (!result || result instanceof Promise) {
        throw new Error('baseConfigPlugin().config is expected to return a config object synchronously');
    }
    return result as UserConfig;
}

describe('baseConfigPlugin', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockCreateRequire.mockReturnValue({ resolve: mockResolveDependency });
        mockResolveDependency.mockImplementation((name: string) => `/installed/${name}.js`);
    });

    it('returns a plugin with the expected name', () => {
        const plugin = baseConfigPlugin();
        expect(plugin.name).toBe('storefront-next:base-config');
    });

    it('dedupes React and React Router to prevent duplicate instances', () => {
        const config = invokeConfigHook(baseConfigPlugin());
        expect(config.resolve?.dedupe).toEqual(['react', 'react-dom', 'react-router']);
    });

    it('pre-bundles React Router entries via optimizeDeps.include', () => {
        const config = invokeConfigHook(baseConfigPlugin());
        expect(config.optimizeDeps?.include).toEqual(
            expect.arrayContaining(['react-router', 'react-router/internal/react-server-client'])
        );
    });

    it('pre-bundles the React-importing runtime SDK entry points to prevent a late re-optimize that loads a second React instance', () => {
        const config = invokeConfigHook(baseConfigPlugin());
        // These subpaths import React (useContext/createContext). If Vite discovers
        // them lazily at request time it re-optimizes and reloads, transiently
        // creating a duplicate React → "Invalid hook call". Including them up front
        // keeps a single first-pass optimization with one shared React.
        expect(config.optimizeDeps?.include).toEqual(
            expect.arrayContaining([
                '@salesforce/storefront-next-runtime/config',
                '@salesforce/storefront-next-runtime/security/react',
                '@salesforce/storefront-next-runtime/site-context',
                '@salesforce/storefront-next-runtime/design/react/core',
                '@salesforce/storefront-next-runtime/routing/app-wrapper',
                '@salesforce/storefront-next-runtime/i18n/client',
                // Transitive i18n deps reached through the SDK entry points — must be
                // pre-bundled too, or they trigger the same late re-optimize + reload.
                'i18next-browser-languagedetector',
                'remix-i18next/middleware',
            ])
        );
    });

    it('forces the SDK through Vite SSR transform via ssr.noExternal to keep module identity stable in dev', () => {
        const config = invokeConfigHook(baseConfigPlugin());
        expect(config.ssr?.noExternal).toEqual(['@salesforce/storefront-next-runtime']);
    });

    it('omits optional i18n prebundles when their peers are not installed', () => {
        mockResolveDependency.mockImplementation(() => {
            throw Object.assign(new Error('Missing optional peer'), { code: 'MODULE_NOT_FOUND' });
        });

        const config = invokeConfigHook(baseConfigPlugin());

        for (const name of [
            '@salesforce/storefront-next-runtime/i18n/client',
            'i18next-browser-languagedetector',
            'remix-i18next/middleware',
        ]) {
            expect(config.optimizeDeps?.include).not.toContain(name);
        }
        expect(config.optimizeDeps?.include).toContain('react-router');
    });

    it.each([
        ...clientPeers,
        'remix-i18next/middleware',
    ])('prebundles only supported i18n entries when %s is missing', (missingPeer) => {
        mockResolveDependency.mockImplementation((name: string) => {
            if (name === missingPeer) {
                throw Object.assign(new Error('Missing optional dependency'), {
                    code: 'MODULE_NOT_FOUND',
                });
            }
            return `/installed/${name}.js`;
        });

        const config = invokeConfigHook(baseConfigPlugin());
        const include = config.optimizeDeps?.include ?? [];
        const hasClient = missingPeer === 'remix-i18next/middleware';
        const hasDetector = missingPeer !== 'i18next-browser-languagedetector';
        const hasMiddleware = !['i18next', 'remix-i18next/middleware'].includes(missingPeer);

        expect(include.includes('@salesforce/storefront-next-runtime/i18n/client')).toBe(hasClient);
        expect(include.includes('i18next-browser-languagedetector')).toBe(hasDetector);
        expect(include.includes('remix-i18next/middleware')).toBe(hasMiddleware);
    });

    it('resolves installed i18n peers from an ancestor of a nested project root', async () => {
        const native = await vi.importActual<typeof import('node:module')>('node:module');
        mockCreateRequire.mockImplementation(native.createRequire);
        const project = mkdtempSync(join(tmpdir(), 'sfnext-base-config-'));
        try {
            const root = join(project, 'src/minimal');
            mkdirSync(root, { recursive: true });
            for (const name of [...clientPeers, 'remix-i18next']) {
                const dependency = join(project, 'node_modules', name);
                mkdirSync(dependency, { recursive: true });
                writeFileSync(join(dependency, 'index.js'), '');
                writeFileSync(join(dependency, 'middleware.js'), '');
            }

            const config = invokeConfigHook(baseConfigPlugin(), { root });

            expect(config.optimizeDeps?.include).toEqual(
                expect.arrayContaining([
                    '@salesforce/storefront-next-runtime/i18n/client',
                    'i18next-browser-languagedetector',
                    'remix-i18next/middleware',
                ])
            );
            expect(mockCreateRequire).toHaveBeenCalled();
        } finally {
            rmSync(project, { recursive: true, force: true });
        }
    });

    it('propagates resolution errors other than a missing optional dependency', () => {
        const error = Object.assign(new Error('Invalid package exports'), {
            code: 'ERR_INVALID_PACKAGE_CONFIG',
        });
        mockResolveDependency.mockImplementation(() => {
            throw error;
        });

        expect(() => invokeConfigHook(baseConfigPlugin())).toThrow(error);
    });
});
