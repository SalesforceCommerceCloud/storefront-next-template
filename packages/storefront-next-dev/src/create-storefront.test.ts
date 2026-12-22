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
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import { join, resolve, dirname, sep } from 'path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync, execSync } from 'child_process';
import prompts from 'prompts';
import trimExtensions, { trimCommerceBackend } from './extensibility/trim-extensions';
import { prepareForLocalDev } from './utils/local-dev-setup';

// The real template file — read once at import time using real node:fs (not the mocked fs-extra).
// Used to mock the fs.readFileSync call in tests and for the sync test at the bottom of this file.
const WORKSPACE_HBS_PATH = join(dirname(fileURLToPath(import.meta.url)), '../../template/pnpm-workspace.yaml.hbs');
const WORKSPACE_HBS_RAW = readFileSync(WORKSPACE_HBS_PATH, 'utf8');

// Mock external modules before importing the SUT
vi.spyOn(console, 'error').mockImplementation(() => {});
vi.spyOn(console, 'log').mockImplementation(() => {});
vi.spyOn(console, 'warn').mockImplementation(() => {});

// Mock local-dev-setup module
vi.mock('./utils/local-dev-setup', () => ({
    prepareForLocalDev: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('fs-extra', () => ({
    __esModule: true,
    default: {
        existsSync: vi.fn(),
        rmSync: vi.fn(),
        readFileSync: vi.fn(),
        writeFileSync: vi.fn(),
        copySync: vi.fn(),
        copyFileSync: vi.fn(),
    },
}));
vi.mock('./extensibility/trim-extensions', () => ({
    __esModule: true,
    default: vi.fn(),
    trimCommerceBackend: vi.fn(),
}));

// Create a flexible prompts mock that supports both direct mocking and inject-style behavior
let promptsInjectedValues: any[] = [];
let promptsCallCount = 0;

vi.mock('prompts', () => {
    return {
        default: Object.assign(
            vi.fn((options: any) => {
                // If we have injected values, use them in sequence
                if (promptsInjectedValues.length > 0 && promptsCallCount < promptsInjectedValues.length) {
                    const value = promptsInjectedValues[promptsCallCount];
                    promptsCallCount++;
                    // Return the value with the expected property name
                    if (options.name) {
                        return { [options.name]: value };
                    }
                    return value;
                }
                // Default fallback values
                return {
                    storefront: 'sfcc-storefront',
                    template: 'custom',
                    githubUrl: 'https://github.com/SalesforceCommerceCloud/storefront-next',
                    selectedExtensions: ['SFDC_EXT_STORE_LOCATOR'],
                    PUBLIC__app__commerce__api__clientId: '1234567890',
                    PUBLIC__app__commerce__api__organizationId: '0987654321',
                };
            }),
            {
                // Add inject method to simulate prompts.inject() behavior
                inject: (values: any[]) => {
                    promptsInjectedValues = values;
                    promptsCallCount = 0;
                },
            }
        ),
    };
});

vi.mock('child_process', () => ({
    execSync: vi.fn(),
    execFileSync: vi.fn(),
}));

let createStorefront: (args?: any) => Promise<void>;
let generateStorefront: typeof import('./create-storefront').createStorefront;
const exitMock = vi.fn();
// @ts-expect-error Needed for test hack
process.exit = exitMock;

describe('create-storefront', () => {
    let originalEnv: NodeJS.ProcessEnv;

    beforeEach(async () => {
        originalEnv = { ...process.env };
        vi.clearAllMocks();
        vi.resetAllMocks();
        // Reset injected values
        promptsInjectedValues = [];
        promptsCallCount = 0;
        // Dynamically import after mocks are in place
        ({ createStorefront: generateStorefront } = await import('./create-storefront'));
        // Existing suites focus on templates/extensions. Exercise the new required prompt separately.
        createStorefront = (args = {}) => generateStorefront({ commerceBackend: 'b2c', ...args });
    });

    afterEach(() => {
        process.env = originalEnv;
    });

    it('should abort if git is not installed', async () => {
        // Arrange
        vi.mocked(execSync).mockImplementation(() => {
            throw new Error('command not found: git');
        });

        await createStorefront().catch(() => {});

        expect(exitMock).toHaveBeenCalledWith(1);
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining(
                `git is not installed or found in your PATH. Install git before running this command`
            )
        );
    });

    it('should abort if storefront name is not provided', async () => {
        // Arrange
        vi.mocked(prompts as unknown as any).mockImplementation(() => {
            return { storefront: '' };
        });

        try {
            await createStorefront();
        } catch (e: any) {
            // because we mocked process.exit, the code will continue and the error will be caught by the try/catch block
            expect(e).toBeDefined();
        }
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('Storefront name is required')
        );
        expect(exitMock).toHaveBeenCalledWith(1);
    });

    it('should abort if user chooses a custom template but no URL was provided', async () => {
        // Arrange
        vi.mocked(prompts as unknown as any).mockImplementation(() => {
            return { template: 'custom', githubUrl: '' };
        });

        try {
            await createStorefront();
        } catch (e: any) {
            // because we mocked process.exit, the code will continue and the error will be caught by the try/catch block
            expect(e).toBeDefined();
        }
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('Github URL is required')
        );
        expect(exitMock).toHaveBeenCalledWith(1);
    });

    it('should clone the template into the storefront directory', async () => {
        // Arrange
        vi.mocked(execSync).mockImplementation(() => {
            return '';
        });
        vi.mocked(fs.existsSync).mockReturnValue(true as any);
        try {
            await createStorefront();
        } catch (e: any) {
            expect(e).toBeDefined();
        }
        // First call checks git is installed
        expect(execSync).toHaveBeenCalledWith('git --version', { stdio: 'ignore' });
        // Clone uses execFileSync with argument array to avoid shell injection
        expect(execFileSync).toHaveBeenCalledWith('git', [
            'clone',
            '--depth',
            '1',
            'https://github.com/SalesforceCommerceCloud/storefront-next',
            'sfcc-storefront',
        ]);
        expect(fs.rmSync).toHaveBeenCalledWith(join('sfcc-storefront', '.git'), { recursive: true, force: true });
    });

    it('should create storefront at outputDir/name when outputDir is provided', async () => {
        vi.mocked(execSync).mockImplementation(() => '');
        vi.mocked(fs.existsSync as any).mockImplementation((p: string) => {
            if (p.includes(join('src', 'extensions', 'config.json'))) return false;
            if (p.endsWith('.env.default')) return false;
            return true;
        });
        vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
            if (String(p).endsWith('config-meta.json')) return JSON.stringify({ configs: [] });
            return '';
        });

        await createStorefront({
            name: 'my-storefront',
            template: 'https://example.com/storefront-template.git',
            outputDir: '/tmp',
        });

        expect(execFileSync).toHaveBeenCalledWith('git', [
            'clone',
            '--depth',
            '1',
            'https://example.com/storefront-template.git',
            join('/tmp', 'my-storefront'),
        ]);
        expect(fs.rmSync).toHaveBeenCalledWith(join('/tmp', 'my-storefront', '.git'), {
            recursive: true,
            force: true,
        });
    });

    it('should use provided name and template without prompting for them', async () => {
        vi.mocked(execSync).mockImplementation(() => {
            return '';
        });
        vi.mocked(fs.existsSync as any).mockImplementation((path: string) => {
            if (path.includes(join('src', 'extensions', 'config.json'))) return false;
            if (path.endsWith('.env.default')) return false;
            return true;
        });
        vi.mocked(fs.readFileSync).mockImplementation((path: any) => {
            if (String(path).endsWith('config-meta.json')) {
                return JSON.stringify({ configs: [] });
            }
            return '';
        });

        await createStorefront({
            name: 'my-storefront',
            template: 'https://example.com/storefront-template.git',
        });

        expect(execFileSync).toHaveBeenCalledWith('git', [
            'clone',
            '--depth',
            '1',
            'https://example.com/storefront-template.git',
            'my-storefront',
        ]);
        expect(prompts).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'storefront' }));
        expect(prompts).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'template' }));
    });

    it('should pass --branch to git clone when templateBranch is provided', async () => {
        vi.mocked(fs.existsSync as any).mockImplementation((path: string) => {
            if (path.includes(join('src', 'extensions', 'config.json'))) return false;
            if (path.endsWith('.env.default')) return false;
            return true;
        });
        vi.mocked(fs.readFileSync).mockImplementation((path: any) => {
            if (String(path).endsWith('config-meta.json')) {
                return JSON.stringify({ configs: [] });
            }
            return '';
        });

        await createStorefront({
            name: 'my-storefront',
            template: 'https://example.com/storefront-template.git',
            templateBranch: 'release-0.2.x',
        });

        expect(execFileSync).toHaveBeenCalledWith('git', [
            'clone',
            '--depth',
            '1',
            '--branch',
            'release-0.2.x',
            'https://example.com/storefront-template.git',
            'my-storefront',
        ]);
    });

    it('should abort if templateBranch is an empty string', async () => {
        await createStorefront({
            name: 'my-storefront',
            template: 'https://example.com/storefront-template.git',
            templateBranch: '',
        }).catch(() => {});

        expect(exitMock).toHaveBeenCalledWith(1);
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('--template-branch cannot be empty')
        );
    });

    it('should abort if templateBranch is a whitespace string', async () => {
        await createStorefront({
            name: 'my-storefront',
            template: 'https://example.com/storefront-template.git',
            templateBranch: '   ',
        }).catch(() => {});

        expect(exitMock).toHaveBeenCalledWith(1);
        expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('[sfnext:error]'),
            expect.stringContaining('--template-branch cannot be empty')
        );
    });

    it('should configure extensions', async () => {
        // Arrange
        vi.mocked(fs.existsSync).mockReturnValue(true as any);
        vi.mocked(fs.readFileSync).mockReturnValue(
            JSON.stringify({
                extensions: {
                    SFDC_EXT_STORE_LOCATOR: {
                        name: 'Store Locator',
                        description: 'Enables a shopper to find a store based on a given location.',
                    },
                },
            })
        );
        try {
            await createStorefront({});
        } catch (e: any) {
            expect(e).toBeDefined();
        }
        expect(trimExtensions).toHaveBeenCalledWith(
            'sfcc-storefront',
            { SFDC_EXT_STORE_LOCATOR: true },
            {
                extensions: {
                    SFDC_EXT_STORE_LOCATOR: {
                        name: 'Store Locator',
                        description: 'Enables a shopper to find a store based on a given location.',
                    },
                },
            }
        );
    });

    it('should configure config overrides', async () => {
        // Arrange
        vi.mocked(fs.existsSync as any).mockImplementation((path: string) => {
            if (path.endsWith('config.json')) return false;
            return true;
        });
        vi.mocked(fs.readFileSync).mockImplementation((path: any) => {
            if (path.endsWith('config-meta.json')) {
                return JSON.stringify({
                    configs: [
                        {
                            name: 'SLAS Client ID',
                            key: 'PUBLIC__app__commerce__api__clientId',
                        },
                        {
                            name: 'Organization ID',
                            key: 'PUBLIC__app__commerce__api__organizationId',
                        },
                    ],
                });
            } else if (path.endsWith('.env.default')) {
                return 'PUBLIC__app__commerce__api__clientId=0000000000';
            }
            return '';
        });
        await createStorefront();
        expect(fs.writeFileSync).toHaveBeenCalledWith(
            join('sfcc-storefront', '.env'),
            'PUBLIC__app__commerce__api__clientId=1234567890'
        );
    });

    // Regression (W-23649139): Site ID must not be an independent create-storefront
    // answer. defaultSiteId and commerce.sites are one configuration unit — a bare id
    // typed into a prompt could drift out of the pinned commerce.sites array and abort
    // startup (app-config.server.ts validates membership). config-meta.json therefore
    // no longer lists PUBLIC__app__defaultSiteId, so the site unit ships verbatim from
    // .env.default and the generated .env stays internally consistent.
    it('does not prompt for Site ID, keeping defaultSiteId within commerce.sites', async () => {
        const SITES =
            '[{"id":"MarketStreet","defaultLocale":"en-US","defaultCurrency":"USD","supportedLocales":[{"id":"en-US","preferredCurrency":"USD"}],"supportedCurrencies":["USD"]}]';
        vi.mocked(fs.existsSync as any).mockImplementation((p: string) => {
            if (String(p).endsWith('.git')) return false;
            if (String(p).includes('config.json')) return false;
            return true;
        });
        vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
            if (String(p).endsWith('config-meta.json')) {
                // Mirrors the shipped config-meta.json: creds only, no Site ID entry.
                return JSON.stringify({
                    configs: [
                        { name: 'SLAS Client ID', key: 'PUBLIC__app__commerce__api__clientId' },
                        { name: 'Organization ID', key: 'PUBLIC__app__commerce__api__organizationId' },
                        { name: 'Short Code', key: 'PUBLIC__app__commerce__api__shortCode' },
                    ],
                });
            }
            if (String(p).endsWith('.env.default')) {
                return [
                    'PUBLIC__app__commerce__api__clientId=default-id',
                    'PUBLIC__app__defaultSiteId=MarketStreet',
                    `PUBLIC__app__commerce__sites=${SITES}`,
                ].join('\n');
            }
            return '';
        });

        await createStorefront({ name: 'my-storefront', template: 'https://example.com/template.git' });

        // The interview never asks for the site.
        expect(prompts).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'PUBLIC__app__defaultSiteId' }));

        // The generated .env preserves the site unit verbatim: defaultSiteId names an
        // id present in commerce.sites, so it boots cleanly.
        const envCall = vi.mocked(fs.writeFileSync).mock.calls.find(([f]) => String(f).endsWith('.env'));
        expect(envCall).toBeDefined();
        const envContent = String(envCall?.[1] ?? '');
        const siteId = envContent.match(/^PUBLIC__app__defaultSiteId=(.+)$/m)?.[1];
        const sitesLine = envContent.match(/^PUBLIC__app__commerce__sites=(.+)$/m)?.[1];
        expect(siteId).toBe('MarketStreet');
        const siteIds = JSON.parse(sitesLine ?? '[]').map((s: { id: string }) => s.id);
        expect(siteIds).toContain(siteId);
    });

    describe('extension dependencies (using prompts.inject simulation)', () => {
        const extensionConfigWithDependencies = {
            extensions: {
                SFDC_EXT_STORE_LOCATOR: {
                    name: 'Store Locator',
                    description: 'Enables a shopper to find a store based on a given location.',
                    dependencies: [],
                },
                SFDC_EXT_BOPIS: {
                    name: 'Buy Online Pickup In Store',
                    description:
                        'Enables a shopper to order online and pick up their order at a physical store. Requires the Store Locator extension to be installed.',
                    dependencies: ['SFDC_EXT_STORE_LOCATOR'],
                },
            },
        };

        it('should auto-add missing dependencies when extension with dependencies is selected', async () => {
            // Simulate user interaction: inject answers in sequence
            // 1. storefront name, 2. template selection, 3. github URL, 4. extension selection
            (prompts as any).inject([
                'my-storefront', // storefront name
                'custom', // template selection
                'https://github.com/SalesforceCommerceCloud/storefront-next', // github URL
                ['SFDC_EXT_BOPIS'], // Only BOPIS selected (not Store Locator)
            ]);

            vi.mocked(fs.existsSync).mockReturnValue(true as any);
            vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify(extensionConfigWithDependencies));

            try {
                await createStorefront({});
            } catch (e: any) {
                expect(e).toBeDefined();
            }

            // trimExtensions should be called with BOTH Store Locator and BOPIS enabled
            // because Store Locator was auto-added as a dependency
            expect(trimExtensions).toHaveBeenCalledWith(
                'my-storefront',
                { SFDC_EXT_STORE_LOCATOR: true, SFDC_EXT_BOPIS: true },
                { extensions: extensionConfigWithDependencies.extensions }
            );
        });

        it('should log warning when dependencies are auto-added', async () => {
            // Simulate user selecting only BOPIS
            (prompts as any).inject([
                'my-storefront',
                'custom',
                'https://github.com/SalesforceCommerceCloud/storefront-next',
                ['SFDC_EXT_BOPIS'], // Only BOPIS selected
            ]);

            vi.mocked(fs.existsSync).mockReturnValue(true as any);
            vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify(extensionConfigWithDependencies));

            try {
                await createStorefront({});
            } catch {
                // Expected
            }

            // Should log a warning about the auto-added dependency
            expect(console.warn).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:warn]'),
                expect.stringContaining('Store Locator')
            );
            expect(console.warn).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:warn]'),
                expect.stringContaining('automatically added')
            );
        });

        it('should include all dependencies when extension is selected along with its dependencies', async () => {
            // Simulate user selecting BOTH BOPIS and Store Locator
            (prompts as any).inject([
                'my-storefront',
                'custom',
                'https://github.com/SalesforceCommerceCloud/storefront-next',
                ['SFDC_EXT_STORE_LOCATOR', 'SFDC_EXT_BOPIS'], // Both selected
            ]);

            vi.mocked(fs.existsSync).mockReturnValue(true as any);
            vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify(extensionConfigWithDependencies));

            try {
                await createStorefront({});
            } catch {
                // Expected
            }

            // trimExtensions should be called with both enabled (no auto-add needed)
            expect(trimExtensions).toHaveBeenCalledWith(
                'my-storefront',
                { SFDC_EXT_STORE_LOCATOR: true, SFDC_EXT_BOPIS: true },
                { extensions: extensionConfigWithDependencies.extensions }
            );
        });

        it('should abort if circular dependency is detected', async () => {
            const circularConfig = {
                extensions: {
                    SFDC_EXT_A: {
                        name: 'Extension A',
                        description: 'Extension A',
                        dependencies: ['SFDC_EXT_B'],
                    },
                    SFDC_EXT_B: {
                        name: 'Extension B',
                        description: 'Extension B',
                        dependencies: ['SFDC_EXT_A'],
                    },
                },
            };

            // Simulate user interaction
            (prompts as any).inject([
                'my-storefront',
                'custom',
                'https://github.com/SalesforceCommerceCloud/storefront-next',
                ['SFDC_EXT_A'],
            ]);

            vi.mocked(fs.existsSync).mockReturnValue(true as any);
            vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify(circularConfig));

            try {
                await createStorefront({});
            } catch {
                // Expected
            }

            expect(exitMock).toHaveBeenCalledWith(1);
            expect(console.error).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:error]'),
                expect.stringContaining('Circular dependency detected')
            );
        });

        it('should handle 3-layer transitive dependency chain', async () => {
            // Test with a 3-layer chain: BOPIS -> Store Locator -> Base Maps
            const threeLayerConfig = {
                extensions: {
                    SFDC_EXT_BASE_MAPS: {
                        name: 'Base Maps',
                        description: 'Core mapping functionality',
                        dependencies: [],
                    },
                    SFDC_EXT_STORE_LOCATOR: {
                        name: 'Store Locator',
                        description: 'Enables a shopper to find a store based on a given location.',
                        dependencies: ['SFDC_EXT_BASE_MAPS'],
                    },
                    SFDC_EXT_BOPIS: {
                        name: 'Buy Online Pickup In Store',
                        description:
                            'Enables a shopper to order online and pick up their order at a physical store. Requires the Store Locator extension to be installed.',
                        dependencies: ['SFDC_EXT_STORE_LOCATOR'],
                    },
                },
            };

            // User only selects BOPIS
            (prompts as any).inject([
                'my-storefront',
                'custom',
                'https://github.com/SalesforceCommerceCloud/storefront-next',
                ['SFDC_EXT_BOPIS'], // Only BOPIS selected
            ]);

            vi.mocked(fs.existsSync).mockReturnValue(true as any);
            vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify(threeLayerConfig));

            try {
                await createStorefront({});
            } catch {
                // Expected
            }

            // All three extensions should be enabled (transitive resolution)
            expect(trimExtensions).toHaveBeenCalledWith(
                'my-storefront',
                {
                    SFDC_EXT_BASE_MAPS: true,
                    SFDC_EXT_STORE_LOCATOR: true,
                    SFDC_EXT_BOPIS: true,
                },
                { extensions: threeLayerConfig.extensions }
            );
        });
    });

    describe('required extensions', () => {
        const registry = (extra: Record<string, unknown> = {}) => ({
            required: 1,
            extensions: {
                SFDC_EXT_A: { name: 'Extension A', description: 'A', defaultOn: false },
                SFDC_EXT_B: { name: 'Extension B', description: 'B', defaultOn: false },
            },
            ...extra,
        });

        const mockRegistry = (config: unknown) => {
            vi.mocked(fs.existsSync).mockImplementation((p: any) => {
                if (String(p).endsWith('.git')) return false;
                if (String(p).endsWith('.env.default')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
                if (String(p).endsWith(join('extensions', 'config.json'))) return JSON.stringify(config);
                if (String(p).endsWith('config-meta.json')) return JSON.stringify({ configs: [] });
                return '';
            });
        };

        it('should abort --defaults when fewer extensions are on by default than required', async () => {
            mockRegistry(registry());

            try {
                await createStorefront({ name: 'my-storefront', template: 'file:///local/template', defaults: true });
            } catch {
                // process.exit is mocked and may let execution continue
            }

            expect(exitMock).toHaveBeenCalledWith(1);
            expect(console.error).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:error]'),
                expect.stringContaining('requires at least 1 extension')
            );
            expect(trimExtensions).not.toHaveBeenCalled();
        });

        it('should accept --defaults when enough extensions are on by default and pass the minimum on', async () => {
            const config = registry();
            config.extensions.SFDC_EXT_A.defaultOn = true;
            mockRegistry(config);

            await createStorefront({ name: 'my-storefront', template: 'file:///local/template', defaults: true });

            expect(exitMock).not.toHaveBeenCalled();
            expect(trimExtensions).toHaveBeenCalledWith(
                'my-storefront',
                { SFDC_EXT_A: true },
                { extensions: config.extensions, required: 1 }
            );
        });

        it('should require the minimum in the extension prompt', async () => {
            mockRegistry(registry());
            (prompts as any).inject(['my-storefront', 'custom', 'https://example.com/t.git', ['SFDC_EXT_B']]);

            try {
                await createStorefront({});
            } catch {
                // Expected
            }

            expect(prompts).toHaveBeenCalledWith(expect.objectContaining({ name: 'selectedExtensions', min: 1 }));
        });

        it('should not set a prompt minimum when the registry has none', async () => {
            mockRegistry(registry({ required: undefined }));
            (prompts as any).inject(['my-storefront', 'custom', 'https://example.com/t.git', ['SFDC_EXT_B']]);

            try {
                await createStorefront({});
            } catch {
                // Expected
            }

            const extensionPrompt = vi
                .mocked(prompts)
                .mock.calls.map(([options]) => options as any)
                .find((options) => options.name === 'selectedExtensions');
            expect(extensionPrompt).toBeDefined();
            expect(extensionPrompt.min).toBeUndefined();
        });

        describe('pinned extensions', () => {
            const pinnedRegistry = () => ({
                required: ['SFDC_EXT_A'],
                extensions: {
                    SFDC_EXT_A: { name: 'Extension A', description: 'A', defaultOn: false },
                    SFDC_EXT_B: { name: 'Extension B', description: 'B', defaultOn: false },
                },
            });

            it('should always enable a pinned extension with --defaults, even when it is not on by default', async () => {
                const config = pinnedRegistry();
                mockRegistry(config);

                await createStorefront({ name: 'my-storefront', template: 'file:///local/template', defaults: true });

                expect(exitMock).not.toHaveBeenCalled();
                expect(trimExtensions).toHaveBeenCalledWith(
                    'my-storefront',
                    { SFDC_EXT_A: true },
                    { extensions: config.extensions, required: ['SFDC_EXT_A'] }
                );
            });

            it('should preselect a pinned extension in the prompt and not set a prompt minimum', async () => {
                mockRegistry(pinnedRegistry());
                (prompts as any).inject(['my-storefront', 'custom', 'https://example.com/t.git', ['SFDC_EXT_A']]);

                try {
                    await createStorefront({});
                } catch {
                    // Expected
                }

                const extensionPrompt = vi
                    .mocked(prompts)
                    .mock.calls.map(([options]) => options as any)
                    .find((options) => options.name === 'selectedExtensions');
                expect(extensionPrompt.min).toBeUndefined();
                expect(extensionPrompt.choices).toEqual([
                    expect.objectContaining({ value: 'SFDC_EXT_A', selected: true }),
                    expect.objectContaining({ value: 'SFDC_EXT_B', selected: false }),
                ]);
            });

            it('should add a pinned extension back when the selection leaves it out, and say so', async () => {
                const config = pinnedRegistry();
                mockRegistry(config);
                (prompts as any).inject(['my-storefront', 'custom', 'https://example.com/t.git', ['SFDC_EXT_B']]);

                try {
                    await createStorefront({});
                } catch {
                    // Expected
                }

                expect(exitMock).not.toHaveBeenCalled();
                expect(console.warn).toHaveBeenCalledWith(
                    expect.stringContaining('[sfnext:warn]'),
                    expect.stringContaining('Extension A is required and has been automatically added')
                );
                expect(trimExtensions).toHaveBeenCalledWith(
                    'my-storefront',
                    { SFDC_EXT_B: true, SFDC_EXT_A: true },
                    { extensions: config.extensions, required: ['SFDC_EXT_A'] }
                );
            });

            it('should not take an inherited object property for a registered extension', async () => {
                mockRegistry({ ...pinnedRegistry(), required: ['constructor'] });

                try {
                    await createStorefront({
                        name: 'my-storefront',
                        template: 'file:///local/template',
                        defaults: true,
                    });
                } catch {
                    // process.exit is mocked and may let execution continue
                }

                expect(exitMock).toHaveBeenCalledWith(1);
                expect(console.error).toHaveBeenCalledWith(
                    expect.stringContaining('[sfnext:error]'),
                    expect.stringContaining('requires the extension constructor')
                );
                expect(trimExtensions).not.toHaveBeenCalled();
            });

            it('should abort when the list names an extension the registry does not have', async () => {
                const config = { ...pinnedRegistry(), required: ['SFDC_EXT_MISSING'] };
                mockRegistry(config);

                try {
                    await createStorefront({
                        name: 'my-storefront',
                        template: 'file:///local/template',
                        defaults: true,
                    });
                } catch {
                    // process.exit is mocked and may let execution continue
                }

                expect(exitMock).toHaveBeenCalledWith(1);
                expect(console.error).toHaveBeenCalledWith(
                    expect.stringContaining('[sfnext:error]'),
                    expect.stringContaining('requires the extension SFDC_EXT_MISSING')
                );
                expect(trimExtensions).not.toHaveBeenCalled();
            });
        });

        it('should abort when the selection is below the minimum and not trim', async () => {
            mockRegistry(registry());
            (prompts as any).inject(['my-storefront', 'custom', 'https://example.com/t.git', []]);

            try {
                await createStorefront({});
            } catch {
                // Expected
            }

            expect(exitMock).toHaveBeenCalledWith(1);
            expect(trimExtensions).not.toHaveBeenCalled();
        });

        it('should abort when two extension keys overlap', async () => {
            mockRegistry({
                extensions: {
                    SFDC_EXT_GRAPHQL: { name: 'Short', description: 'x' },
                    SFDC_EXT_GRAPHQL_TRANSPORT_HTTP: { name: 'Long', description: 'x' },
                },
            });
            (prompts as any).inject(['my-storefront', 'custom', 'https://example.com/t.git', []]);

            try {
                await createStorefront({});
            } catch {
                // Expected
            }

            expect(exitMock).toHaveBeenCalledWith(1);
            expect(console.error).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:error]'),
                expect.stringContaining('Extension configuration error')
            );
            expect(trimExtensions).not.toHaveBeenCalled();
        });
    });

    describe('local development setup (file:// templates)', () => {
        beforeEach(() => {
            // Clear the localDevSetup mock before each test in this block
            vi.mocked(prepareForLocalDev).mockClear();
        });

        it('should call prepareForLocalDev when template starts with file://', async () => {
            // Simulate user selecting a file:// template
            (prompts as any).inject([
                'my-storefront',
                'custom',
                'file:///Users/dev/monorepo/packages/template', // file:// URL
                [], // no extensions
            ]);

            vi.mocked(fs.existsSync).mockImplementation((path: any) => {
                if (path.endsWith('config.json')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ configs: [] }));

            try {
                await createStorefront({});
            } catch {
                // Expected due to mock limitations
            }

            // prepareForLocalDev should have been called
            // sourcePackagesDir is derived as path.dirname of the template path
            expect(prepareForLocalDev).toHaveBeenCalledWith({
                projectDirectory: 'my-storefront',
                sourcePackagesDir: '/Users/dev/monorepo/packages',
            });
        });

        it('should call prepareForLocalDev when localPackagesDir option is provided', async () => {
            // Simulate user selecting a regular GitHub template
            (prompts as any).inject([
                'my-storefront',
                'custom',
                'https://github.com/SalesforceCommerceCloud/storefront-next',
                [], // no extensions
            ]);

            vi.mocked(fs.existsSync).mockImplementation((path: any) => {
                if (path.endsWith('config.json')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ configs: [] }));

            try {
                await createStorefront({
                    localPackagesDir: '/custom/packages/path',
                });
            } catch {
                // Expected due to mock limitations
            }

            // prepareForLocalDev should have been called with the provided path
            expect(prepareForLocalDev).toHaveBeenCalledWith({
                projectDirectory: 'my-storefront',
                sourcePackagesDir: '/custom/packages/path',
            });
        });

        it('should NOT call prepareForLocalDev for regular GitHub templates without localPackagesDir', async () => {
            // Simulate user selecting a regular GitHub template
            (prompts as any).inject([
                'my-storefront',
                'custom',
                'https://github.com/SalesforceCommerceCloud/storefront-next',
                [], // no extensions
            ]);

            vi.mocked(fs.existsSync).mockImplementation((path: any) => {
                if (path.endsWith('config.json')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ configs: [] }));

            try {
                await createStorefront({});
            } catch {
                // Expected due to mock limitations
            }

            // prepareForLocalDev should NOT have been called
            expect(prepareForLocalDev).not.toHaveBeenCalled();
        });

        it('should derive sourcePackagesDir from file:// template path', async () => {
            // Simulate user selecting a file:// template from a deep path
            (prompts as any).inject([
                'my-storefront',
                'custom',
                'file:///home/user/workspace/storefront-next/packages/template',
                [], // no extensions
            ]);

            vi.mocked(fs.existsSync).mockImplementation((path: any) => {
                if (path.endsWith('config.json')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ configs: [] }));

            try {
                await createStorefront({});
            } catch {
                // Expected due to mock limitations
            }

            // sourcePackagesDir should be the parent directory of the template
            expect(prepareForLocalDev).toHaveBeenCalledWith({
                projectDirectory: 'my-storefront',
                sourcePackagesDir: '/home/user/workspace/storefront-next/packages',
            });
        });

        it('should prefer localPackagesDir over derived path from file:// URL', async () => {
            // Simulate user selecting a file:// template but also providing localPackagesDir
            (prompts as any).inject([
                'my-storefront',
                'custom',
                'file:///Users/dev/template-solo-repo',
                [], // no extensions
            ]);

            vi.mocked(fs.existsSync).mockImplementation((path: any) => {
                if (path.endsWith('config.json')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ configs: [] }));

            try {
                await createStorefront({
                    localPackagesDir: '/override/packages/path',
                });
            } catch {
                // Expected due to mock limitations
            }

            // Should use the provided localPackagesDir, not the derived one
            expect(prepareForLocalDev).toHaveBeenCalledWith({
                projectDirectory: 'my-storefront',
                sourcePackagesDir: '/override/packages/path',
            });
        });
    });

    describe('non-git local directory copy', () => {
        it('should use fs.copySync instead of git clone for a non-git file:// path', async () => {
            vi.mocked(fs.existsSync).mockImplementation((p: any) => {
                // .git inside the source template does NOT exist → non-git directory
                if (String(p).endsWith('.git')) return false;
                // config.json and .env.default do not exist for this test
                if (String(p).includes('config.json') || String(p).endsWith('.env.default')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
                if (String(p).endsWith('config-meta.json')) return JSON.stringify({ configs: [] });
                return '';
            });

            await createStorefront({
                name: 'my-storefront',
                template: 'file:///local/non-git/template',
                defaults: true,
            });

            expect(fs.copySync).toHaveBeenCalledWith(
                resolve('/local/non-git/template'),
                'my-storefront',
                expect.objectContaining({ filter: expect.any(Function) })
            );
            expect(execFileSync).not.toHaveBeenCalledWith('git', expect.arrayContaining(['clone']));
        });

        it('should use git clone for a file:// path that IS a git repo', async () => {
            vi.mocked(fs.existsSync).mockImplementation((p: any) => {
                // .git inside source template EXISTS → git repo
                if (String(p) === join(resolve('/local/git/template'), '.git')) return true;
                if (String(p).endsWith('.git')) return false;
                if (String(p).includes('config.json') || String(p).endsWith('.env.default')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
                if (String(p).endsWith('config-meta.json')) return JSON.stringify({ configs: [] });
                return '';
            });

            await createStorefront({
                name: 'my-storefront',
                template: 'file:///local/git/template',
                defaults: true,
            });

            expect(execFileSync).toHaveBeenCalledWith('git', [
                'clone',
                '--depth',
                '1',
                resolve('/local/git/template'),
                'my-storefront',
            ]);
            expect(fs.copySync).not.toHaveBeenCalled();
        });

        it.each([
            resolve('local', 'template'),
            `.${sep}local${sep}template`,
            `..${sep}local${sep}template`,
        ])('should treat %s as a local path', async (template) => {
            vi.mocked(fs.existsSync).mockImplementation((p: any) => {
                if (String(p).endsWith('.git')) return false;
                if (String(p).includes('config.json') || String(p).endsWith('.env.default')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
                if (String(p).endsWith('config-meta.json')) return JSON.stringify({ configs: [] });
                return '';
            });

            await createStorefront({
                name: 'my-storefront',
                template,
                defaults: true,
            });

            // Local non-git paths should be copied rather than cloned.
            expect(fs.copySync).toHaveBeenCalledWith(
                resolve(template),
                'my-storefront',
                expect.objectContaining({ filter: expect.any(Function) })
            );
            expect(execFileSync).not.toHaveBeenCalledWith('git', expect.arrayContaining(['clone']));
        });
    });

    describe('standalone project setup (pnpm-workspace.yaml)', () => {
        it('should warn if the template is missing pnpm-workspace.yaml', async () => {
            vi.mocked(fs.existsSync as any).mockImplementation((p: string) => {
                const s = String(p);
                if (s.endsWith('pnpm-workspace.yaml')) return false;
                if (s.endsWith('pnpm-workspace.yaml.hbs')) return false;
                if (s.endsWith('.git')) return false;
                if (s.includes(join('src', 'extensions', 'config.json'))) return false;
                if (s.endsWith('.env.default')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
                if (String(p).endsWith('config-meta.json')) return JSON.stringify({ configs: [] });
                return '';
            });

            await createStorefront({
                name: 'my-storefront',
                template: 'https://example.com/template.git',
                defaults: true,
            });

            expect(console.warn).toHaveBeenCalledWith(
                expect.anything(),
                expect.stringContaining('pnpm-workspace.yaml')
            );
        });
    });

    describe('template origin metadata (storefrontNext)', () => {
        it('should surface the template release label in the banner when present', async () => {
            vi.mocked(fs.existsSync).mockImplementation((p: any) => {
                if (String(p).endsWith('.git')) return false;
                if (String(p).includes('config.json')) return false;
                if (String(p).endsWith('.env.default')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
                if (String(p).endsWith('config-meta.json')) return JSON.stringify({ configs: [] });
                // The generated project's package.json carries the stamp (it survives
                // the .git strip because it lives in the template's own package.json).
                if (String(p).endsWith('package.json')) {
                    return JSON.stringify({
                        name: 'my-storefront',
                        storefrontNext: {
                            templateRelease: 'June 2026',
                            templateVersion: '2026.6.0',
                            minSdkVersion: '1.1.0',
                        },
                    });
                }
                return '';
            });

            await createStorefront({
                name: 'my-storefront',
                template: 'https://example.com/template.git',
                defaults: true,
            });

            // Banner is logged via logger.info; assert the release label appears.
            expect(console.log).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('June 2026'));
            // No warning about missing origin metadata.
            expect(console.warn).not.toHaveBeenCalledWith(expect.anything(), expect.stringContaining('storefrontNext'));
        });

        it('should warn when the template has no storefrontNext origin metadata', async () => {
            vi.mocked(fs.existsSync).mockImplementation((p: any) => {
                if (String(p).endsWith('.git')) return false;
                if (String(p).includes('config.json')) return false;
                if (String(p).endsWith('.env.default')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
                if (String(p).endsWith('config-meta.json')) return JSON.stringify({ configs: [] });
                if (String(p).endsWith('package.json')) {
                    return JSON.stringify({ name: 'my-storefront' }); // no storefrontNext
                }
                return '';
            });

            await createStorefront({
                name: 'my-storefront',
                template: 'https://example.com/template.git',
                defaults: true,
            });

            expect(console.warn).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('storefrontNext'));
        });
    });

    describe('commerce backend selection', () => {
        const mockTemplate = (metadata: Record<string, unknown> = {}) => {
            vi.mocked(fs.existsSync).mockImplementation((file) => {
                const name = String(file);
                return (
                    name.endsWith('package.json') ||
                    name.endsWith('config-meta.json') ||
                    name.endsWith('pnpm-workspace.yaml')
                );
            });
            vi.mocked(fs.readFileSync).mockImplementation((file) => {
                if (String(file).endsWith('package.json')) {
                    return JSON.stringify({
                        name: 'my-storefront',
                        storefrontNext: { templateRelease: 'December 2026', ...metadata },
                    });
                }
                return JSON.stringify({ configs: [] });
            });
        };

        it('asks for exactly one backend before choosing a template, with B2C highlighted', async () => {
            mockTemplate({ supportedCommerceBackends: ['b2c', 'b2b'] });
            vi.mocked(prompts)
                .mockResolvedValueOnce({ commerceBackend: 'b2b' })
                .mockResolvedValueOnce({ template: '/local/b2b' });
            await generateStorefront({ name: 'my-storefront' });
            expect(prompts).toHaveBeenNthCalledWith(
                1,
                expect.objectContaining({
                    type: 'select',
                    name: 'commerceBackend',
                    initial: 0,
                    choices: [expect.objectContaining({ value: 'b2c' }), expect.objectContaining({ value: 'b2b' })],
                })
            );
            expect(trimCommerceBackend).toHaveBeenCalledWith('my-storefront', 'b2b');
            expect(fs.writeFileSync).toHaveBeenCalledWith(
                join('my-storefront', 'package.json'),
                expect.stringContaining('"commerceBackend": "b2b"')
            );
        });

        it('defaults to B2C without prompting in automation and trims without an extension config', async () => {
            mockTemplate();
            await generateStorefront({ name: 'my-storefront', defaults: true });
            expect(prompts).not.toHaveBeenCalled();
            expect(trimCommerceBackend).toHaveBeenCalledWith('my-storefront', 'b2c');
            expect(execFileSync).toHaveBeenCalledWith(
                'git',
                expect.arrayContaining(['https://github.com/SalesforceCommerceCloud/storefront-next-template'])
            );
        });

        it.each([
            undefined,
            '',
            ['b2c', 'b2b'],
            'other',
        ])('rejects an invalid or cancelled prompt response %j before copying', async (value) => {
            vi.mocked(prompts).mockResolvedValue({ commerceBackend: value });
            await expect(generateStorefront({ name: 'my-storefront' })).rejects.toThrow(
                'Commerce backend must be exactly one'
            );
            expect(execFileSync).not.toHaveBeenCalled();
            expect(fs.copySync).not.toHaveBeenCalled();
            expect(trimCommerceBackend).not.toHaveBeenCalled();
        });

        it('rejects an invalid programmatic backend rather than falling back to B2C', async () => {
            await expect(
                generateStorefront({ name: 'my-storefront', commerceBackend: 'both' as never, defaults: true })
            ).rejects.toThrow('Commerce backend');
            expect(execFileSync).not.toHaveBeenCalled();
        });

        it('requires a B2B template rather than cloning the B2C default', async () => {
            await expect(
                generateStorefront({ name: 'my-storefront', commerceBackend: 'b2b', defaults: true })
            ).rejects.toThrow('requires a compatible --template');
            expect(execFileSync).not.toHaveBeenCalled();
        });

        it('rejects a B2C published vertical for B2B', async () => {
            await expect(
                generateStorefront({
                    name: 'my-storefront',
                    commerceBackend: 'b2b',
                    vertical: 'fashion',
                    defaults: true,
                })
            ).rejects.toThrow('currently support B2C only');
            expect(execFileSync).not.toHaveBeenCalled();
        });

        it('does not convert an undeclared B2C template into B2B', async () => {
            mockTemplate();
            await expect(
                generateStorefront({
                    name: 'my-storefront',
                    template: 'https://example.com/template',
                    commerceBackend: 'b2b',
                    defaults: true,
                })
            ).rejects.toThrow('does not support B2B');
            expect(trimCommerceBackend).not.toHaveBeenCalled();
            expect(prepareForLocalDev).not.toHaveBeenCalled();
        });

        it('rejects an already-generated B2B project when B2C is requested', async () => {
            mockTemplate({ commerceBackend: 'b2b', supportedCommerceBackends: ['b2c', 'b2b'] });
            await expect(
                generateStorefront({ name: 'my-storefront', template: 'https://example.com/template', defaults: true })
            ).rejects.toThrow('does not support B2C');
            expect(trimCommerceBackend).not.toHaveBeenCalled();
        });

        it('preserves dependency edits from local setup when recording the chosen backend', async () => {
            mockTemplate({ supportedCommerceBackends: ['b2b'] });
            vi.mocked(prepareForLocalDev).mockImplementation(() => {
                vi.mocked(fs.readFileSync).mockImplementation((file) =>
                    String(file).endsWith('package.json')
                        ? JSON.stringify({
                              dependencies: { sdk: 'file:../sdk' },
                              storefrontNext: { templateRelease: 'December 2026' },
                          })
                        : JSON.stringify({ configs: [] })
                );
                return Promise.resolve();
            });
            await generateStorefront({
                name: 'my-storefront',
                template: '/local/b2b',
                commerceBackend: 'b2b',
                defaults: true,
            });
            const write = vi
                .mocked(fs.writeFileSync)
                .mock.calls.find(([file]) => String(file).endsWith('package.json'));
            const saved = JSON.parse(String(write?.[1]));
            expect(saved.dependencies.sdk).toBe('file:../sdk');
            expect(saved.storefrontNext).toEqual({ templateRelease: 'December 2026', commerceBackend: 'b2b' });
        });

        it('skips the B2B extension prompt while trimming the complete unsupported extension inventory', async () => {
            mockTemplate({ supportedCommerceBackends: ['b2b'] });
            const extensions = { RETAIL: { name: 'Retail only', description: '', dependencies: [], folder: 'retail' } };
            const exists = vi.mocked(fs.existsSync).getMockImplementation();
            const read = vi.mocked(fs.readFileSync).getMockImplementation();
            vi.mocked(fs.existsSync).mockImplementation(
                (file) => String(file).endsWith(join('extensions', 'config.json')) || (exists?.(file) ?? false)
            );
            vi.mocked(fs.readFileSync).mockImplementation((file, options) =>
                String(file).endsWith(join('extensions', 'config.json'))
                    ? JSON.stringify({ extensions })
                    : (read?.(file, options) ?? '')
            );
            await generateStorefront({
                name: 'my-storefront',
                template: 'https://example.com/b2b',
                commerceBackend: 'b2b',
            });
            expect(prompts).not.toHaveBeenCalled();
            expect(trimExtensions).toHaveBeenCalledWith('my-storefront', {}, { extensions });
            expect(vi.mocked(trimCommerceBackend).mock.invocationCallOrder[0]).toBeLessThan(
                vi.mocked(trimExtensions).mock.invocationCallOrder[0]
            );
        });

        it('shows only B2B-compatible extensions whose dependencies are also compatible', async () => {
            mockTemplate({ supportedCommerceBackends: ['b2b'] });
            const extensions = {
                RETAIL: { name: 'Retail', description: '', dependencies: [] },
                SHARED: {
                    name: 'Shared',
                    description: '',
                    dependencies: [],
                    supportedCommerceBackends: ['b2c', 'b2b'],
                },
                BLOCKED: {
                    name: 'Blocked',
                    description: '',
                    dependencies: ['RETAIL'],
                    supportedCommerceBackends: ['b2b'],
                },
            };
            const exists = vi.mocked(fs.existsSync).getMockImplementation();
            const read = vi.mocked(fs.readFileSync).getMockImplementation();
            vi.mocked(fs.existsSync).mockImplementation(
                (file) => String(file).endsWith(join('extensions', 'config.json')) || (exists?.(file) ?? false)
            );
            vi.mocked(fs.readFileSync).mockImplementation((file, options) =>
                String(file).endsWith(join('extensions', 'config.json'))
                    ? JSON.stringify({ extensions })
                    : (read?.(file, options) ?? '')
            );
            vi.mocked(prompts).mockResolvedValue({ selectedExtensions: ['SHARED'] });
            await generateStorefront({
                name: 'my-storefront',
                template: 'https://example.com/b2b',
                commerceBackend: 'b2b',
            });
            expect(prompts).toHaveBeenCalledWith(
                expect.objectContaining({
                    name: 'selectedExtensions',
                    choices: [expect.objectContaining({ value: 'SHARED' })],
                })
            );
            expect(trimExtensions).toHaveBeenCalledWith('my-storefront', { SHARED: true }, { extensions });
        });

        it('accepts no optional extensions for B2C without confusing that with the required backend', async () => {
            mockTemplate();
            const extensions = { RETAIL: { name: 'Retail', description: '', dependencies: [] } };
            const exists = vi.mocked(fs.existsSync).getMockImplementation();
            const read = vi.mocked(fs.readFileSync).getMockImplementation();
            vi.mocked(fs.existsSync).mockImplementation(
                (file) => String(file).endsWith(join('extensions', 'config.json')) || (exists?.(file) ?? false)
            );
            vi.mocked(fs.readFileSync).mockImplementation((file, options) =>
                String(file).endsWith(join('extensions', 'config.json'))
                    ? JSON.stringify({ extensions })
                    : (read?.(file, options) ?? '')
            );
            vi.mocked(prompts)
                .mockResolvedValueOnce({ commerceBackend: 'b2c' })
                .mockResolvedValueOnce({ selectedExtensions: [] });
            await generateStorefront({ name: 'my-storefront', template: 'https://example.com/b2c' });
            expect(trimCommerceBackend).toHaveBeenCalledWith('my-storefront', 'b2c');
            expect(trimExtensions).toHaveBeenCalledWith('my-storefront', {}, { extensions });
        });
    });

    describe('--vertical flag', () => {
        // Shared mock setup: a remote clone with no extensions and an empty config-meta.
        const mockRemoteClone = () => {
            vi.mocked(execSync).mockImplementation(() => '');
            vi.mocked(fs.existsSync as any).mockImplementation((p: string) => {
                if (String(p).includes('config.json')) return false;
                if (String(p).endsWith('.env.default')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
                if (String(p).endsWith('config-meta.json')) return JSON.stringify({ configs: [] });
                return '';
            });
        };

        it('should clone the fashion vertical repo without prompting when --vertical fashion is provided', async () => {
            mockRemoteClone();

            await createStorefront({ name: 'my-storefront', vertical: 'fashion', defaults: true });

            expect(execFileSync).toHaveBeenCalledWith('git', [
                'clone',
                '--depth',
                '1',
                'https://github.com/SalesforceCommerceCloud/storefront-next-template',
                'my-storefront',
            ]);
            expect(prompts).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'template' }));
        });

        it('should clone the cosmetic vertical repo without prompting when --vertical cosmetic is provided', async () => {
            mockRemoteClone();

            await createStorefront({ name: 'my-storefront', vertical: 'cosmetic', defaults: true });

            expect(execFileSync).toHaveBeenCalledWith('git', [
                'clone',
                '--depth',
                '1',
                'https://github.com/SalesforceCommerceCloud/storefront-next-beauty',
                'my-storefront',
            ]);
            expect(prompts).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'template' }));
        });

        it('should clone the foundations vertical repo without prompting when --vertical foundations is provided', async () => {
            mockRemoteClone();

            await createStorefront({ name: 'my-storefront', vertical: 'foundations', defaults: true });

            expect(execFileSync).toHaveBeenCalledWith('git', [
                'clone',
                '--depth',
                '1',
                'https://github.com/SalesforceCommerceCloud/storefront-next-foundations',
                'my-storefront',
            ]);
            expect(prompts).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'template' }));
        });

        it('should clone the footwear vertical repo without prompting when --vertical footwear is provided', async () => {
            mockRemoteClone();

            await createStorefront({ name: 'my-storefront', vertical: 'footwear', defaults: true });

            expect(execFileSync).toHaveBeenCalledWith('git', [
                'clone',
                '--depth',
                '1',
                'https://github.com/SalesforceCommerceCloud/storefront-next-footwear',
                'my-storefront',
            ]);
            expect(prompts).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'template' }));
        });

        it('should clone the furniture vertical repo without prompting when --vertical furniture is provided', async () => {
            mockRemoteClone();

            await createStorefront({ name: 'my-storefront', vertical: 'furniture', defaults: true });

            expect(execFileSync).toHaveBeenCalledWith('git', [
                'clone',
                '--depth',
                '1',
                'https://github.com/SalesforceCommerceCloud/storefront-next-furniture',
                'my-storefront',
            ]);
            expect(prompts).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'template' }));
        });

        it('should clone the luxury vertical repo without prompting when --vertical luxury is provided', async () => {
            mockRemoteClone();

            await createStorefront({ name: 'my-storefront', vertical: 'luxury', defaults: true });

            expect(execFileSync).toHaveBeenCalledWith('git', [
                'clone',
                '--depth',
                '1',
                'https://github.com/SalesforceCommerceCloud/storefront-next-luxury',
                'my-storefront',
            ]);
            expect(prompts).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'template' }));
        });

        it('should clone the Grocery vertical repo without prompting when --vertical grocery is provided', async () => {
            mockRemoteClone();

            await createStorefront({ name: 'my-storefront', vertical: 'grocery', defaults: true });

            expect(execFileSync).toHaveBeenCalledWith('git', [
                'clone',
                '--depth',
                '1',
                'https://github.com/SalesforceCommerceCloud/storefront-next-grocery',
                'my-storefront',
            ]);
            expect(prompts).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'template' }));
        });

        it('should abort with a helpful message when an unknown vertical is provided', async () => {
            vi.mocked(execSync).mockImplementation(() => '');

            await createStorefront({ name: 'my-storefront', vertical: 'nope', defaults: true }).catch(() => {});

            expect(exitMock).toHaveBeenCalledWith(1);
            expect(console.error).toHaveBeenCalledWith(
                expect.stringContaining('[sfnext:error]'),
                expect.stringContaining('Unknown vertical "nope"')
            );
        });

        it('should default to the fashion vertical when --defaults is set with no template or vertical', async () => {
            mockRemoteClone();

            await createStorefront({ name: 'my-storefront', defaults: true });

            expect(execFileSync).toHaveBeenCalledWith('git', [
                'clone',
                '--depth',
                '1',
                'https://github.com/SalesforceCommerceCloud/storefront-next-template',
                'my-storefront',
            ]);
            expect(prompts).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'template' }));
        });

        it('should let --vertical take precedence over the --defaults fallback', async () => {
            mockRemoteClone();

            // cosmetic + defaults: the vertical must win over the fashion default fallback.
            await createStorefront({ name: 'my-storefront', vertical: 'cosmetic', defaults: true });

            expect(execFileSync).toHaveBeenCalledWith('git', [
                'clone',
                '--depth',
                '1',
                'https://github.com/SalesforceCommerceCloud/storefront-next-beauty',
                'my-storefront',
            ]);
            // The fashion default must never be cloned when a vertical is explicit.
            expect(execFileSync).not.toHaveBeenCalledWith(
                'git',
                expect.arrayContaining(['https://github.com/SalesforceCommerceCloud/storefront-next-template'])
            );
        });

        it('should let an explicit --template take precedence over the --defaults fallback', async () => {
            mockRemoteClone();

            // template + defaults: the explicit URL must win; the fashion default must not clone.
            await createStorefront({
                name: 'my-storefront',
                template: 'https://github.com/org/custom-template',
                defaults: true,
            });

            expect(execFileSync).toHaveBeenCalledWith('git', [
                'clone',
                '--depth',
                '1',
                'https://github.com/org/custom-template',
                'my-storefront',
            ]);
            expect(execFileSync).not.toHaveBeenCalledWith(
                'git',
                expect.arrayContaining(['https://github.com/SalesforceCommerceCloud/storefront-next-template'])
            );
        });
    });

    describe('extension defaultOn', () => {
        const mockRegistry = (extensions: Record<string, unknown>) => {
            vi.mocked(fs.existsSync).mockImplementation((p: any) => {
                if (String(p).endsWith('.git')) return false;
                if (String(p).endsWith('.env.default')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
                if (String(p).includes(join('extensions', 'config.json'))) return JSON.stringify({ extensions });
                if (String(p).endsWith('config-meta.json')) return JSON.stringify({ configs: [] });
                return '';
            });
        };
        const registry = (shopByStoreOn?: boolean) => ({
            SFDC_EXT_STORE_LOCATOR: { name: 'Store Locator', description: 'x', dependencies: [] },
            SFDC_EXT_SHOP_BY_STORE: {
                name: 'Shop by Store',
                description: 'x',
                dependencies: ['SFDC_EXT_STORE_LOCATOR'],
                ...(shopByStoreOn === undefined ? {} : { defaultOn: shopByStoreOn }),
            },
        });
        const interactiveSelection = () => {
            const call = vi
                .mocked(prompts)
                .mock.calls.map((c: any) => c[0])
                .find((o: any) => o?.name === 'selectedExtensions') as any;
            return Object.fromEntries(call.choices.map((c: any) => [c.value, c.selected]));
        };

        it('treats a missing defaultOn as on with --defaults', async () => {
            mockRegistry(registry());
            await createStorefront({ name: 'my-storefront', template: 'file:///local/template', defaults: true });
            expect(trimExtensions).toHaveBeenCalledWith(
                'my-storefront',
                { SFDC_EXT_STORE_LOCATOR: true, SFDC_EXT_SHOP_BY_STORE: true },
                expect.any(Object)
            );
        });

        it('lets `enabled` win over `defaultOn` for the preselection', async () => {
            const entries = {
                SFDC_EXT_STORE_LOCATOR: {
                    name: 'Store Locator',
                    description: 'x',
                    dependencies: [],
                    defaultOn: false,
                    enabled: true,
                },
                SFDC_EXT_SHOP_BY_STORE: {
                    name: 'Shop by Store',
                    description: 'x',
                    dependencies: [],
                    defaultOn: true,
                    enabled: false,
                },
            };
            mockRegistry(entries);
            await createStorefront({ name: 'my-storefront', template: 'file:///local/template' });
            expect(interactiveSelection()).toEqual({ SFDC_EXT_STORE_LOCATOR: true, SFDC_EXT_SHOP_BY_STORE: false });

            vi.clearAllMocks();
            mockRegistry(entries);
            await createStorefront({ name: 'my-storefront', template: 'file:///local/template', defaults: true });
            expect(trimExtensions).toHaveBeenCalledWith(
                'my-storefront',
                { SFDC_EXT_STORE_LOCATOR: true },
                expect.any(Object)
            );
        });

        it('Grocery-style registry: --defaults enables Shop by Store and Store Locator', async () => {
            mockRegistry(registry(true));
            await createStorefront({ name: 'my-storefront', template: 'file:///local/template', defaults: true });
            expect(trimExtensions).toHaveBeenCalledWith(
                'my-storefront',
                { SFDC_EXT_STORE_LOCATOR: true, SFDC_EXT_SHOP_BY_STORE: true },
                expect.any(Object)
            );
        });

        it('Grocery-style registry: interactive prompt preselects Store Locator and Shop by Store', async () => {
            mockRegistry(registry(true));
            await createStorefront({ name: 'my-storefront', template: 'file:///local/template' });
            expect(interactiveSelection()).toEqual({ SFDC_EXT_STORE_LOCATOR: true, SFDC_EXT_SHOP_BY_STORE: true });
        });

        it('non-Grocery registry: Shop by Store is not preselected or enabled by default', async () => {
            mockRegistry(registry(false));
            await createStorefront({ name: 'my-storefront', template: 'file:///local/template' });
            expect(interactiveSelection()).toEqual({ SFDC_EXT_STORE_LOCATOR: true, SFDC_EXT_SHOP_BY_STORE: false });

            vi.clearAllMocks();
            mockRegistry(registry(false));
            await createStorefront({ name: 'my-storefront', template: 'file:///local/template', defaults: true });
            expect(trimExtensions).toHaveBeenCalledWith(
                'my-storefront',
                { SFDC_EXT_STORE_LOCATOR: true },
                expect.any(Object)
            );
        });

        it('non-Grocery registry: Shop by Store can still be opted into (pulls in Store Locator)', async () => {
            mockRegistry(registry(false));
            vi.mocked(prompts).mockResolvedValueOnce({ selectedExtensions: ['SFDC_EXT_SHOP_BY_STORE'] } as any);
            await createStorefront({ name: 'my-storefront', template: 'file:///local/template' });
            expect(trimExtensions).toHaveBeenCalledWith(
                'my-storefront',
                { SFDC_EXT_STORE_LOCATOR: true, SFDC_EXT_SHOP_BY_STORE: true },
                expect.any(Object)
            );
        });
    });

    describe('--defaults flag', () => {
        it('should skip extension and config prompts when defaults is true', async () => {
            vi.mocked(fs.existsSync).mockImplementation((p: any) => {
                if (String(p).endsWith('.git')) return false;
                if (String(p).includes(join('src', 'extensions', 'config.json'))) return true;
                if (String(p).endsWith('.env.default')) return true;
                return true;
            });
            vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
                if (String(p).includes('config.json')) {
                    return JSON.stringify({
                        extensions: {
                            SFDC_EXT_STORE_LOCATOR: {
                                name: 'Store Locator',
                                description: 'Store Locator',
                                defaultOn: true,
                            },
                        },
                    });
                }
                if (String(p).endsWith('config-meta.json')) {
                    return JSON.stringify({
                        configs: [{ name: 'SLAS Client ID', key: 'PUBLIC__app__commerce__api__clientId' }],
                    });
                }
                if (String(p).endsWith('.env.default')) {
                    return 'PUBLIC__app__commerce__api__clientId=default-id';
                }
                return '';
            });

            await createStorefront({
                name: 'my-storefront',
                template: 'file:///local/template',
                defaults: true,
            });

            // No prompts should have been called for extensions or config keys
            expect(prompts).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'selectedExtensions' }));
            expect(prompts).not.toHaveBeenCalledWith(
                expect.objectContaining({ name: 'PUBLIC__app__commerce__api__clientId' })
            );
        });

        it('should use defaultOn values for extensions when defaults is true', async () => {
            vi.mocked(fs.existsSync).mockImplementation((p: any) => {
                if (String(p).endsWith('.git')) return false;
                if (String(p).includes(join('src', 'extensions', 'config.json'))) return true;
                if (String(p).endsWith('.env.default')) return false;
                return true;
            });
            vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
                if (String(p).includes('config.json')) {
                    return JSON.stringify({
                        extensions: {
                            SFDC_EXT_ENABLED: { name: 'Enabled Ext', description: 'x', defaultOn: true },
                            SFDC_EXT_DISABLED: { name: 'Disabled Ext', description: 'x', defaultOn: false },
                        },
                    });
                }
                if (String(p).endsWith('config-meta.json')) return JSON.stringify({ configs: [] });
                return '';
            });

            await createStorefront({
                name: 'my-storefront',
                template: 'file:///local/template',
                defaults: true,
            });

            // Only the defaultOn: true extension should be enabled
            expect(trimExtensions).toHaveBeenCalledWith(
                'my-storefront',
                { SFDC_EXT_ENABLED: true },
                expect.any(Object)
            );
        });

        it('should use .env.default values for config when defaults is true', async () => {
            vi.mocked(fs.existsSync).mockImplementation((p: any) => {
                if (String(p).endsWith('.git')) return false;
                if (String(p).includes('config.json')) return false;
                if (String(p).endsWith('.env.default')) return true;
                return true;
            });
            vi.mocked(fs.readFileSync).mockImplementation((p: any) => {
                if (String(p).endsWith('config-meta.json')) {
                    return JSON.stringify({
                        configs: [{ name: 'SLAS Client ID', key: 'PUBLIC__app__commerce__api__clientId' }],
                    });
                }
                if (String(p).endsWith('.env.default')) {
                    return 'PUBLIC__app__commerce__api__clientId=default-value';
                }
                return '';
            });

            await createStorefront({
                name: 'my-storefront',
                template: 'file:///local/template',
                defaults: true,
            });

            expect(fs.writeFileSync).toHaveBeenCalledWith(
                join('my-storefront', '.env'),
                'PUBLIC__app__commerce__api__clientId=default-value'
            );
        });
    });
});

