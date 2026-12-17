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
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { RouteConfigEntry } from '@react-router/dev/routes';
import type { BaseConfig } from '../config/schema';

// Mock @react-router/fs-routes
vi.mock('@react-router/fs-routes', () => ({
    flatRoutes: vi.fn(),
}));

// Mock the app directory React Router hands to route config files
const app = vi.hoisted(() => ({ directory: undefined as string | undefined }));
vi.mock('@react-router/dev/routes', () => ({
    getAppDirectory: () => app.directory ?? `${process.cwd()}/src`,
}));

// Mock fs/promises
vi.mock('node:fs/promises', () => ({
    default: {
        readdir: vi.fn(() => Promise.reject(new Error('ENOENT'))),
        access: vi.fn(() => Promise.reject(new Error('ENOENT'))),
        readFile: vi.fn(() => Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))),
    },
}));

// Mock jiti — loads an extension's route-config.ts
const jitiImport = vi.hoisted(() => vi.fn());
vi.mock('jiti', () => ({ createJiti: () => ({ import: jitiImport }) }));

// Mock loadConfig — returns empty config by default (no URL customisation)
vi.mock('../config/load-config', () => ({
    loadConfig: vi.fn().mockResolvedValue({} as BaseConfig),
}));

import { extensionRoutes, flatRoutes } from './flat-routes';
import { flatRoutes as _flatRoutes } from '@react-router/fs-routes';
import { loadConfig } from '../config/load-config';
import fs from 'node:fs/promises';
import path from 'node:path';

const mockFlatRoutes = vi.mocked(_flatRoutes);
const mockLoadConfig = vi.mocked(loadConfig);

// Helpers to build test route entries
function layoutRoute(id: string, file: string, children: RouteConfigEntry[]): RouteConfigEntry {
    return { id, file, children } as RouteConfigEntry;
}

function indexRoute(id: string, file: string): RouteConfigEntry {
    return { id, file, index: true } as RouteConfigEntry;
}

function route(id: string, file: string, routePath: string): RouteConfigEntry {
    return { id, file, path: routePath } as RouteConfigEntry;
}

function findRoute(routes: RouteConfigEntry[], id: string): RouteConfigEntry | undefined {
    for (const entry of routes) {
        if (entry.id === id) return entry;
        const match = entry.children ? findRoute(entry.children, id) : undefined;
        if (match) return match;
    }
    return undefined;
}

