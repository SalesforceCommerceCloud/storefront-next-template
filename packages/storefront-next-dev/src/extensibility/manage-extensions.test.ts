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
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs-extra';
import path from 'path';
import { manageExtensions, createExtension, listExtensions } from './manage-extensions';
import { execFileSync } from 'child_process';
import prompts from 'prompts';
import trimExtensions, { trimCommerceBackend } from './trim-extensions';
import { assertExtensionFilesInstallable, copyExtensionFilesFromSource, hoistExtensionFiles } from './extension-files';
import type { ExtensionMeta } from './extension-config';
import { createPathRegex, pathsEqual } from '../test-utils';

const SOURCE_GIT_URL = 'https://github.com/SalesforceCommerceCloud/storefront-next-template.git';
const MOCK_NOW = 1731273600000;

vi.mock('prompts', () => ({
    __esModule: true,
    default: vi.fn(() => {
        return {
            sourceGitUrl: SOURCE_GIT_URL,
        };
    }),
}));

vi.mock('child_process', () => ({
    execFileSync: vi.fn(),
}));

vi.mock('os', () => {
    const tmpdir = vi.fn(() => '/tmp');
    return {
        tmpdir,
        default: { tmpdir },
    };
});

vi.mock('./trim-extensions', () => ({
    default: vi.fn(),
    trimCommerceBackend: vi.fn(),
}));

// Moving the files touches the file system; validating their paths does not, so it stays real.
vi.mock('./extension-files', async (importActual) => {
    const actual = await importActual<typeof import('./extension-files')>();
    return {
        ...actual,
        hoistExtensionFiles: vi.fn(() => []),
        copyExtensionFilesFromSource: vi.fn(),
        assertExtensionFilesInstallable: vi.fn((_source: string, _project: string, extension: ExtensionMeta) =>
            actual.validateExtensionFiles(extension)
        ),
    };
});

const consoleLog = vi.fn();
vi.spyOn(console, 'log').mockImplementation(consoleLog);
vi.spyOn(console, 'error').mockImplementation(consoleLog);