// --- Sync test: monorepo pnpm-workspace.yaml ↔ template pnpm-workspace.yaml.hbs ---
// This test uses real file I/O (node:fs, not the mocked fs-extra) and must be kept
// outside the mocked describe block.

/** Extract a scalar value from a YAML file: `key: value` → value (string or number) */
function extractScalar(content: string, key: string): string | undefined {
    const match = content.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'));
    return match?.[1]?.trim();
}

/** Extract a YAML list under a key: the `- item` lines immediately following `key:` */
function extractList(content: string, key: string): string[] {
    const keyIndex = content.indexOf(`${key}:`);
    if (keyIndex === -1) return [];
    const afterKey = content.slice(keyIndex + key.length + 1);
    const items: string[] = [];
    for (const line of afterKey.split('\n')) {
        const trimmed = line.trim();
        if (trimmed.startsWith('- ')) {
            // Strip inline comments and quotes from list items
            const raw = trimmed
                .slice(2)
                .split('#')[0]
                .trim()
                .replace(/^['"]|['"]$/g, '');
            items.push(raw);
        } else if (trimmed === '' || trimmed.startsWith('#')) {
            continue; // skip blank lines and comments between items
        } else if (!line.startsWith(' ') && !line.startsWith('\t') && trimmed !== '') {
            break; // hit the next top-level key
        }
    }
    return items;
}

describe('pnpm-workspace.yaml supply chain settings parity', () => {
    // The monorepo workspace aggregates entries from all templates.
    // Each template's workspace must be a subset — every entry in a template
    // must also appear in the monorepo so that monorepo installs work correctly.
    it('template onlyBuiltDependencies and trustPolicyExclude are subsets of the monorepo', () => {
        const monorepoYamlPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../pnpm-workspace.yaml');
        const monorepoContent = readFileSync(monorepoYamlPath, 'utf8');

        const subsetMessage = (key: string) =>
            [
                `Template has ${key} entries missing from the monorepo.`,
                `Add missing entries to the monorepo workspace:`,
                `  monorepo: ${monorepoYamlPath}`,
                `  template: ${WORKSPACE_HBS_PATH}`,
            ].join('\n');

        const monorepoBuilt = new Set(extractList(monorepoContent, 'onlyBuiltDependencies'));
        const templateBuilt = extractList(WORKSPACE_HBS_RAW, 'onlyBuiltDependencies');
        const missingBuilt = templateBuilt.filter((e) => !monorepoBuilt.has(e));
        expect(missingBuilt, subsetMessage('onlyBuiltDependencies')).toEqual([]);

        const monorepoExclude = new Set(extractList(monorepoContent, 'trustPolicyExclude'));
        const templateExclude = extractList(WORKSPACE_HBS_RAW, 'trustPolicyExclude');
        const missingExclude = templateExclude.filter((e) => !monorepoExclude.has(e));
        expect(missingExclude, subsetMessage('trustPolicyExclude')).toEqual([]);
    });

    it('monorepo and template have identical minimumReleaseAge and trustPolicy', () => {
        const monorepoYamlPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../pnpm-workspace.yaml');
        const monorepoContent = readFileSync(monorepoYamlPath, 'utf8');

        const syncMessage = [
            'Update both files to keep them in sync:',
            `  monorepo: ${monorepoYamlPath}`,
            `  template: ${WORKSPACE_HBS_PATH}`,
        ].join('\n');

        const monorepoAge = extractScalar(monorepoContent, 'minimumReleaseAge');
        const templateAge = extractScalar(WORKSPACE_HBS_RAW, 'minimumReleaseAge');
        expect(monorepoAge, `minimumReleaseAge mismatch.\n${syncMessage}`).toEqual(templateAge);

        const monorepoPolicy = extractScalar(monorepoContent, 'trustPolicy');
        const templatePolicy = extractScalar(WORKSPACE_HBS_RAW, 'trustPolicy');
        expect(monorepoPolicy, `trustPolicy mismatch.\n${syncMessage}`).toEqual(templatePolicy);
    });
});

// --- Security override placement: transitive remediation pins land on the right channel ---
// Transitive overrides live in two channels with two different jobs. The root
// pnpm-workspace.yaml `overrides:` is the only channel that affects this monorepo's committed
// lockfile (the per-template `pnpm.overrides` blocks are inert here — pnpm warns and ignores
// them). The template `pnpm.overrides` blocks become a customer's effective root overrides at
// generation time (the customer pnpm-workspace.yaml.hbs carries no overrides block).
//
// Whether a security override belongs in the template turns on how the vulnerable package
// reaches a customer's tree:
//   - Dev-reachable (e2e, build, lint tooling the template declares) → mirror to the templates,
//     so a generated project pins the same fixed version the monorepo validated. Same value in
//     all three channels.
//   - Runtime-reachable only via a published SDK (storefront-next-runtime → mrt-utilities →
//     aws-sdk) → root-only. The root pin's job is collapsing this monorepo's frozen lockfile
//     duplicate so the CI SCA scan reads clean; a customer's fresh install floats the SDK's own
//     dependency range up to the fixed version without a template override, and adding one would
//     leak an SDK-internal concern into customer-owned code. Matches path-to-regexp /
//     follow-redirects, the repo's existing runtime overrides.
//
// A pin on the wrong channel reintroduces the cleared advisory for customers (dev pin missing
// from the template) or ships dead, customer-confusing config (runtime pin mirrored).

/** Read an override pin — `  'key': 'value'   # comment` — from a YAML overrides block. */
function extractOverridePin(yamlContent: string, key: string): string | undefined {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = yamlContent.match(new RegExp(`^\\s*'?${escaped}'?:\\s*(.+)$`, 'm'));
    return match?.[1]
        ?.split('#')[0]
        .trim()
        .replace(/^['"]|['"]$/g, '');
}

describe('XML/URI security override placement', () => {
    const DEV_REACHABLE_OVERRIDES = ['@xmldom/xmldom', 'fast-uri'];
    const RUNTIME_REACHABLE_OVERRIDES = ['fast-xml-builder'];

    const here = dirname(fileURLToPath(import.meta.url));
    const monorepoYaml = readFileSync(resolve(here, '../../../pnpm-workspace.yaml'), 'utf8');
    const templatePkg = JSON.parse(readFileSync(resolve(here, '../../template/package.json'), 'utf8'));

    it('mirrors dev-reachable pins identically across the monorepo workspace and the template override block', () => {
        for (const pkg of DEV_REACHABLE_OVERRIDES) {
            const monorepoPin = extractOverridePin(monorepoYaml, pkg);
            const templatePin = templatePkg.pnpm?.overrides?.[pkg];

            expect(monorepoPin, `${pkg}: missing from monorepo pnpm-workspace.yaml overrides`).toBeDefined();
            expect(templatePin, `${pkg}: template pnpm.overrides drifted from the monorepo pin`).toBe(monorepoPin);
        }
    });

    it('keeps runtime-reachable pins root-only and out of the customer-facing template overrides', () => {
        for (const pkg of RUNTIME_REACHABLE_OVERRIDES) {
            expect(
                extractOverridePin(monorepoYaml, pkg),
                `${pkg}: missing from monorepo pnpm-workspace.yaml overrides`
            ).toBeDefined();
            expect(
                templatePkg.pnpm?.overrides?.[pkg],
                `${pkg}: runtime override leaked into template pnpm.overrides — keep it root-only`
            ).toBeUndefined();
        }
    });
});
