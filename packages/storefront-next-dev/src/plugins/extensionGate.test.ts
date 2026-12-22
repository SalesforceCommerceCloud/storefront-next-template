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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../logger';
import { aggregateExtensionConfig } from '../config/aggregate-extension-config';
import { aggregateProjectExtensionLocales } from '../i18n/aggregate-extension-locales';
import { extensionGatePlugin } from './extensionGate';

vi.mock('../config/aggregate-extension-config', () => ({ aggregateExtensionConfig: vi.fn() }));
vi.mock('../i18n/aggregate-extension-locales', () => ({ aggregateProjectExtensionLocales: vi.fn() }));

type Hooks = {
    configResolved: (config: unknown) => void;
    buildStart: () => void;
    configureServer: (server: unknown) => void;
    transform: (this: unknown, code: string, id: string) => { code: string; map: null } | null;
};

const entry = (overrides: Record<string, unknown> = {}) => ({
    name: 'x',
    description: 'x',
    installationInstructions: '',
    uninstallationInstructions: '',
    folder: 'x',
    dependencies: [],
    ...overrides,
});

describe('extensionGatePlugin', () => {
    let directory: string;
    const context = {
        error: (message: string) => {
            throw new Error(message);
        },
    };

    beforeEach(() => {
        vi.stubEnv('VITEST', '');
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-gate-'));
        fs.mkdirSync(path.join(directory, 'src', 'extensions'), { recursive: true });
    });
    afterEach(() => {
        vi.clearAllMocks();
        vi.unstubAllEnvs();
        fs.rmSync(directory, { recursive: true, force: true });
    });

    const writeRegistry = (registry: unknown) =>
        fs.writeFileSync(path.join(directory, 'src', 'extensions', 'config.json'), JSON.stringify(registry));

    const start = (alias: unknown[] = []) => {
        const plugin = extensionGatePlugin() as unknown as Hooks & { enforce: string };
        plugin.configResolved({ root: directory, resolve: { alias } });
        plugin.buildStart();
        return plugin;
    };

    const marked = ['// @sfdc-extension-line SFDC_EXT_B', "import b from './b';", 'const a = 1;', ''].join('\n');

    it('runs before other plugins so they see the trimmed source', () => {
        expect((extensionGatePlugin() as unknown as { enforce: string }).enforce).toBe('pre');
    });

    it('leaves every module alone when the project has no registry', () => {
        expect(start().transform.call(context, marked, '/p/src/a.ts')).toBeNull();
    });

    it('leaves every module alone when every extension is enabled', () => {
        writeRegistry({ extensions: { SFDC_EXT_A: entry(), SFDC_EXT_B: entry() } });
        expect(start().transform.call(context, marked, '/p/src/a.ts')).toBeNull();
    });

    it('drops marker-guarded lines of a disabled extension and keeps the line numbers', () => {
        writeRegistry({ extensions: { SFDC_EXT_A: entry(), SFDC_EXT_B: entry({ defaultOn: false }) } });
        const result = start().transform.call(context, marked, '/p/src/a.ts');
        expect(result).toEqual({ code: '\n\nconst a = 1;\n', map: null });
    });

    it('reads the registry from the directory the @ alias points to', () => {
        fs.mkdirSync(path.join(directory, 'app', 'extensions'), { recursive: true });
        fs.writeFileSync(
            path.join(directory, 'app', 'extensions', 'config.json'),
            JSON.stringify({ extensions: { SFDC_EXT_B: entry({ enabled: false }) } })
        );
        const result = start([{ find: '@', replacement: path.join(directory, 'app') }]).transform.call(
            context,
            marked,
            '/p/app/a.ts'
        );
        expect(result?.code).toBe('\n\nconst a = 1;\n');
    });

    it('does not touch modules without markers, virtual modules, dependencies or unchanged modules', () => {
        writeRegistry({ extensions: { SFDC_EXT_A: entry(), SFDC_EXT_B: entry({ enabled: false }) } });
        const plugin = start();
        expect(plugin.transform.call(context, 'const a = 1;', '/p/src/a.ts')).toBeNull();
        expect(plugin.transform.call(context, marked, '\0virtual:x')).toBeNull();
        expect(plugin.transform.call(context, marked, '/p/node_modules/x/index.js')).toBeNull();
        // A marker of an enabled extension stays, so the module is unchanged.
        expect(plugin.transform.call(context, '// @sfdc-extension-line SFDC_EXT_A\nx', '/p/src/a.ts')).toBeNull();
    });

    it('strips a module query before it names the file in a message', () => {
        writeRegistry({ extensions: { SFDC_EXT_B: entry({ enabled: false }) } });
        expect(() =>
            start().transform.call(context, '// @sfdc-extension-file SFDC_EXT_B\nexport {};', '/p/src/b.ts?import')
        ).toThrow(/^\/p\/src\/b\.ts belongs to the disabled extension SFDC_EXT_B/);
    });

    it('warns about a marker that names an unknown extension in a file marker', () => {
        writeRegistry({ extensions: { SFDC_EXT_B: entry({ enabled: false }) } });
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        try {
            start().transform.call(context, '// @sfdc-extension-file SFDC_EXT_UNKNOWN\nx', '/p/src/a.ts');
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('/p/src/a.ts'));
        } finally {
            warn.mockRestore();
        }
    });

    it('fails when a module of a disabled extension is still imported', () => {
        writeRegistry({ extensions: { SFDC_EXT_B: entry({ enabled: false }) } });
        expect(() =>
            start().transform.call(context, '// @sfdc-extension-file SFDC_EXT_B\nexport {};', '/p/src/b.ts')
        ).toThrow(/belongs to the disabled extension SFDC_EXT_B, but the build still imports it/);
    });

    it('fails the build when an enabled extension needs a disabled one', () => {
        writeRegistry({
            extensions: { SFDC_EXT_A: entry({ dependencies: ['SFDC_EXT_B'] }), SFDC_EXT_B: entry({ enabled: false }) },
        });
        expect(() => start()).toThrow(/SFDC_EXT_A is enabled, but needs SFDC_EXT_B, which is disabled/);
    });

    it('fails the build when the registry cannot be read', () => {
        fs.writeFileSync(path.join(directory, 'src', 'extensions', 'config.json'), '{');
        expect(() => start()).toThrow(/Invalid .*config\.json/);
    });

    it('forgets the states of a previous start when the registry is gone', () => {
        writeRegistry({ extensions: { SFDC_EXT_B: entry({ enabled: false }) } });
        const plugin = start();
        expect(plugin.transform.call(context, marked, '/p/src/a.ts')).not.toBeNull();
        fs.rmSync(path.join(directory, 'src', 'extensions', 'config.json'));
        plugin.buildStart();
        expect(plugin.transform.call(context, marked, '/p/src/a.ts')).toBeNull();
    });

    it('reads the registry again on every start', () => {
        writeRegistry({ extensions: { SFDC_EXT_B: entry({ enabled: false }) } });
        const plugin = start();
        writeRegistry({ extensions: { SFDC_EXT_B: entry() } });
        plugin.buildStart();
        expect(plugin.transform.call(context, marked, '/p/src/a.ts')).toBeNull();
    });

    describe('dev server', () => {
        const serve = () => {
            const handlers: Record<string, (file: string) => void> = {};
            const server = {
                restart: vi.fn(),
                watcher: {
                    add: vi.fn(),
                    on: vi.fn((event: string, handler: (file: string) => void) => {
                        handlers[event] = handler;
                    }),
                },
            };
            start().configureServer(server);
            return { server, handlers };
        };

        it('watches the registry, regenerates the locale and config barrels, and restarts when it changes', async () => {
            const registryFile = path.join(directory, 'src', 'extensions', 'config.json');
            const { server, handlers } = serve();
            expect(server.watcher.add).toHaveBeenCalledWith([registryFile]);

            handlers.change(registryFile);
            await vi.waitFor(() => expect(server.restart).toHaveBeenCalledTimes(1));
            handlers.add(registryFile);
            await vi.waitFor(() => expect(server.restart).toHaveBeenCalledTimes(2));
            handlers.unlink(registryFile);
            await vi.waitFor(() => expect(server.restart).toHaveBeenCalledTimes(3));
            expect(aggregateProjectExtensionLocales).toHaveBeenCalledWith({
                projectDirectory: directory,
                silent: true,
            });
            expect(aggregateExtensionConfig).toHaveBeenCalledWith({ projectDirectory: directory, silent: true });
        });

        it('also watches the registry of the active vertical, before the vertical has created it', async () => {
            vi.stubEnv('VERTICAL', 'grocery');
            const registryFile = path.join(directory, 'src', 'extensions', 'config.json');
            const verticalFile = path.join(directory, 'src', 'verticals', 'grocery', 'extensions', 'config.json');
            const { server, handlers } = serve();
            expect(server.watcher.add).toHaveBeenCalledWith([registryFile, verticalFile]);

            handlers.add(verticalFile);
            await vi.waitFor(() => expect(server.restart).toHaveBeenCalledTimes(1));
            handlers.change(verticalFile);
            await vi.waitFor(() => expect(server.restart).toHaveBeenCalledTimes(2));
        });

        it('ignores the registry of a vertical that is not active', () => {
            vi.stubEnv('VERTICAL', 'grocery');
            const { server, handlers } = serve();

            handlers.change(path.join(directory, 'src', 'verticals', 'luxury', 'extensions', 'config.json'));
            // A change that counts starts the regeneration synchronously.
            expect(aggregateProjectExtensionLocales).not.toHaveBeenCalled();
            expect(server.restart).not.toHaveBeenCalled();
        });

        it('regenerates the barrels before it restarts', async () => {
            const order: string[] = [];
            vi.mocked(aggregateProjectExtensionLocales).mockImplementation(() => {
                order.push('locales');
                return Promise.resolve({ generated: 0, locales: [] });
            });
            vi.mocked(aggregateExtensionConfig).mockImplementation(() => {
                order.push('config');
                return Promise.resolve({ client: { generated: 0 }, server: { generated: 0 } } as never);
            });
            const { server, handlers } = serve();
            server.restart.mockImplementation(() => {
                order.push('restart');
                return Promise.resolve();
            });

            handlers.change(path.join(directory, 'src', 'extensions', 'config.json'));
            await vi.waitFor(() => expect(order).toEqual(['locales', 'config', 'restart']));
        });

        it('restarts and warns when the barrels cannot be regenerated', async () => {
            const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
            vi.mocked(aggregateProjectExtensionLocales).mockRejectedValueOnce(new Error('boom'));
            vi.mocked(aggregateExtensionConfig).mockRejectedValueOnce('bang');
            const { server, handlers } = serve();
            const registryFile = path.join(directory, 'src', 'extensions', 'config.json');

            handlers.change(registryFile);
            await vi.waitFor(() => expect(server.restart).toHaveBeenCalledTimes(1));
            handlers.change(registryFile);
            await vi.waitFor(() => expect(server.restart).toHaveBeenCalledTimes(2));
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('boom'));
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('bang'));
        });

        it('regenerates the locale and config barrels together, and still the other when one fails', async () => {
            const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
            let releaseLocales!: () => void;
            vi.mocked(aggregateProjectExtensionLocales).mockImplementationOnce(
                () =>
                    new Promise((_, reject) => {
                        releaseLocales = () => reject(new Error('locales failed'));
                    })
            );
            vi.mocked(aggregateExtensionConfig).mockResolvedValueOnce({ client: {}, server: {} } as never);
            const { server, handlers } = serve();

            handlers.change(path.join(directory, 'src', 'extensions', 'config.json'));
            // The config barrel does not wait for the locale barrel.
            expect(aggregateExtensionConfig).toHaveBeenCalledTimes(1);
            expect(server.restart).not.toHaveBeenCalled();
            releaseLocales();
            await vi.waitFor(() => expect(server.restart).toHaveBeenCalledTimes(1));
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('locales failed'));
        });

        it('folds changes that arrive during a regeneration into one more pass and one restart', async () => {
            const registryFile = path.join(directory, 'src', 'extensions', 'config.json');
            const releases: Array<() => void> = [];
            vi.mocked(aggregateProjectExtensionLocales).mockImplementation(
                () =>
                    new Promise((resolve) => {
                        releases.push(() => resolve({ generated: 0, locales: [] }));
                    })
            );
            vi.mocked(aggregateExtensionConfig).mockResolvedValue({ client: {}, server: {} } as never);
            const { server, handlers } = serve();

            handlers.unlink(registryFile);
            handlers.add(registryFile);
            handlers.change(registryFile);
            // One pass is running; the later events wait for it instead of starting passes that write the same files.
            expect(aggregateProjectExtensionLocales).toHaveBeenCalledTimes(1);

            releases[0]();
            await vi.waitFor(() => expect(aggregateProjectExtensionLocales).toHaveBeenCalledTimes(2));
            expect(server.restart).not.toHaveBeenCalled();
            releases[1]();
            await vi.waitFor(() => expect(server.restart).toHaveBeenCalledTimes(1));
            expect(aggregateProjectExtensionLocales).toHaveBeenCalledTimes(2);

            // Once restarted, the next change starts a new pass.
            handlers.change(registryFile);
            expect(aggregateProjectExtensionLocales).toHaveBeenCalledTimes(3);
            releases[2]();
            await vi.waitFor(() => expect(server.restart).toHaveBeenCalledTimes(2));
            vi.mocked(aggregateProjectExtensionLocales).mockReset();
            vi.mocked(aggregateExtensionConfig).mockReset();
        });

        it('ignores other files', () => {
            const { server, handlers } = serve();
            handlers.change(path.join(directory, 'src', 'extensions', 'a', 'config.json'));
            expect(server.restart).not.toHaveBeenCalled();
            expect(aggregateProjectExtensionLocales).not.toHaveBeenCalled();
        });
    });
});