describe('flatRoutes', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    beforeEach(() => {
        vi.clearAllMocks();
        // Under Vitest the registry reader reads every extension as enabled; these tests need the real states.
        vi.stubEnv('VITEST', '');
        // Default: no URL config
        mockLoadConfig.mockResolvedValue({} as BaseConfig);
        // Default: no VERTICAL env override (some tests below set it explicitly)
        delete process.env.VERTICAL;
        app.directory = undefined;
        // Default: no extensions directory and nothing accessible
        vi.mocked(fs.readdir).mockRejectedValue(new Error('ENOENT'));
        vi.mocked(fs.access).mockRejectedValue(new Error('ENOENT'));
    });

    it('resolves the extension routes relative to the app directory of React Router', async () => {
        mockFlatRoutes.mockResolvedValue([]);
        app.directory = path.resolve('src', 'verticals', 'minimal');
        vi.mocked(fs.readdir).mockResolvedValue(['my-ext'] as any);
        vi.mocked(fs.access).mockImplementation((p) =>
            String(p) === path.join('.', 'src', 'extensions', 'my-ext', 'routes')
                ? Promise.resolve()
                : Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
        );

        await flatRoutes();

        expect(mockFlatRoutes).toHaveBeenNthCalledWith(2, {
            ignoredRouteFiles: ['../../extensions/my-ext/routes/**/*.test.{ts,tsx}'],
            rootDirectory: '../../extensions/my-ext/routes',
        });
    });

    it('should return routes as-is when no options are provided', async () => {
        const baseRoutes: RouteConfigEntry[] = [
            layoutRoute('routes/_app', 'routes/_app.tsx', [indexRoute('routes/_app._index', 'routes/_app._index.tsx')]),
        ];
        mockFlatRoutes.mockResolvedValue(baseRoutes);

        const result = await flatRoutes();

        expect(result).toBe(baseRoutes);
        expect(mockFlatRoutes).toHaveBeenCalledWith({
            ignoredRouteFiles: ['**/*.test.{ts,tsx}'],
            rootDirectory: undefined,
        });
    });

    it('should pass rootDirectory to _flatRoutes', async () => {
        const baseRoutes: RouteConfigEntry[] = [];
        mockFlatRoutes.mockResolvedValue(baseRoutes);

        await flatRoutes({ rootDirectory: 'custom/routes' });

        expect(mockFlatRoutes).toHaveBeenCalledWith({
            ignoredRouteFiles: ['**/*.test.{ts,tsx}'],
            rootDirectory: 'custom/routes',
        });
    });

    it('should merge extension routes when extensions directory exists', async () => {
        const baseRoutes: RouteConfigEntry[] = [
            layoutRoute('routes/_app', 'routes/_app.tsx', [indexRoute('routes/_app._index', 'routes/_app._index.tsx')]),
        ];
        const extensionTree: RouteConfigEntry[] = [layoutRoute('routes/_app', 'routes/_app.tsx', [])];

        mockFlatRoutes.mockResolvedValueOnce(baseRoutes).mockResolvedValueOnce(extensionTree);

        vi.mocked(fs.readdir).mockResolvedValue(['my-ext'] as any);
        vi.mocked(fs.access).mockImplementation((p) => {
            if (String(p) === path.join('.', 'src', 'extensions', 'my-ext', 'routes')) return Promise.resolve();
            return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
        });

        const result = await flatRoutes();

        expect(mockFlatRoutes).toHaveBeenCalledTimes(2);
        expect(mockFlatRoutes).toHaveBeenCalledWith({
            ignoredRouteFiles: ['**/*.test.{ts,tsx}'],
            rootDirectory: 'extensions/my-ext/routes',
        });
        expect(result).toBe(baseRoutes);
    });

    describe('disabled extensions', () => {
        const registryFile = path.join('.', 'src', 'extensions', 'config.json');
        const withRegistry = (registry: unknown) => {
            mockFlatRoutes.mockResolvedValue([]);
            vi.mocked(fs.readdir).mockResolvedValue(['on', 'off', 'defaults-off', 'mine'] as any);
            vi.mocked(fs.access).mockImplementation((p) =>
                /extensions[\\/][^\\/]+[\\/]routes$/.test(String(p))
                    ? Promise.resolve()
                    : Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
            );
            vi.mocked(fs.readFile).mockImplementation((p) =>
                String(p) === registryFile
                    ? Promise.resolve(JSON.stringify(registry))
                    : Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
            );
        };
        const mergedFolders = () => mockFlatRoutes.mock.calls.slice(1).map(([options]) => options?.rootDirectory);

        it('contributes no routes of an extension that is off, by enabled or by defaultOn', async () => {
            withRegistry({
                extensions: {
                    ON: { folder: 'on' },
                    OFF: { folder: 'off', enabled: false },
                    DEFAULTS_OFF: { folder: 'defaults-off', defaultOn: false },
                },
            });

            await flatRoutes();

            expect(mergedFolders()).toEqual(['extensions/mine/routes', 'extensions/on/routes']);
        });

        it('lets enabled turn on an extension whose defaultOn is false', async () => {
            withRegistry({ extensions: { X: { folder: 'defaults-off', defaultOn: false, enabled: true } } });

            await flatRoutes();

            expect(mergedFolders()).toContain('extensions/defaults-off/routes');
        });
    });

    describe('extension route-config.ts', () => {
        const routesDir = path.join('.', 'src', 'extensions', 'my-ext', 'routes');
        const configFile = path.resolve('src', 'extensions', 'my-ext', 'route-config.ts');

        const withExtension = (hasConfig: boolean) => {
            mockFlatRoutes.mockResolvedValue([]);
            vi.mocked(fs.readdir).mockResolvedValue(['my-ext'] as any);
            vi.mocked(fs.access).mockImplementation((p) => {
                if (String(p) === routesDir || (hasConfig && String(p) === configFile)) return Promise.resolve();
                return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
            });
        };

        it('adds the ignored route files of the extension to its own routes only', async () => {
            withExtension(true);
            jitiImport.mockResolvedValue({ default: { ignoredRouteFiles: ['**/api.hidden.ts'] } });

            await flatRoutes();

            expect(jitiImport).toHaveBeenCalledWith(configFile);
            expect(mockFlatRoutes).toHaveBeenNthCalledWith(1, {
                ignoredRouteFiles: ['**/*.test.{ts,tsx}'],
                rootDirectory: undefined,
            });
            expect(mockFlatRoutes).toHaveBeenNthCalledWith(2, {
                ignoredRouteFiles: ['**/*.test.{ts,tsx}', 'extensions/my-ext/routes/**/api.hidden.ts'],
                rootDirectory: 'extensions/my-ext/routes',
            });
        });

        it('anchors a plain file name of the extension at its routes directory inside the app directory', async () => {
            withExtension(true);
            jitiImport.mockResolvedValue({ default: { ignoredRouteFiles: ['api.hidden.ts'] } });

            await flatRoutes();

            expect(mockFlatRoutes).toHaveBeenNthCalledWith(2, {
                ignoredRouteFiles: ['**/*.test.{ts,tsx}', 'extensions/my-ext/routes/api.hidden.ts'],
                rootDirectory: 'extensions/my-ext/routes',
            });
        });

        it('does not carry the ignored route files of one extension over to the next', async () => {
            mockFlatRoutes.mockResolvedValue([]);
            vi.mocked(fs.readdir).mockResolvedValue(['my-ext', 'other-ext'] as any);
            vi.mocked(fs.access).mockImplementation((p) =>
                String(p) === routesDir || String(p) === path.join('.', 'src', 'extensions', 'other-ext', 'routes')
                    ? Promise.resolve()
                    : String(p) === configFile
                      ? Promise.resolve()
                      : Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
            );
            jitiImport.mockResolvedValue({ default: { ignoredRouteFiles: ['**/api.hidden.ts'] } });

            await flatRoutes();

            expect(mockFlatRoutes).toHaveBeenNthCalledWith(3, {
                ignoredRouteFiles: ['**/*.test.{ts,tsx}'],
                rootDirectory: 'extensions/other-ext/routes',
            });
        });

        it.each(['ENOENT', 'ENOTDIR'])('skips an extension folder whose routes path fails with %s', async (code) => {
            mockFlatRoutes.mockResolvedValue([]);
            vi.mocked(fs.readdir).mockResolvedValue(['README.md'] as any);
            vi.mocked(fs.access).mockRejectedValue(Object.assign(new Error(code), { code }));

            await flatRoutes();

            expect(mockFlatRoutes).toHaveBeenCalledOnce();
        });

        it.each(['EACCES', 'ELOOP'])('throws when the routes directory of an extension fails with %s', async (code) => {
            mockFlatRoutes.mockResolvedValue([]);
            vi.mocked(fs.readdir).mockResolvedValue(['my-ext'] as any);
            vi.mocked(fs.access).mockRejectedValue(Object.assign(new Error(`${code}: my-ext/routes`), { code }));

            await expect(flatRoutes()).rejects.toThrow(`${code}: my-ext/routes`);
        });

        it('accepts a config without ignored route files', async () => {
            withExtension(true);
            jitiImport.mockResolvedValue({ default: {} });

            await flatRoutes();

            expect(mockFlatRoutes).toHaveBeenNthCalledWith(2, {
                ignoredRouteFiles: ['**/*.test.{ts,tsx}'],
                rootDirectory: 'extensions/my-ext/routes',
            });
        });

        it('accepts a config module that has no default export', async () => {
            withExtension(true);
            jitiImport.mockResolvedValue({ ignoredRouteFiles: ['**/api.hidden.ts'] });

            await flatRoutes();

            expect(mockFlatRoutes).toHaveBeenNthCalledWith(2, {
                ignoredRouteFiles: ['**/*.test.{ts,tsx}', 'extensions/my-ext/routes/**/api.hidden.ts'],
                rootDirectory: 'extensions/my-ext/routes',
            });
        });

        it('does not load anything for an extension without a route-config.ts', async () => {
            withExtension(false);

            await flatRoutes();

            expect(jitiImport).not.toHaveBeenCalled();
        });

        it('fails with the file name when the route-config.ts cannot be loaded', async () => {
            withExtension(true);
            jitiImport.mockRejectedValue(new Error('boom'));

            await expect(flatRoutes()).rejects.toThrow(/Failed to load .*route-config\.ts\.\nboom/);
        });

        it('fails instead of ignoring the config when the route-config.ts cannot be accessed', async () => {
            withExtension(true);
            const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
            vi.mocked(fs.access).mockImplementation((p) =>
                String(p) === routesDir ? Promise.resolve() : Promise.reject(denied)
            );

            await expect(flatRoutes()).rejects.toThrow('EACCES');
            expect(jitiImport).not.toHaveBeenCalled();
        });

        it.each([
            ['an array default export', ['**/api.hidden.ts']],
            ['a non-object default export', 'nope'],
            ['an ignoredRouteFiles that is not an array', { ignoredRouteFiles: '**/api.hidden.ts' }],
            ['an ignoredRouteFiles with a non-string entry', { ignoredRouteFiles: ['**/api.hidden.ts', 1] }],
        ])('fails with the file name for %s', async (_name, exported) => {
            withExtension(true);
            jitiImport.mockResolvedValue({ default: exported });

            await expect(flatRoutes()).rejects.toThrow(/Invalid .*route-config\.ts.*ignoredRouteFiles/s);
        });

        it('reports a thrown non-error value', async () => {
            withExtension(true);
            jitiImport.mockRejectedValue('boom');

            await expect(flatRoutes()).rejects.toThrow(/route-config\.ts\.\nboom/);
        });
    });

    it('should apply URL config with default wrapperFile', async () => {
        const baseRoutes: RouteConfigEntry[] = [
            layoutRoute('routes/_app', 'routes/_app.tsx', [indexRoute('routes/_app._index', 'routes/_app._index.tsx')]),
        ];
        mockFlatRoutes.mockResolvedValue(baseRoutes);
        mockLoadConfig.mockResolvedValue({
            metadata: { projectName: 'Test', projectSlug: 'test' },
            app: {
                commerce: { api: { clientId: '', organizationId: '', siteId: '', shortCode: '' }, sites: [] },
                defaultSiteId: '',
                url: {
                    prefix: '/:siteId/:localeId',
                    excludeRoutes: [],
                },
            },
        } as BaseConfig);

        vi.mocked(fs.access).mockImplementation((p) => {
            if (String(p) === path.join('.', 'src', 'app-wrapper.tsx')) return Promise.resolve();
            return Promise.reject(new Error('ENOENT'));
        });

        const result = await flatRoutes();

        const wrapper = result.find((r) => r.id === 'site-context-wrapper');
        expect(wrapper).toBeDefined();
        expect(wrapper?.path).toBe(':siteId/:localeId');
        expect(wrapper?.file).toBe('app-wrapper.tsx');
    });

    it('should register SEO aliases before applying the site and locale wrapper', async () => {
        const baseRoutes: RouteConfigEntry[] = [
            layoutRoute('routes/_app', 'routes/_app.tsx', [
                indexRoute('routes/_app._index', 'routes/_app._index.tsx'),
                route('routes/_app.p.$', 'routes/_app.p.$.tsx', 'p/*'),
                route('routes/_app.c.$', 'routes/_app.c.$.tsx', 'c/*'),
                route('routes/_app.cms.$', 'routes/_app.cms.$.tsx', 'cms/*'),
            ]),
        ];
        mockFlatRoutes.mockResolvedValue(baseRoutes);
        mockLoadConfig.mockResolvedValue({
            metadata: { projectName: 'Test', projectSlug: 'test' },
            app: {
                commerce: { api: { clientId: '', organizationId: '', siteId: '', shortCode: '' }, sites: [] },
                defaultSiteId: '',
                url: {
                    prefix: '/:siteId/:localeId',
                    excludeRoutes: [],
                    seoRoutes: {
                        RefArchGlobal: {
                            product: { prefix: 'p' },
                            category: { prefix: 'c', mode: 'id-suffix' },
                            content: { prefix: 'cms' },
                        },
                    },
                },
            },
        } as BaseConfig);

        vi.mocked(fs.access).mockImplementation((p) => {
            if (String(p) === path.join('.', 'src', 'app-wrapper.tsx')) return Promise.resolve();
            return Promise.reject(new Error('ENOENT'));
        });

        const result = await flatRoutes();

        const siteWrapper = findRoute(result, 'site-context-wrapper');
        const product = findRoute(result, 'routes/_app.p.$');
        const category = findRoute(result, 'routes/_app.c.$');
        const content = findRoute(result, 'routes/_app.cms.$');
        expect(siteWrapper?.path).toBe(':siteId/:localeId');
        expect(product?.path).toBeUndefined();
        expect(product?.children?.[0]).toMatchObject({ path: 'p/*', file: 'app-wrapper.tsx' });
        expect(category?.path).toBeUndefined();
        expect(category?.children?.[0]).toMatchObject({ path: 'c/*', file: 'app-wrapper.tsx' });
        expect(content?.path).toBeUndefined();
        expect(content?.children?.[0]).toMatchObject({ path: 'cms/*', file: 'app-wrapper.tsx' });
        expect(mockLoadConfig).toHaveBeenCalledOnce();
    });

    it('should register SEO aliases from a custom route directory', async () => {
        const rootDirectory = 'custom/routes';
        const productRouteId = `${rootDirectory}/_app.p.$`;
        const categoryRouteId = `${rootDirectory}/_app.c.$`;
        const contentRouteId = `${rootDirectory}/_app.cms.$`;
        mockFlatRoutes.mockResolvedValue([
            layoutRoute(`${rootDirectory}/_app`, `${rootDirectory}/_app.tsx`, [
                route(productRouteId, `${rootDirectory}/_app.p.$.tsx`, 'p/*'),
                route(categoryRouteId, `${rootDirectory}/_app.c.$.tsx`, 'c/*'),
                route(contentRouteId, `${rootDirectory}/_app.cms.$.tsx`, 'cms/*'),
            ]),
        ]);
        mockLoadConfig.mockResolvedValue({
            metadata: { projectName: 'Test', projectSlug: 'test' },
            app: {
                commerce: { api: { clientId: '', organizationId: '', siteId: '', shortCode: '' }, sites: [] },
                defaultSiteId: '',
                url: {
                    seoRoutes: {
                        RefArchGlobal: {
                            product: { prefix: 'p' },
                            category: { prefix: 'c', mode: 'id-suffix' },
                            content: { prefix: 'cms' },
                        },
                    },
                },
            },
        } as BaseConfig);
        vi.mocked(fs.access).mockImplementation((p) => {
            if (String(p) === path.join('.', 'src', 'app-wrapper.tsx')) return Promise.resolve();
            return Promise.reject(new Error('ENOENT'));
        });

        const result = await flatRoutes({ rootDirectory });

        expect(findRoute(result, productRouteId)?.children?.[0]).toMatchObject({
            path: 'p/*',
            file: 'app-wrapper.tsx',
        });
        expect(findRoute(result, categoryRouteId)?.children?.[0]).toMatchObject({
            path: 'c/*',
            file: 'app-wrapper.tsx',
        });
        expect(findRoute(result, contentRouteId)?.children?.[0]).toMatchObject({
            path: 'cms/*',
            file: 'app-wrapper.tsx',
        });
    });

    it('should require the pass-through wrapper when SEO routes are configured without an outer prefix', async () => {
        mockFlatRoutes.mockResolvedValue([
            layoutRoute('routes/_app', 'routes/_app.tsx', [
                route('routes/_app.p.$', 'routes/_app.p.$.tsx', 'p/*'),
                route('routes/_app.c.$', 'routes/_app.c.$.tsx', 'c/*'),
            ]),
        ]);
        mockLoadConfig.mockResolvedValue({
            metadata: { projectName: 'Test', projectSlug: 'test' },
            app: {
                commerce: { api: { clientId: '', organizationId: '', siteId: '', shortCode: '' }, sites: [] },
                defaultSiteId: '',
                url: {
                    seoRoutes: {
                        RefArchGlobal: {
                            product: { prefix: 'p' },
                            category: { prefix: 'c', mode: 'id-suffix' },
                        },
                    },
                },
            },
        } as BaseConfig);
        vi.mocked(fs.access).mockRejectedValue(new Error('ENOENT'));

        await expect(flatRoutes()).rejects.toThrow(/"src\/app-wrapper\.tsx" does not exist/);
    });

    it('should throw if wrapper file does not exist', async () => {
        mockFlatRoutes.mockResolvedValue([]);
        mockLoadConfig.mockResolvedValue({
            metadata: { projectName: 'Test', projectSlug: 'test' },
            app: {
                commerce: { api: { clientId: '', organizationId: '', siteId: '', shortCode: '' }, sites: [] },
                defaultSiteId: '',
                url: {
                    prefix: '/:siteId/:localeId',
                },
            },
        } as BaseConfig);

        vi.mocked(fs.access).mockRejectedValue(new Error('ENOENT'));

        await expect(flatRoutes()).rejects.toThrow(/"src\/app-wrapper\.tsx" does not exist/);
    });

    it('should not apply URL config when loadConfig returns empty object', async () => {
        const baseRoutes: RouteConfigEntry[] = [
            layoutRoute('routes/_app', 'routes/_app.tsx', [indexRoute('routes/_app._index', 'routes/_app._index.tsx')]),
        ];
        mockFlatRoutes.mockResolvedValue(baseRoutes);
        mockLoadConfig.mockResolvedValue({} as BaseConfig);

        const result = await flatRoutes();

        // applyUrlConfig returns routes unchanged when no prefix
        expect(result).toBe(baseRoutes);
    });

    it('should call loadConfig to get URL configuration', async () => {
        mockFlatRoutes.mockResolvedValue([]);
        mockLoadConfig.mockResolvedValue({} as BaseConfig);

        await flatRoutes();

        expect(mockLoadConfig).toHaveBeenCalledOnce();
    });

    it('should not scan verticals/ when VERTICAL env var is unset', async () => {
        mockFlatRoutes.mockResolvedValue([]);

        await flatRoutes();

        // Only one call: the base scan. No vertical pass — the discovery
        // function short-circuits before any fs probe when VERTICAL is unset.
        expect(mockFlatRoutes).toHaveBeenCalledTimes(1);
        const accessCalls = vi.mocked(fs.access).mock.calls.map(([p]) => String(p));
        expect(accessCalls.some((p) => p.includes(`src${path.sep}verticals`))).toBe(false);
    });

    it('should merge vertical routes when VERTICAL is set and the directory exists', async () => {
        process.env.VERTICAL = 'cosmetic';
        try {
            const baseRoutes: RouteConfigEntry[] = [
                layoutRoute('routes/_app', 'routes/_app.tsx', [
                    indexRoute('routes/_app._index', 'routes/_app._index.tsx'),
                ]),
            ];
            const verticalRoutes: RouteConfigEntry[] = [
                indexRoute('verticals/cosmetic/routes/_app._index', 'verticals/cosmetic/routes/_app._index.tsx'),
            ];
            mockFlatRoutes.mockResolvedValueOnce(baseRoutes).mockResolvedValueOnce(verticalRoutes);

            vi.mocked(fs.access).mockImplementation((p) => {
                if (String(p) === path.join('.', 'src', 'verticals', 'cosmetic', 'routes')) {
                    return Promise.resolve();
                }
                return Promise.reject(new Error('ENOENT'));
            });

            const result = await flatRoutes();

            expect(mockFlatRoutes).toHaveBeenCalledTimes(2);
            expect(mockFlatRoutes).toHaveBeenCalledWith({
                ignoredRouteFiles: ['**/*.test.{ts,tsx}'],
                rootDirectory: 'verticals/cosmetic/routes',
            });
            // Vertical overrode the matching index route's file
            const appLayout = result.find((r) => r.id === 'routes/_app');
            const idx = appLayout?.children?.find((r) => r.id === 'routes/_app._index');
            expect(idx?.file).toBe('verticals/cosmetic/routes/_app._index.tsx');
        } finally {
            delete process.env.VERTICAL;
        }
    });

    it('should skip the vertical pass when the directory does not exist', async () => {
        process.env.VERTICAL = 'cosmetic';
        try {
            mockFlatRoutes.mockResolvedValue([]);
            // fs.access rejects for both extensions/ and verticals/cosmetic/routes
            vi.mocked(fs.access).mockRejectedValue(new Error('ENOENT'));

            await flatRoutes();

            // Only the base scan ran; vertical lookup short-circuited on access failure
            expect(mockFlatRoutes).toHaveBeenCalledTimes(1);
        } finally {
            delete process.env.VERTICAL;
        }
    });

    describe('inherited-routes.json', () => {
        const inheritedPath = path.join('.', 'src', 'verticals', 'b2b', 'inherited-routes.json');
        const withInherited = (contents: string) =>
            vi
                .mocked(fs.readFile)
                .mockImplementation((p) =>
                    String(p) === inheritedPath
                        ? Promise.resolve(contents)
                        : Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
                );
        const verticalRoutesDirOnly = () =>
            vi
                .mocked(fs.access)
                .mockImplementation((p) =>
                    String(p) === path.join('.', 'src', 'verticals', 'b2b', 'routes')
                        ? Promise.resolve()
                        : Promise.reject(new Error('ENOENT'))
                );

        it('keeps vertical, listed canonical and extension routes, and drops other canonical routes', async () => {
            process.env.VERTICAL = 'b2b';
            try {
                const baseRoutes: RouteConfigEntry[] = [
                    layoutRoute('routes/_app', 'routes/_app.tsx', [
                        route('routes/_app.cart', 'routes/_app.cart.tsx', 'cart'),
                        route('routes/_app.account', 'routes/_app.account.tsx', 'account'),
                    ]),
                    layoutRoute('routes/_checkout', 'routes/_checkout.tsx', [
                        route('routes/_checkout.checkout', 'routes/_checkout.checkout.tsx', 'checkout'),
                    ]),
                    route(
                        'routes/action.set-site-context',
                        'routes/action.set-site-context.ts',
                        'action/set-site-context'
                    ),
                    route('routes/action.cart-item-add', 'routes/action.cart-item-add.ts', 'action/cart-item-add'),
                    route(
                        'routes/action.add-review',
                        'extensions/ratings-reviews/routes/action.add-review.tsx',
                        'action/add-review'
                    ),
                ];
                const verticalRoutes: RouteConfigEntry[] = [
                    layoutRoute('verticals/b2b/routes/_app', 'verticals/b2b/routes/_app.tsx', [
                        route('verticals/b2b/routes/_app.cart', 'verticals/b2b/routes/_app.cart.tsx', 'cart'),
                    ]),
                    route(
                        'verticals/b2b/routes/action.b2b-payment',
                        'verticals/b2b/routes/action.b2b-payment.ts',
                        'action/b2b-payment'
                    ),
                ];
                mockFlatRoutes.mockResolvedValueOnce(baseRoutes).mockResolvedValueOnce(verticalRoutes);
                verticalRoutesDirOnly();
                withInherited(JSON.stringify({ routes: ['_checkout.tsx', 'action.set-site-context.ts'] }));

                const result = await flatRoutes();

                expect(findRoute(result, 'routes/_app')?.file).toBe('verticals/b2b/routes/_app.tsx');
                expect(findRoute(result, 'routes/_app.cart')?.file).toBe('verticals/b2b/routes/_app.cart.tsx');
                expect(findRoute(result, 'routes/action.b2b-payment')).toBeDefined();
                expect(findRoute(result, 'routes/_checkout')).toBeDefined();
                expect(findRoute(result, 'routes/action.set-site-context')).toBeDefined();
                // Extension routes follow extension selection, not the inherited list.
                expect(findRoute(result, 'routes/action.add-review')).toBeDefined();
                // Unlisted canonical routes and their children are dropped.
                expect(findRoute(result, 'routes/_app.account')).toBeUndefined();
                expect(findRoute(result, 'routes/_checkout.checkout')).toBeUndefined();
                expect(findRoute(result, 'routes/action.cart-item-add')).toBeUndefined();
            } finally {
                delete process.env.VERTICAL;
            }
        });

        it('throws when an unlisted canonical layout contains vertical routes', async () => {
            process.env.VERTICAL = 'b2b';
            try {
                mockFlatRoutes
                    .mockResolvedValueOnce([layoutRoute('routes/_empty', 'routes/_empty.tsx', [])])
                    .mockResolvedValueOnce([
                        route('verticals/b2b/routes/_empty.login', 'verticals/b2b/routes/_empty.login.tsx', 'login'),
                    ]);
                verticalRoutesDirOnly();
                withInherited(JSON.stringify({ routes: [] }));

                await expect(flatRoutes()).rejects.toThrow('Add "_empty.tsx"');
            } finally {
                delete process.env.VERTICAL;
            }
        });

        it('rejects an invalid inherited-routes.json', async () => {
            process.env.VERTICAL = 'b2b';
            try {
                mockFlatRoutes.mockResolvedValue([]);
                withInherited('{ not json');

                await expect(flatRoutes()).rejects.toThrow('Invalid');
            } finally {
                delete process.env.VERTICAL;
            }
        });
    });
});