describe('manageExtensions', () => {
    const getExtensionConfigPath = (dir: string) => path.join(dir, 'src', 'extensions', 'config.json');

    beforeEach(() => {
        vi.clearAllMocks();
        // Sanity stub for fs
        const existngPaths = [
            getExtensionConfigPath('/test-project'),
            getExtensionConfigPath(path.join('/tmp', 'fake-temp-dir')),
            getExtensionConfigPath(path.join('/tmp', `sfnext-extensions-${MOCK_NOW}`)),
            path.join('/test-project', 'src', 'extensions', 'my-extension2'),
        ];
        vi.spyOn(fs, 'existsSync').mockImplementation((filePath) => existngPaths.includes(filePath as string));
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (
                filePath === getExtensionConfigPath('/test-project') ||
                filePath === getExtensionConfigPath(`/tmp/sfnext-extensions-${MOCK_NOW}`)
            ) {
                return JSON.stringify({
                    extensions: {
                        SFDC_EXT_STORE_LOCATOR: {
                            name: 'Store Locator',
                            description: 'Enables a shopper to find a store based on a given location.',
                            installationInstructions: 'instructions/install-store-locator.mdc',
                            uninstallationInstructions: 'instructions/uninstall-store-locator.mdc',
                            folder: 'store-locator',
                        },
                    },
                });
            }
            return '{}';
        });
        vi.spyOn(fs, 'mkdtempSync').mockReturnValue(`/tmp/sfnext-extensions-${MOCK_NOW}`);
        vi.spyOn(fs, 'readdirSync').mockImplementationOnce((dir, options) => {
            // Use pathsEqual for cross-platform path comparison
            if (pathsEqual(dir as string, '/test-project/src') && options?.recursive) {
                return ['index.tsx.original'] as any;
            }
            return ['index.tsx'] as any;
        });
        vi.spyOn(fs, 'readdirSync').mockReturnValue(['index.tsx'] as any);
        vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
        vi.spyOn(fs, 'mkdirSync').mockImplementation(() => '' as any);
        vi.spyOn(fs, 'copySync').mockImplementation(() => {});
        vi.spyOn(fs, 'rmSync').mockImplementation(() => {});
    });

    it('should abort if install and uninstall are both provided', async () => {
        await manageExtensions({ projectDirectory: '/test-project', install: true, uninstall: true });
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('Please select either install or uninstall, not both.')
        );
    });

    it('does not offer or install B2C-only source extensions in a generated B2B project', async () => {
        const exists = fs.existsSync;
        const existing = vi.mocked(exists).getMockImplementation();
        const read = vi.mocked(fs.readFileSync).getMockImplementation();
        vi.mocked(fs.existsSync).mockImplementation(
            (file) => String(file).endsWith('package.json') || (existing?.(file) ?? false)
        );
        vi.mocked(fs.readFileSync).mockImplementation((file, options) =>
            String(file).endsWith('package.json')
                ? JSON.stringify({ storefrontNext: { commerceBackend: 'b2b' } })
                : (read?.(file, options) ?? '{}')
        );
        vi.mocked(prompts).mockResolvedValueOnce({ sourceGitUrl: SOURCE_GIT_URL });
        await manageExtensions({
            projectDirectory: '/test-project',
            install: true,
            extensions: ['SFDC_EXT_STORE_LOCATOR'],
        });
        expect(fs.copySync).not.toHaveBeenCalled();
        expect(trimCommerceBackend).not.toHaveBeenCalled();
        expect(execFileSync).not.toHaveBeenCalledWith('cursor-agent', ['-v'], expect.anything());
        expect(console.log).toHaveBeenCalledWith(
            expect.anything(),
            expect.stringContaining('No source extensions support B2B')
        );
        expect(fs.rmSync).toHaveBeenCalledWith(`/tmp/sfnext-extensions-${MOCK_NOW}`, { recursive: true, force: true });
    });

    it('should ask for operation if not provided', async () => {
        (prompts as unknown as { mockResolvedValueOnce: (value: any) => void }).mockResolvedValueOnce({
            operation: 'uninstall',
        });
        await manageExtensions({ projectDirectory: '/test-project' });
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('Please select at least one extension to uninstall')
        );
    });

    /** Uninstall test cases starts here */
    it('should abort if no extension is installed', async () => {
        vi.spyOn(fs, 'readFileSync').mockReturnValue('{"extensions": {}}');
        await manageExtensions({ projectDirectory: '/test-project', uninstall: true });
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('You have not installed any extensions yet.')
        );
    });

    it('should abort if no extension is selected', async () => {
        (prompts as unknown as { mockResolvedValueOnce: (value: any) => void }).mockResolvedValueOnce({
            operation: 'uninstall',
            selectedExtensions: null,
        });
        await manageExtensions({ projectDirectory: '/test-project', uninstall: true });
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('Please select at least one extension to uninstall.')
        );
    });

    it('should run uninstall based on -u flag', async () => {
        (prompts as unknown as { mockResolvedValueOnce: (value: any) => void }).mockResolvedValueOnce({
            operation: 'uninstall',
            extensions: ['SFDC_EXT_STORE_LOCATOR'],
        });
        await manageExtensions({
            projectDirectory: '/test-project',
            uninstall: true,
            extensions: ['SFDC_EXT_STORE_LOCATOR'],
        });
        expect(trimExtensions).toHaveBeenCalledWith(
            '/test-project',
            {},
            {
                extensions: {
                    SFDC_EXT_STORE_LOCATOR: {
                        name: 'Store Locator',
                        description: 'Enables a shopper to find a store based on a given location.',
                        installationInstructions: 'instructions/install-store-locator.mdc',
                        uninstallationInstructions: 'instructions/uninstall-store-locator.mdc',
                        folder: 'store-locator',
                    },
                },
            },
            { strict: false, preserveEnabled: true }
        );
        expect(console.log).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('Extensions uninstalled.'));
    });

    it('should pass strict removal on to the trimmer when requested', async () => {
        await manageExtensions({
            projectDirectory: '/test-project',
            uninstall: true,
            extensions: ['SFDC_EXT_STORE_LOCATOR'],
            strict: true,
        });
        expect(trimExtensions).toHaveBeenCalledWith('/test-project', {}, expect.anything(), {
            strict: true,
            preserveEnabled: true,
        });
    });

    it('should prompt and uninstall dependents when uninstalling a dependency', async () => {
        // Mock config where BOPIS depends on Store Locator
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({
                    extensions: {
                        SFDC_EXT_STORE_LOCATOR: {
                            name: 'Store Locator',
                            description: 'Enables a shopper to find a store based on a given location.',
                            folder: 'store-locator',
                            dependencies: [],
                        },
                        SFDC_EXT_BOPIS: {
                            name: 'BOPIS',
                            description: 'Buy Online Pickup In Store',
                            folder: 'bopis',
                            dependencies: ['SFDC_EXT_STORE_LOCATOR'],
                        },
                    },
                });
            }
            return '{}';
        });
        // Completely reset and override prompts mock for this test
        (prompts as any).mockReset();
        (prompts as any).mockReturnValue({ confirmUninstall: true });
        await manageExtensions({
            projectDirectory: '/test-project',
            uninstall: true,
            extensions: ['SFDC_EXT_STORE_LOCATOR'],
        });
        // Should show dependent warning
        expect(console.log).toHaveBeenCalledWith(
            expect.anything(),
            expect.stringContaining('will also uninstall the following dependent extensions')
        );
        expect(console.log).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('BOPIS'));
        // Should proceed with uninstall
        expect(trimExtensions).toHaveBeenCalled();
        expect(console.log).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('Extensions uninstalled.'));
    });

    it('should uninstall dependents without prompting when yes is true', async () => {
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({
                    extensions: {
                        SFDC_EXT_STORE_LOCATOR: {
                            name: 'Store Locator',
                            description: 'Enables a shopper to find a store based on a given location.',
                            folder: 'store-locator',
                            dependencies: [],
                        },
                        SFDC_EXT_MULTISHIP: {
                            name: 'Multiship',
                            description: 'Ship items to multiple addresses.',
                            folder: 'multiship',
                            dependencies: [],
                        },
                        SFDC_EXT_BOPIS: {
                            name: 'BOPIS',
                            description: 'Buy Online Pickup In Store',
                            folder: 'bopis',
                            dependencies: ['SFDC_EXT_STORE_LOCATOR', 'SFDC_EXT_MULTISHIP'],
                        },
                    },
                });
            }
            return '{}';
        });

        await manageExtensions({
            projectDirectory: '/test-project',
            uninstall: true,
            extensions: ['SFDC_EXT_MULTISHIP'],
            yes: true,
        });

        expect(prompts).not.toHaveBeenCalled();
        // The trimmer deletes the folders after it has run the uninstall scripts, so uninstall deletes none itself.
        expect(fs.rmSync).not.toHaveBeenCalled();
        expect(trimExtensions).toHaveBeenCalledWith(
            '/test-project',
            { SFDC_EXT_STORE_LOCATOR: true },
            expect.anything(),
            { strict: false, preserveEnabled: true }
        );
        expect(console.log).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('Extensions uninstalled.'));
    });

    it('should abort uninstall when user declines dependent uninstall', async () => {
        // Mock config where BOPIS depends on Store Locator
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({
                    extensions: {
                        SFDC_EXT_STORE_LOCATOR: {
                            name: 'Store Locator',
                            description: 'Enables a shopper to find a store based on a given location.',
                            folder: 'store-locator',
                            dependencies: [],
                        },
                        SFDC_EXT_BOPIS: {
                            name: 'BOPIS',
                            description: 'Buy Online Pickup In Store',
                            folder: 'bopis',
                            dependencies: ['SFDC_EXT_STORE_LOCATOR'],
                        },
                    },
                });
            }
            return '{}';
        });
        // Completely reset and override prompts mock for this test
        (prompts as any).mockReset();
        (prompts as any).mockReturnValue({ confirmUninstall: false });

        await manageExtensions({
            projectDirectory: '/test-project',
            uninstall: true,
            extensions: ['SFDC_EXT_STORE_LOCATOR'],
        });
        // Should show dependent warning
        expect(console.log).toHaveBeenCalledWith(
            expect.anything(),
            expect.stringContaining('will also uninstall the following dependent extensions')
        );
        // Should abort
        expect(console.log).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('Uninstallation aborted.'));
        expect(trimExtensions).not.toHaveBeenCalled();
    });

    /** Install test cases starts here */
    it('should abort if cursor-agent is not installed and extension contains LLM instructions', async () => {
        // Mock project config as empty (no extensions installed yet)
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({ extensions: {} });
            }
            if (filePath === getExtensionConfigPath(`/tmp/sfnext-extensions-${MOCK_NOW}`)) {
                return JSON.stringify({
                    extensions: {
                        SFDC_EXT_STORE_LOCATOR: {
                            name: 'Store Locator',
                            description: 'Enables a shopper to find a store based on a given location.',
                            installationInstructions: 'instructions/install-store-locator.mdc',
                            uninstallationInstructions: 'instructions/uninstall-store-locator.mdc',
                            folder: 'store-locator',
                            dependencies: [],
                        },
                    },
                });
            }
            return '{}';
        });
        (execFileSync as any).mockImplementation((file: string, args: string[]) => {
            if (file === 'cursor-agent' && args[0] === '-v') {
                throw new Error('not installed');
            }
            return '';
        });
        await manageExtensions({
            projectDirectory: '/test-project',
            install: true,
            sourceGitUrl: SOURCE_GIT_URL,
            extensions: ['SFDC_EXT_STORE_LOCATOR'],
        });
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('This extension contains LLM instructions, please install cursor cli and try again')
        );
    });

    it('should abort if no extensions are found in the source project', async () => {
        vi.spyOn(fs, 'readFileSync').mockReturnValue('{}');
        (prompts as unknown as { mockResolvedValueOnce: (value: any) => void }).mockResolvedValueOnce({
            sourceGitUrl: SOURCE_GIT_URL,
        });
        await manageExtensions({
            projectDirectory: '/test-project',
            install: true,
            sourceGitUrl: SOURCE_GIT_URL,
        });
        // Use regex to match both Unix (/) and Windows (\) path separators
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringMatching(
                createPathRegex(
                    'No extensions found in the source project, please check src/extensions/config.json exists'
                )
            )
        );
    });

    it('should abort if no extensions are selected', async () => {
        (prompts as unknown as { mockResolvedValueOnce: (value: any) => void }).mockResolvedValueOnce({
            operation: 'install',
            selectedExtensions: null,
        });
        await manageExtensions({
            projectDirectory: '/test-project',
            install: true,
            sourceGitUrl: SOURCE_GIT_URL,
        });
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('Please select exactly one extension to install.')
        );
    });

    it('passes the git URL and the instructions path to their commands as single arguments', async () => {
        const instructions = "instructions/x.mdc'; touch /tmp/pwned; echo '";
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({ extensions: {} });
            }
            if (filePath === getExtensionConfigPath(`/tmp/sfnext-extensions-${MOCK_NOW}`)) {
                return JSON.stringify({
                    extensions: {
                        SFDC_EXT_STORE_LOCATOR: {
                            name: 'Store Locator',
                            description: 'Enables a shopper to find a store based on a given location.',
                            installationInstructions: instructions,
                            uninstallationInstructions: 'instructions/uninstall-store-locator.mdc',
                            folder: 'store-locator',
                            dependencies: [],
                        },
                    },
                });
            }
            return '{}';
        });
        const hostileUrl = 'https://example.test/repo.git; touch /tmp/pwned';
        const answers = prompts as unknown as { mockResolvedValueOnce: (value: any) => void };
        answers.mockResolvedValueOnce({ operation: 'install' });
        answers.mockResolvedValueOnce({ sourceGitUrl: hostileUrl });
        (execFileSync as any).mockImplementation(() => {});

        await manageExtensions({
            projectDirectory: '/test-project',
            sourceGitUrl: hostileUrl,
            extensions: ['SFDC_EXT_STORE_LOCATOR'],
        });

        expect(execFileSync).toHaveBeenCalledWith('git', [
            'clone',
            '--',
            hostileUrl,
            expect.stringContaining('sfnext-extensions-'),
        ]);
        expect(execFileSync).toHaveBeenCalledWith(
            'cursor-agent',
            expect.arrayContaining([
                `Execute the steps specified in the installation instructions file: ${instructions}`,
            ]),
            expect.anything()
        );
    });

    describe('instruction files', () => {
        const tmp = `/tmp/sfnext-extensions-${MOCK_NOW}`;
        const install = (
            entry: Record<string, unknown>,
            sourceFiles: string[],
            realPath: (filePath: string) => string = (filePath) => filePath,
            projectFiles: string[] = [],
            agentFails = false
        ) => {
            vi.spyOn(fs, 'existsSync').mockImplementation((filePath) =>
                [
                    getExtensionConfigPath('/test-project'),
                    getExtensionConfigPath(tmp),
                    path.resolve('/test-project'),
                    ...projectFiles.map((file) => path.resolve('/test-project', file)),
                    ...sourceFiles.flatMap((file) => [path.resolve(tmp, file), path.join(tmp, file)]),
                ].includes(filePath as string)
            );
            vi.spyOn(fs, 'realpathSync').mockImplementation(((filePath: string) =>
                realPath(filePath)) as unknown as typeof fs.realpathSync);
            vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
                if (filePath === getExtensionConfigPath('/test-project')) return JSON.stringify({ extensions: {} });
                if (filePath === getExtensionConfigPath(tmp)) {
                    return JSON.stringify({
                        extensions: { SFDC_EXT_X: { name: 'X', description: 'x', folder: 'x', ...entry } },
                    });
                }
                return '{}';
            });
            (prompts as unknown as { mockResolvedValueOnce: (value: any) => void }).mockResolvedValueOnce({
                operation: 'install',
            });
            (execFileSync as any).mockImplementation((file: string, args: string[] = []) => {
                if (agentFails && file === 'cursor-agent' && args[0] === '-p') throw new Error('agent failed');
            });
            return manageExtensions({
                projectDirectory: '/test-project',
                sourceGitUrl: SOURCE_GIT_URL,
                extensions: ['SFDC_EXT_X'],
            });
        };
        const expectRefused = (message: string) => {
            expect(console.error).toHaveBeenCalledWith(expect.anything(), expect.stringContaining(message));
            expect(fs.copySync).not.toHaveBeenCalled();
            expect(fs.writeFileSync).not.toHaveBeenCalledWith(
                getExtensionConfigPath('/test-project'),
                expect.stringContaining('SFDC_EXT_X')
            );
        };

        it('copies the install and uninstall instruction files into the project without overwriting', async () => {
            await install(
                {
                    installationInstructions: 'instructions/install-x.mdc',
                    uninstallationInstructions: 'instructions/uninstall-x.mjs',
                },
                ['instructions/install-x.mdc', 'instructions/uninstall-x.mjs']
            );

            for (const file of ['instructions/install-x.mdc', 'instructions/uninstall-x.mjs']) {
                expect(fs.copySync).toHaveBeenCalledWith(path.resolve(tmp, file), path.resolve('/test-project', file), {
                    overwrite: false,
                });
            }
        });

        it('copies the file a symlink in the source resolves to, inside the source', async () => {
            await install(
                { uninstallationInstructions: 'instructions/uninstall-x.mjs' },
                ['instructions/uninstall-x.mjs'],
                (filePath) => (filePath.endsWith('uninstall-x.mjs') ? `${tmp}/shared/real.mjs` : filePath)
            );

            expect(fs.copySync).toHaveBeenCalledWith(
                `${tmp}/shared/real.mjs`,
                path.resolve('/test-project', 'instructions/uninstall-x.mjs'),
                { overwrite: false }
            );
        });

        it('accepts a file name that starts with two dots', async () => {
            await install({ installationInstructions: '..notes/install-x.mdc' }, ['..notes/install-x.mdc']);

            expect(fs.copySync).toHaveBeenCalledWith(
                path.resolve(tmp, '..notes/install-x.mdc'),
                path.resolve('/test-project', '..notes/install-x.mdc'),
                { overwrite: false }
            );
        });

        it('skips an install instruction file the source does not contain', async () => {
            await install({ installationInstructions: 'instructions/install-x.mdc' }, []);

            expect(fs.copySync).not.toHaveBeenCalledWith(
                path.resolve(tmp, 'instructions/install-x.mdc'),
                expect.anything(),
                expect.anything()
            );
            expect(console.log).toHaveBeenCalledWith(
                expect.anything(),
                expect.stringContaining('X was installed successfully.')
            );
        });

        it('refuses an uninstall script the source does not contain, so nothing is copied', async () => {
            await install(
                {
                    installationInstructions: 'instructions/install-x.mdc',
                    uninstallationInstructions: 'instructions/uninstall-x.mjs',
                },
                ['instructions/install-x.mdc']
            );

            expectRefused('Uninstall script "instructions/uninstall-x.mjs" is missing');
        });

        it.each([
            ['outside the source and the project', '../../etc/outside.mjs'],
            ['outside the source only', '../test-project/outside.mjs'],
            ['outside the project only', `../sfnext-extensions-${MOCK_NOW}/outside.mjs`],
            ['the source root itself', '.'],
            ['the parent of the source', '..'],
            ['an absolute path', '/etc/outside.mjs'],
        ])('refuses an instruction path %s, so nothing is copied', async (_name, file) => {
            await install(
                { installationInstructions: 'instructions/install-x.mdc', uninstallationInstructions: file },
                ['instructions/install-x.mdc']
            );

            expectRefused('outside the project directory');
        });

        it('refuses a symlink that resolves outside the source, so nothing is copied', async () => {
            await install(
                { uninstallationInstructions: 'instructions/uninstall-x.mjs' },
                ['instructions/uninstall-x.mjs'],
                (filePath) => (filePath.endsWith('uninstall-x.mjs') ? '/etc/passwd' : filePath)
            );

            expectRefused('resolves outside the project directory');
        });

        it('refuses a destination below a project directory that is a symlink leading outside, so nothing is copied', async () => {
            await install(
                { uninstallationInstructions: 'instructions/uninstall-x.mjs' },
                ['instructions/uninstall-x.mjs'],
                (filePath) => (filePath.replace(/\\/g, '/').endsWith('/test-project/instructions') ? '/etc' : filePath),
                ['instructions']
            );

            expectRefused('would be written outside the project directory');
        });

        it('refuses a destination that passes through a symlink the extension folder just created', async () => {
            const projectInstructions = path.resolve('/test-project', 'instructions');
            await install(
                { uninstallationInstructions: 'instructions/uninstall-x.mjs' },
                ['instructions/uninstall-x.mjs'],
                (filePath) =>
                    // Only after the folder copy does the project's `instructions` lead outside.
                    vi.mocked(fs.copySync).mock.calls.length > 0 && filePath === projectInstructions
                        ? '/etc'
                        : filePath,
                ['instructions']
            );

            expect(console.error).toHaveBeenCalledWith(
                expect.anything(),
                expect.stringContaining('would be written outside the project directory')
            );
            expect(fs.copySync).toHaveBeenCalledTimes(1);
            expect(fs.writeFileSync).not.toHaveBeenCalledWith(
                getExtensionConfigPath('/test-project'),
                expect.stringContaining('SFDC_EXT_X')
            );
        });

        it('copies the extension folder from the source into the project', async () => {
            await install({}, []);

            expect(fs.copySync).toHaveBeenCalledWith(
                path.join(tmp, 'src', 'extensions', 'x'),
                path.resolve('/test-project/src/extensions/x')
            );
        });

        it('moves the extension files to their project paths once the folder is copied', async () => {
            await install({ files: ['docs/README-X.md'] }, []);

            expect(hoistExtensionFiles).toHaveBeenCalledWith(
                '/test-project',
                expect.objectContaining({ folder: 'x', files: ['docs/README-X.md'] })
            );
            expect(copyExtensionFilesFromSource).toHaveBeenCalledWith(
                tmp,
                '/test-project',
                expect.objectContaining({ folder: 'x', files: ['docs/README-X.md'] })
            );
            expect(vi.mocked(fs.copySync).mock.invocationCallOrder[0]).toBeLessThan(
                vi.mocked(copyExtensionFilesFromSource).mock.invocationCallOrder[0]
            );
            expect(vi.mocked(copyExtensionFilesFromSource).mock.invocationCallOrder[0]).toBeLessThan(
                vi.mocked(hoistExtensionFiles).mock.invocationCallOrder[0]
            );
            expect(fs.writeFileSync).toHaveBeenCalledWith(
                getExtensionConfigPath('/test-project'),
                expect.stringContaining('README-X.md')
            );
        });

        it('registers the installed extension as enabled, even when the source entry is opt-in', async () => {
            await install({ defaultOn: false }, []);

            const configWrite = vi
                .mocked(fs.writeFileSync)
                .mock.calls.find(([target]) => target === getExtensionConfigPath('/test-project'));
            expect(JSON.parse(configWrite?.[1] as string).extensions.SFDC_EXT_X).toMatchObject({
                defaultOn: false,
                enabled: true,
            });
        });

        it('moves no file into the project when the installation instructions fail', async () => {
            await install(
                { files: ['docs/README-X.md'], installationInstructions: 'instructions/install-x.mdc' },
                ['instructions/install-x.mdc'],
                (filePath) => filePath,
                [],
                true
            );

            expect(console.error).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('agent failed'));
            expect(hoistExtensionFiles).not.toHaveBeenCalled();
            expect(copyExtensionFilesFromSource).not.toHaveBeenCalled();
            expect(fs.writeFileSync).not.toHaveBeenCalledWith(
                getExtensionConfigPath('/test-project'),
                expect.stringContaining('SFDC_EXT_X')
            );
        });

        it.each([
            '../../package.json',
            '/etc/passwd',
            'docs//x.md',
            '..',
        ])('refuses the extension file %j, so nothing is copied or registered', async (file) => {
            await install({ files: [file] }, []);

            expectRefused('Extension file');
            expect(hoistExtensionFiles).not.toHaveBeenCalled();
            expect(copyExtensionFilesFromSource).not.toHaveBeenCalled();
        });

        it('copies nothing and runs nothing when the extension files are refused up front', async () => {
            vi.mocked(assertExtensionFilesInstallable).mockImplementationOnce(() => {
                throw new Error('Extension file "docs" is not a file');
            });

            await install({ files: ['docs'], installationInstructions: 'instructions/install-x.mdc' }, [
                'instructions/install-x.mdc',
            ]);

            expect(console.error).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('is not a file'));
            expect(assertExtensionFilesInstallable).toHaveBeenCalledWith(
                tmp,
                '/test-project',
                expect.objectContaining({ files: ['docs'] })
            );
            expect(fs.copySync).not.toHaveBeenCalled();
            expect(hoistExtensionFiles).not.toHaveBeenCalled();
            expect(fs.writeFileSync).not.toHaveBeenCalledWith(
                getExtensionConfigPath('/test-project'),
                expect.stringContaining('SFDC_EXT_X')
            );
        });

        it('does not register the extension when its files cannot be copied from the source', async () => {
            vi.mocked(copyExtensionFilesFromSource).mockImplementationOnce(() => {
                throw new Error('Extension file "docs/README-X.md" resolves outside the source project');
            });

            await install({ files: ['docs/README-X.md'] }, []);

            expect(console.error).toHaveBeenCalledWith(
                expect.anything(),
                expect.stringContaining('resolves outside the source project')
            );
            expect(hoistExtensionFiles).not.toHaveBeenCalled();
            expect(fs.writeFileSync).not.toHaveBeenCalledWith(
                getExtensionConfigPath('/test-project'),
                expect.stringContaining('SFDC_EXT_X')
            );
        });

        it('does not register the extension when its files cannot be moved', async () => {
            vi.mocked(hoistExtensionFiles).mockImplementationOnce(() => {
                throw new Error('Extension file "docs/README-X.md" would be written outside the project directory');
            });

            await install({ files: ['docs/README-X.md'] }, []);

            expect(console.error).toHaveBeenCalledWith(
                expect.anything(),
                expect.stringContaining('would be written outside the project directory')
            );
            expect(fs.writeFileSync).not.toHaveBeenCalledWith(
                getExtensionConfigPath('/test-project'),
                expect.stringContaining('SFDC_EXT_X')
            );
        });

        it.each([
            ['the extensions directory itself', '.'],
            ['the parent of the extensions directory', '..'],
            ['the project root', '../..'],
            ['outside the project', '../../../other'],
            ['a sibling of the extensions directory', '../x'],
            ['an absolute path', '/etc'],
        ])('refuses an extension folder that is %s, so nothing is copied or registered', async (_name, folder) => {
            await install({ folder }, []);

            expectRefused('outside the extensions directory');
        });

        it('refuses an extension folder that is a symlink resolving outside the source', async () => {
            await install({}, ['src/extensions/x'], (filePath) =>
                filePath.replace(/\\/g, '/').endsWith('src/extensions/x') ? '/etc' : filePath
            );

            expectRefused('Extension folder "x" resolves outside the extensions directory');
        });
    });

    it('should run install based on -i flag', async () => {
        // Mock project config as empty (no extensions installed yet)
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({ extensions: {} });
            }
            if (filePath === getExtensionConfigPath(`/tmp/sfnext-extensions-${MOCK_NOW}`)) {
                return JSON.stringify({
                    extensions: {
                        SFDC_EXT_STORE_LOCATOR: {
                            name: 'Store Locator',
                            description: 'Enables a shopper to find a store based on a given location.',
                            installationInstructions: 'instructions/install-store-locator.mdc',
                            uninstallationInstructions: 'instructions/uninstall-store-locator.mdc',
                            folder: 'store-locator',
                            dependencies: [],
                        },
                    },
                });
            }
            return '{}';
        });
        (prompts as unknown as { mockResolvedValueOnce: (value: any) => void }).mockResolvedValueOnce({
            operation: 'install',
        });
        (execFileSync as any).mockImplementation(() => {});
        await manageExtensions({
            projectDirectory: '/test-project',
            sourceGitUrl: SOURCE_GIT_URL,
            extensions: ['SFDC_EXT_STORE_LOCATOR'],
        });
        // verify the extension folder is copied to the project directory
        expect(fs.copySync).toHaveBeenCalledWith(
            path.join(`/tmp`, `sfnext-extensions-${MOCK_NOW}`, 'src', 'extensions', 'store-locator'),
            path.resolve(`/test-project`, 'src', 'extensions', 'store-locator')
        );
        // verify the cursor-agent command is executed
        expect(execFileSync).toHaveBeenCalledWith(
            'cursor-agent',
            [
                '-p',
                '--force',
                'Execute the steps specified in the installation instructions file: instructions/install-store-locator.mdc',
                '--output-format',
                'text',
            ],
            { cwd: '/test-project', stdio: 'inherit' }
        );
        // Use pathsEqual for cross-platform path comparison
        const rmSyncCalls = (fs.rmSync as any).mock.calls;
        expect(rmSyncCalls.length).toBe(1);
        expect(pathsEqual(rmSyncCalls[0][0], `/tmp/sfnext-extensions-${MOCK_NOW}`)).toBe(true);
        expect(rmSyncCalls[0][1]).toEqual({ recursive: true, force: true });
        // verify success message is logged
        expect(console.log).toHaveBeenCalledWith(
            expect.anything(),
            expect.stringContaining('Store Locator was installed successfully.')
        );
        expect(console.log).toHaveBeenCalledWith(
            expect.anything(),
            expect.stringContaining(
                'The following files were modified. The original files are still available in the same location with the ".original" extension:'
            )
        );
        expect(console.log).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('- index.tsx'));
        expect(console.log).toHaveBeenCalledWith(
            expect.anything(),
            expect.stringContaining('Installation completed successfully.')
        );
    });

    it('should honor the defaultOn flag', async () => {
        (prompts as unknown as { mockResolvedValueOnce: (value: any) => void }).mockResolvedValueOnce({
            operation: 'install',
        });
        (execFileSync as any).mockImplementation(() => {});
        await manageExtensions({
            projectDirectory: '/test-project',
        });
    });

    it('should error and exit if error occurs during installation', async () => {
        // Mock project config as empty (no extensions installed yet)
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({ extensions: {} });
            }
            if (filePath === getExtensionConfigPath(`/tmp/sfnext-extensions-${MOCK_NOW}`)) {
                return JSON.stringify({
                    extensions: {
                        SFDC_EXT_STORE_LOCATOR: {
                            name: 'Store Locator',
                            description: 'Enables a shopper to find a store based on a given location.',
                            installationInstructions: 'instructions/install-store-locator.mdc',
                            uninstallationInstructions: 'instructions/uninstall-store-locator.mdc',
                            folder: 'store-locator',
                            dependencies: [],
                        },
                    },
                });
            }
            return '{}';
        });
        (execFileSync as any).mockImplementation((file: string, args: string[]) => {
            if (file === 'cursor-agent' && args[0] === '-p') {
                throw new Error('error');
            }
            return '';
        });
        await manageExtensions({
            projectDirectory: '/test-project',
            install: true,
            sourceGitUrl: SOURCE_GIT_URL,
            extensions: ['SFDC_EXT_STORE_LOCATOR'],
        });
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('Error installing Store Locator. error')
        );
    });

    it('should skip LLM instructions if no installation instructions are found', async () => {
        // Mock project config as empty, source config has extension without installation instructions
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({ extensions: {} });
            }
            if (filePath === getExtensionConfigPath(`/tmp/sfnext-extensions-${MOCK_NOW}`)) {
                return JSON.stringify({
                    extensions: {
                        SFDC_EXT_STORE_LOCATOR: {
                            name: 'Store Locator',
                            description: 'Enables a shopper to find a store based on a given location.',
                            dependencies: [],
                        },
                    },
                });
            }
            return '{}';
        });
        await manageExtensions({
            projectDirectory: '/test-project',
            install: true,
            sourceGitUrl: SOURCE_GIT_URL,
            extensions: ['SFDC_EXT_STORE_LOCATOR'],
        });
        expect(execFileSync).not.toHaveBeenCalledWith(
            'cursor-agent',
            expect.arrayContaining(['-p']),
            expect.anything()
        );
    });

    it('should prompt and install dependencies when installing extension with missing dependencies', async () => {
        // Mock project config as empty, source has BOPIS depending on Store Locator
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({ extensions: {} });
            }
            if (filePath === getExtensionConfigPath(`/tmp/sfnext-extensions-${MOCK_NOW}`)) {
                return JSON.stringify({
                    extensions: {
                        SFDC_EXT_STORE_LOCATOR: {
                            name: 'Store Locator',
                            description: 'Enables a shopper to find a store based on a given location.',
                            folder: 'store-locator',
                            dependencies: [],
                        },
                        SFDC_EXT_BOPIS: {
                            name: 'BOPIS',
                            description: 'Buy Online Pickup In Store',
                            folder: 'bopis',
                            installationInstructions: 'instructions/install-bopis.mdc',
                            dependencies: ['SFDC_EXT_STORE_LOCATOR'],
                        },
                    },
                });
            }
            return '{}';
        });
        // Reset and mock prompts: first call for sourceGitUrl, second for confirmInstall
        (prompts as any).mockReset();
        let promptCallCount = 0;
        (prompts as any).mockImplementation(() => {
            promptCallCount++;
            if (promptCallCount === 1) return { sourceGitUrl: SOURCE_GIT_URL };
            return { confirmInstall: true };
        });
        (execFileSync as any).mockImplementation(() => {});
        await manageExtensions({
            projectDirectory: '/test-project',
            install: true,
            extensions: ['SFDC_EXT_BOPIS'],
        });
        // Should show dependency prompt
        expect(console.log).toHaveBeenCalledWith(
            expect.anything(),
            expect.stringContaining('requires the following dependencies')
        );
        expect(console.log).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('Store Locator'));
        // Should install both extensions (Store Locator first, then BOPIS)
        expect(fs.copySync).toHaveBeenCalledWith(
            path.join(`/tmp`, `sfnext-extensions-${MOCK_NOW}`, 'src', 'extensions', 'store-locator'),
            path.resolve(`/test-project`, 'src', 'extensions', 'store-locator')
        );
        expect(fs.copySync).toHaveBeenCalledWith(
            path.join(`/tmp`, `sfnext-extensions-${MOCK_NOW}`, 'src', 'extensions', 'bopis'),
            path.resolve(`/test-project`, 'src', 'extensions', 'bopis')
        );
    });

    it('should refuse to install an extension whose registered dependency is disabled, before copying anything', async () => {
        const source = {
            SFDC_EXT_STORE_LOCATOR: { name: 'Store Locator', folder: 'store-locator', dependencies: [] },
            SFDC_EXT_BOPIS: {
                name: 'BOPIS',
                folder: 'bopis',
                dependencies: ['SFDC_EXT_STORE_LOCATOR'],
            },
        };
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({
                    extensions: {
                        SFDC_EXT_STORE_LOCATOR: { ...source.SFDC_EXT_STORE_LOCATOR, enabled: false },
                    },
                });
            }
            if (filePath === getExtensionConfigPath(`/tmp/sfnext-extensions-${MOCK_NOW}`)) {
                return JSON.stringify({ extensions: source });
            }
            return '{}';
        });
        (prompts as any).mockReset();
        (prompts as any).mockResolvedValue({ sourceGitUrl: SOURCE_GIT_URL });

        await manageExtensions({
            projectDirectory: '/test-project',
            install: true,
            extensions: ['SFDC_EXT_BOPIS'],
        });

        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('BOPIS needs Store Locator, which is installed but disabled')
        );
        expect(fs.copySync).not.toHaveBeenCalled();
        expect(fs.writeFileSync).not.toHaveBeenCalled();
    });

    it('should install an extension whose registered dependency is enabled', async () => {
        const source = {
            SFDC_EXT_STORE_LOCATOR: { name: 'Store Locator', folder: 'store-locator', dependencies: [] },
            SFDC_EXT_BOPIS: { name: 'BOPIS', folder: 'bopis', dependencies: ['SFDC_EXT_STORE_LOCATOR'] },
        };
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({
                    extensions: { SFDC_EXT_STORE_LOCATOR: { ...source.SFDC_EXT_STORE_LOCATOR, enabled: true } },
                });
            }
            if (filePath === getExtensionConfigPath(`/tmp/sfnext-extensions-${MOCK_NOW}`)) {
                return JSON.stringify({ extensions: source });
            }
            return '{}';
        });
        (prompts as any).mockReset();
        (prompts as any).mockResolvedValue({ sourceGitUrl: SOURCE_GIT_URL });

        await manageExtensions({
            projectDirectory: '/test-project',
            install: true,
            extensions: ['SFDC_EXT_BOPIS'],
        });

        expect(fs.copySync).toHaveBeenCalledTimes(1);
        expect(fs.copySync).toHaveBeenCalledWith(
            path.join(`/tmp`, `sfnext-extensions-${MOCK_NOW}`, 'src', 'extensions', 'bopis'),
            path.resolve(`/test-project`, 'src', 'extensions', 'bopis')
        );
    });

    it('should not report the extension itself as a disabled dependency when it is registered but disabled', async () => {
        const source = {
            SFDC_EXT_BOPIS: { name: 'BOPIS', folder: 'bopis', dependencies: [] },
        };
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({ extensions: { SFDC_EXT_BOPIS: { ...source.SFDC_EXT_BOPIS, enabled: false } } });
            }
            if (filePath === getExtensionConfigPath(`/tmp/sfnext-extensions-${MOCK_NOW}`)) {
                return JSON.stringify({ extensions: source });
            }
            return '{}';
        });
        (prompts as any).mockReset();
        (prompts as any).mockResolvedValue({ sourceGitUrl: SOURCE_GIT_URL });

        await manageExtensions({
            projectDirectory: '/test-project',
            install: true,
            extensions: ['SFDC_EXT_BOPIS'],
        });

        expect(console.error).not.toHaveBeenCalledWith(
            expect.anything(),
            expect.stringContaining('installed but disabled')
        );
    });

    it('should abort install when user declines dependency install', async () => {
        // Mock project config as empty, source has BOPIS depending on Store Locator
        vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
            if (filePath === getExtensionConfigPath('/test-project')) {
                return JSON.stringify({ extensions: {} });
            }
            if (filePath === getExtensionConfigPath(`/tmp/sfnext-extensions-${MOCK_NOW}`)) {
                return JSON.stringify({
                    extensions: {
                        SFDC_EXT_STORE_LOCATOR: {
                            name: 'Store Locator',
                            description: 'Enables a shopper to find a store based on a given location.',
                            folder: 'store-locator',
                            dependencies: [],
                        },
                        SFDC_EXT_BOPIS: {
                            name: 'BOPIS',
                            description: 'Buy Online Pickup In Store',
                            folder: 'bopis',
                            dependencies: ['SFDC_EXT_STORE_LOCATOR'],
                        },
                    },
                });
            }
            return '{}';
        });
        // Reset and mock prompts: first call for sourceGitUrl, second for confirmInstall (declined)
        (prompts as any).mockReset();
        let promptCallCount = 0;
        (prompts as any).mockImplementation(() => {
            promptCallCount++;
            if (promptCallCount === 1) return { sourceGitUrl: SOURCE_GIT_URL };
            return { confirmInstall: false };
        });
        await manageExtensions({
            projectDirectory: '/test-project',
            install: true,
            extensions: ['SFDC_EXT_BOPIS'],
        });
        // Should show dependency prompt
        expect(console.log).toHaveBeenCalledWith(
            expect.anything(),
            expect.stringContaining('requires the following dependencies')
        );
        // Should abort
        expect(console.log).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('Installation aborted.'));
        // Should not copy any files
        expect(fs.copySync).not.toHaveBeenCalled();
    });

    it('should error and exit if no config is found', async () => {
        vi.spyOn(fs, 'existsSync').mockReturnValue(false);
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('exit');
        });
        await expect(manageExtensions({ projectDirectory: '/not-exist' })).rejects.toThrow('exit');
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('Extension config file not found')
        );
        exitSpy.mockRestore();
    });

    it('should create an extension', async () => {
        (prompts as unknown as { mockResolvedValueOnce: (value: any) => void }).mockResolvedValueOnce({
            extensionName: 'My Extension',
        });
        (prompts as unknown as { mockResolvedValueOnce: (value: any) => void }).mockResolvedValueOnce({
            extensionDescription: 'My Extension description',
        });
        await createExtension({ projectDirectory: '/test-project', name: '', description: '' });
        expect(fs.mkdirSync).toHaveBeenCalledWith(
            path.join('/test-project', 'src', 'extensions', 'my-extension', 'components'),
            { recursive: true }
        );
        expect(fs.mkdirSync).toHaveBeenCalledWith(
            path.join('/test-project', 'src', 'extensions', 'my-extension', 'locales'),
            { recursive: true }
        );
        expect(fs.mkdirSync).toHaveBeenCalledWith(
            path.join('/test-project', 'src', 'extensions', 'my-extension', 'hooks'),
            { recursive: true }
        );
        expect(fs.mkdirSync).toHaveBeenCalledWith(
            path.join('/test-project', 'src', 'extensions', 'my-extension', 'routes'),
            { recursive: true }
        );
        expect(fs.writeFileSync).toHaveBeenCalledWith(
            path.join('/test-project', 'src', 'extensions', 'my-extension', 'README.md'),
            `# My Extension\n\nMy Extension description`
        );

        // Get the second call (config.json write)
        const configWriteCall = (fs.writeFileSync as any).mock.calls[1];
        expect(configWriteCall[0]).toBe(path.join('/test-project', 'src', 'extensions', 'config.json'));

        // Parse and verify the JSON structure
        const writtenConfig = JSON.parse(configWriteCall[1]);
        expect(writtenConfig.extensions.SFDC_EXT_MY_EXTENSION).toEqual({
            name: 'My Extension',
            description: 'My Extension description',
            installationInstructions: '',
            uninstallationInstructions: '',
            folder: 'my-extension',
            dependencies: [],
        });
    });

    describe('required extensions', () => {
        const mockRegistry = (required: number | string[] | undefined) => {
            vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
                if (filePath === getExtensionConfigPath('/test-project')) {
                    return JSON.stringify({
                        required,
                        extensions: {
                            SFDC_EXT_A: { name: 'A', description: 'A', folder: 'a', dependencies: [] },
                            SFDC_EXT_B: { name: 'B', description: 'B', folder: 'b', dependencies: [] },
                        },
                    });
                }
                return '{}';
            });
        };

        it('does not count a retained disabled extension towards the active minimum', async () => {
            vi.spyOn(fs, 'readFileSync').mockImplementation((file) =>
                file === getExtensionConfigPath('/test-project')
                    ? JSON.stringify({
                          required: 1,
                          extensions: {
                              SFDC_EXT_A: { name: 'A', description: 'A', folder: 'a' },
                              SFDC_EXT_B: { name: 'B', description: 'B', folder: 'b', enabled: false },
                          },
                      })
                    : '{}'
            );
            await manageExtensions({ projectDirectory: '/test-project', uninstall: true, extensions: ['SFDC_EXT_A'] });
            expect(console.error).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:error]'),
                expect.stringContaining('requires at least 1 extension')
            );
            expect(trimExtensions).not.toHaveBeenCalled();
        });

        it('should refuse an uninstall that leaves fewer extensions than required, without deleting anything', async () => {
            mockRegistry(2);

            await manageExtensions({
                projectDirectory: '/test-project',
                uninstall: true,
                extensions: ['SFDC_EXT_A'],
            });

            expect(console.error).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:error]'),
                expect.stringContaining('requires at least 2 extension')
            );
            expect(fs.rmSync).not.toHaveBeenCalled();
            expect(trimExtensions).not.toHaveBeenCalled();
        });

        it('should refuse before asking about dependents when the dependents take the project below the minimum', async () => {
            vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
                if (filePath === getExtensionConfigPath('/test-project')) {
                    return JSON.stringify({
                        required: 2,
                        extensions: {
                            SFDC_EXT_A: { name: 'A', description: 'A', folder: 'a', dependencies: [] },
                            SFDC_EXT_B: { name: 'B', description: 'B', folder: 'b', dependencies: ['SFDC_EXT_A'] },
                            SFDC_EXT_C: { name: 'C', description: 'C', folder: 'c', dependencies: [] },
                        },
                    });
                }
                return '{}';
            });

            await manageExtensions({
                projectDirectory: '/test-project',
                uninstall: true,
                extensions: ['SFDC_EXT_A'],
            });

            expect(prompts).not.toHaveBeenCalled();
            expect(console.error).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:error]'),
                expect.stringContaining('requires at least 2 extension')
            );
            expect(trimExtensions).not.toHaveBeenCalled();
        });

        it('should uninstall down to the required minimum and keep the minimum in the registry', async () => {
            mockRegistry(1);

            await manageExtensions({
                projectDirectory: '/test-project',
                uninstall: true,
                extensions: ['SFDC_EXT_A'],
            });

            expect(trimExtensions).toHaveBeenCalledWith(
                '/test-project',
                { SFDC_EXT_B: true },
                expect.objectContaining({ required: 1 }),
                { strict: false, preserveEnabled: true }
            );
        });

        it('should refuse to uninstall a pinned extension, without deleting anything', async () => {
            mockRegistry(['SFDC_EXT_A']);

            await manageExtensions({
                projectDirectory: '/test-project',
                uninstall: true,
                extensions: ['SFDC_EXT_A'],
            });

            expect(console.error).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:error]'),
                expect.stringContaining('requires the extension SFDC_EXT_A')
            );
            expect(fs.rmSync).not.toHaveBeenCalled();
            expect(trimExtensions).not.toHaveBeenCalled();
        });

        it('should refuse an uninstall whose dependents include a pinned extension', async () => {
            vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
                if (filePath === getExtensionConfigPath('/test-project')) {
                    return JSON.stringify({
                        required: ['SFDC_EXT_B'],
                        extensions: {
                            SFDC_EXT_A: { name: 'A', description: 'A', folder: 'a', dependencies: [] },
                            SFDC_EXT_B: { name: 'B', description: 'B', folder: 'b', dependencies: ['SFDC_EXT_A'] },
                        },
                    });
                }
                return '{}';
            });

            await manageExtensions({
                projectDirectory: '/test-project',
                uninstall: true,
                extensions: ['SFDC_EXT_A'],
            });

            expect(prompts).not.toHaveBeenCalled();
            expect(console.error).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:error]'),
                expect.stringContaining('requires the extension SFDC_EXT_B')
            );
            expect(trimExtensions).not.toHaveBeenCalled();
        });

        it('should uninstall an extension that is not pinned and keep the list in the registry', async () => {
            mockRegistry(['SFDC_EXT_A']);

            await manageExtensions({
                projectDirectory: '/test-project',
                uninstall: true,
                extensions: ['SFDC_EXT_B'],
            });

            expect(trimExtensions).toHaveBeenCalledWith(
                '/test-project',
                { SFDC_EXT_A: true },
                expect.objectContaining({ required: ['SFDC_EXT_A'] }),
                { strict: false, preserveEnabled: true }
            );
        });

        it('should not offer a pinned extension in the uninstall prompt', async () => {
            mockRegistry(['SFDC_EXT_A']);
            (prompts as any).mockReset();
            (prompts as any).mockResolvedValueOnce({ selectedExtensions: ['SFDC_EXT_B'] });

            await manageExtensions({ projectDirectory: '/test-project', uninstall: true });

            expect(prompts).toHaveBeenCalledWith(
                expect.objectContaining({
                    name: 'selectedExtensions',
                    choices: [expect.objectContaining({ value: 'SFDC_EXT_B' })],
                })
            );
        });

        it('should say so instead of prompting when every installed extension is pinned', async () => {
            mockRegistry(['SFDC_EXT_A', 'SFDC_EXT_B']);

            await manageExtensions({ projectDirectory: '/test-project', uninstall: true });

            expect(prompts).not.toHaveBeenCalled();
            expect(console.error).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:error]'),
                expect.stringContaining('Every installed extension is required')
            );
            expect(trimExtensions).not.toHaveBeenCalled();
        });

        it('should not restrict uninstalls when the registry has no minimum', async () => {
            mockRegistry(undefined);

            await manageExtensions({
                projectDirectory: '/test-project',
                uninstall: true,
                extensions: ['SFDC_EXT_A', 'SFDC_EXT_B'],
            });

            expect(trimExtensions).toHaveBeenCalledWith('/test-project', {}, expect.any(Object), {
                strict: false,
                preserveEnabled: true,
            });
        });

        it('should refuse to scaffold an extension whose key is part of an existing key', async () => {
            vi.spyOn(fs, 'readFileSync').mockImplementation((filePath) => {
                if (filePath === getExtensionConfigPath('/test-project')) {
                    return JSON.stringify({
                        extensions: {
                            SFDC_EXT_MY_EXTENSION_PRO: { name: 'Pro', description: 'Pro', folder: 'pro' },
                        },
                    });
                }
                return '{}';
            });

            await createExtension({
                projectDirectory: '/test-project',
                name: 'My Extension',
                description: 'My Extension description',
            });

            expect(console.error).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:error]'),
                expect.stringContaining('SFDC_EXT_MY_EXTENSION is contained in SFDC_EXT_MY_EXTENSION_PRO')
            );
            expect(fs.mkdirSync).not.toHaveBeenCalled();
            expect(fs.writeFileSync).not.toHaveBeenCalled();
        });

        it('should keep top-level registry fields when scaffolding an extension', async () => {
            mockRegistry(1);

            await createExtension({
                projectDirectory: '/test-project',
                name: 'My Extension',
                description: 'My Extension description',
            });

            const configWrite = (fs.writeFileSync as any).mock.calls.find(
                ([target]: [string]) => target === getExtensionConfigPath('/test-project')
            );
            const written = JSON.parse(configWrite[1]);
            expect(written.required).toBe(1);
            expect(Object.keys(written.extensions)).toEqual(['SFDC_EXT_A', 'SFDC_EXT_B', 'SFDC_EXT_MY_EXTENSION']);
        });
    });

    it('should prevent invalid extension name', async () => {
        await createExtension({
            projectDirectory: '/test-project',
            name: 'My Extension$',
            description: 'My Extension description',
        });
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining(
                'Extension name can only contain alphanumeric characters, spaces, dashes, or underscores'
            )
        );
    });

    it('should prevent extension name that already exists', async () => {
        await createExtension({
            projectDirectory: '/test-project',
            name: 'Store Locator',
            description: 'Store Locator description',
        });
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('Extension "Store Locator" already exists')
        );
    });

    it('should prevent extension directory that already exists', async () => {
        await createExtension({
            projectDirectory: '/test-project',
            name: 'My Extension2',
            description: 'My Extension description',
        });
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('Extension directory my-extension2 already exists')
        );
    });

    /** List extensions test cases starts here */
    it('should list installed extensions', () => {
        listExtensions({ projectDirectory: '/test-project' });
        expect(console.log).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('Store Locator'));
    });
});