describe('extensionRoutes', () => {
    /** Where the extension folders are: below the app directory, or in the `src` of the project for a vertical. */
    const extensionsDir = () => {
        const dir = app.directory ?? path.resolve('src');
        return path.basename(path.dirname(dir)) === 'verticals'
            ? path.join(path.dirname(path.dirname(dir)), 'extensions')
            : path.join(dir, 'extensions');
    };
    const registryFile = () => path.join(app.directory ?? path.resolve('src'), 'extensions', 'config.json');
    const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    /** The registry of the project and the extension folders that have a `routes/` directory. */
    const project = (registry: unknown, withRoutes: string[], withConfig: string[] = []) => {
        vi.mocked(fs.readFile).mockImplementation((p) =>
            String(p) === registryFile()
                ? Promise.resolve(typeof registry === 'string' ? registry : JSON.stringify(registry))
                : Promise.reject(enoent())
        );
        vi.mocked(fs.access).mockImplementation((p) => {
            const file = String(p);
            const hasRoutes = withRoutes.some((ext) => file === path.join(extensionsDir(), ext, 'routes'));
            const hasConfig = withConfig.some((ext) => file === path.join(extensionsDir(), ext, 'route-config.ts'));
            return hasRoutes || hasConfig ? Promise.resolve() : Promise.reject(enoent());
        });
    };
    const registry = (...folders: string[]) => ({
        extensions: Object.fromEntries(folders.map((folder, i) => [`EXT_${i}`, { folder }])),
    });

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('VITEST', '');
        mockLoadConfig.mockResolvedValue({} as BaseConfig);
        app.directory = undefined;
        vi.mocked(fs.readFile).mockRejectedValue(enoent());
        vi.mocked(fs.access).mockRejectedValue(enoent());
    });

    it('returns the routes of the registered extensions only, and no route of the base tree', async () => {
        project(registry('zeta', 'alpha'), ['zeta', 'alpha', 'unregistered']);
        mockFlatRoutes.mockImplementation((options) => {
            const rootDirectory = String(options?.rootDirectory);
            const name = `api.${rootDirectory.split('/')[1]}`;
            return Promise.resolve([
                route(`${rootDirectory}/${name}`, `${rootDirectory}/${name}.ts`, name.replace('.', '/')),
            ]);
        });

        const result = await extensionRoutes();

        expect(mockFlatRoutes.mock.calls.map(([options]) => options?.rootDirectory)).toEqual([
            'extensions/alpha/routes',
            'extensions/zeta/routes',
        ]);
        expect(result.map((entry) => entry.id).sort()).toEqual(['routes/api.alpha', 'routes/api.zeta']);
        expect(result.map((entry) => entry.file).sort()).toEqual([
            'extensions/alpha/routes/api.alpha.ts',
            'extensions/zeta/routes/api.zeta.ts',
        ]);
    });

    it('leaves out the routes of an extension that is off', async () => {
        project(
            {
                extensions: {
                    A: { folder: 'alpha' },
                    B: { folder: 'beta', enabled: false },
                    C: { folder: 'gamma', defaultOn: false },
                },
            },
            ['alpha', 'beta', 'gamma']
        );
        mockFlatRoutes.mockResolvedValue([]);

        await extensionRoutes();

        expect(mockFlatRoutes.mock.calls.map(([options]) => options?.rootDirectory)).toEqual([
            'extensions/alpha/routes',
        ]);
    });

    it('still names the file for an entry without a folder', async () => {
        project({ extensions: { A: { enabled: false } } }, []);

        await expect(extensionRoutes()).rejects.toThrow(/extensions\.A\.folder/);
    });

    it('is empty without a registry', async () => {
        project(undefined, ['my-ext']);
        vi.mocked(fs.readFile).mockRejectedValue(enoent());

        expect(await extensionRoutes()).toEqual([]);
        expect(mockFlatRoutes).not.toHaveBeenCalled();
    });

    it.each([
        ['a registry without extensions', {}],
        ['an empty registry', { extensions: {} }],
        ['registered extensions without a routes directory', registry('my-ext')],
    ])('is empty for %s', async (_name, content) => {
        project(content, []);

        expect(await extensionRoutes()).toEqual([]);
        expect(mockFlatRoutes).not.toHaveBeenCalled();
    });

    it('does not use the URL configuration, the SEO aliases or a wrapper', async () => {
        project(registry('my-ext'), ['my-ext']);
        mockFlatRoutes.mockResolvedValue([route('extensions/my-ext/routes/api.x', 'x.ts', 'api/x')]);

        const result = await extensionRoutes();

        expect(mockLoadConfig).not.toHaveBeenCalled();
        expect(result).toHaveLength(1);
        expect(result[0]?.path).toBe('api/x');
    });

    it('resolves the routes relative to the app directory when it lies below the project source', async () => {
        app.directory = path.resolve('src', 'verticals', 'minimal');
        project(registry('my-ext'), ['my-ext']);
        mockFlatRoutes.mockResolvedValue([
            route('../../extensions/my-ext/routes/api.x', '../../extensions/my-ext/routes/api.x.ts', 'api/x'),
        ]);

        const result = await extensionRoutes();

        expect(mockFlatRoutes).toHaveBeenCalledWith({
            ignoredRouteFiles: ['../../extensions/my-ext/routes/**/*.test.{ts,tsx}'],
            rootDirectory: '../../extensions/my-ext/routes',
        });
        expect(result).toEqual([
            { id: 'routes/api.x', file: '../../extensions/my-ext/routes/api.x.ts', path: 'api/x' },
        ]);
    });

    it('applies the route-config.ts of each extension to its own routes', async () => {
        project(registry('a-ext', 'b-ext'), ['a-ext', 'b-ext'], ['a-ext']);
        mockFlatRoutes.mockResolvedValue([]);
        jitiImport.mockResolvedValue({ default: { ignoredRouteFiles: ['**/api.hidden.ts'] } });

        await extensionRoutes({ ignoredRouteFiles: ['**/*.skip.ts'] });

        expect(mockFlatRoutes).toHaveBeenNthCalledWith(1, {
            ignoredRouteFiles: ['**/*.skip.ts', 'extensions/a-ext/routes/**/api.hidden.ts'],
            rootDirectory: 'extensions/a-ext/routes',
        });
        expect(mockFlatRoutes).toHaveBeenNthCalledWith(2, {
            ignoredRouteFiles: ['**/*.skip.ts'],
            rootDirectory: 'extensions/b-ext/routes',
        });
    });

    it('anchors the ignore globs at the routes directory when it lies outside the app directory', async () => {
        app.directory = path.resolve('src', 'verticals', 'minimal');
        project(registry('my-ext'), ['my-ext'], ['my-ext']);
        mockFlatRoutes.mockResolvedValue([]);
        jitiImport.mockResolvedValue({ default: { ignoredRouteFiles: ['**/api.hidden.ts'] } });

        await extensionRoutes();

        expect(mockFlatRoutes).toHaveBeenCalledWith({
            ignoredRouteFiles: [
                '../../extensions/my-ext/routes/**/*.test.{ts,tsx}',
                '../../extensions/my-ext/routes/**/api.hidden.ts',
            ],
            rootDirectory: '../../extensions/my-ext/routes',
        });
    });

    it('nests a route below the route of its parent name, as flatRoutes does', async () => {
        project(registry('my-ext'), ['my-ext']);
        mockFlatRoutes.mockResolvedValue([
            route('extensions/my-ext/routes/api.v1.sessions', 'a.ts', 'api/v1/sessions'),
            route('extensions/my-ext/routes/api.v1.sessions.login', 'b.ts', 'api/v1/sessions/login'),
        ]);

        const result = await extensionRoutes();

        expect(result).toHaveLength(1);
        expect(result[0]?.children?.[0]).toMatchObject({ id: 'routes/api.v1.sessions.login', path: 'login' });
    });

    it('finds the registry and the extension folders from the app directory, whatever the working directory is', async () => {
        app.directory = path.resolve(path.sep, 'customer', 'project', 'src');
        project(registry('my-ext'), ['my-ext']);
        mockFlatRoutes.mockResolvedValue([route('extensions/my-ext/routes/api.x', 'x.ts', 'api/x')]);

        const result = await extensionRoutes();

        expect(vi.mocked(fs.access)).toHaveBeenCalledWith(
            path.resolve(path.sep, 'customer', 'project', 'src', 'extensions', 'my-ext', 'routes')
        );
        expect(mockFlatRoutes).toHaveBeenCalledWith({
            ignoredRouteFiles: ['**/*.test.{ts,tsx}'],
            rootDirectory: 'extensions/my-ext/routes',
        });
        expect(result).toHaveLength(1);
    });

    it('merges the routes of an extension registered under two keys once', async () => {
        project({ extensions: { A: { folder: 'my-ext' }, B: { folder: 'my-ext' } } }, ['my-ext']);
        mockFlatRoutes.mockResolvedValue([]);

        await extensionRoutes();

        expect(mockFlatRoutes).toHaveBeenCalledTimes(1);
    });

    it('fails with the name of the extension when its routes cannot be discovered', async () => {
        project(registry('my-ext'), ['my-ext']);
        mockFlatRoutes.mockRejectedValue(new Error('Route paths must not contain ":"'));

        await expect(extensionRoutes()).rejects.toThrow(/extension "my-ext"[\s\S]*Route paths must not contain/);
    });

    it('fails with the file name when the registry cannot be read', async () => {
        vi.mocked(fs.readFile).mockRejectedValue(
            Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
        );

        await expect(extensionRoutes()).rejects.toThrow(/Failed to read .*config\.json[\s\S]*EACCES/);
    });

    it('fails with the file name when the registry is not valid JSON', async () => {
        project('{ nope', []);

        await expect(extensionRoutes()).rejects.toThrow(/Invalid .*config\.json/);
    });

    it.each([
        ['a registry that is not an object', 'null'],
        ['extensions that are not an object', JSON.stringify({ extensions: [] })],
        ['an extension without a folder', JSON.stringify({ extensions: { A: {} } })],
        ['an extension that is not an object', JSON.stringify({ extensions: { A: 'x' } })],
        ['a folder with a slash', JSON.stringify(registry('a/b'))],
        ['a folder with a backslash', JSON.stringify(registry('a\\b'))],
        ['a folder that climbs up', JSON.stringify(registry('..'))],
        ['a folder that is the current directory', JSON.stringify(registry('.'))],
        ['an empty folder', JSON.stringify(registry(''))],
    ])('fails with the file name for %s', async (_name, content) => {
        project(content, []);

        await expect(extensionRoutes()).rejects.toThrow(/Invalid .*config\.json/);
    });
});
