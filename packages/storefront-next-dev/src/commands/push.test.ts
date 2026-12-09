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
import Push from './push';
import fs from 'fs-extra';
import path from 'path';
import { buildMrtConfig } from '../config';
import { detectStaleBuild } from '../stale-build';

// Hoisted mocks must be declared before vi.mock calls due to hoisting
const {
    mockCreateBundle,
    mockUploadBundle,
    mockWaitForEnv,
    mockCreateMrtClient,
    mockGetMrtAuth,
    mockRequireMrtCredentials,
    mockGenerateMetadata,
    mockUploadCartridges,
    mockGetActiveCodeVersion,
    mockGetMrtBackendContext,
    mockCreateBundleV2,
    mockUploadBundleScapi,
    mockCreateDeploymentScapi,
    mockWaitForDeploymentScapi,
    mockUploadBundleV2,
    mockCreateDeployment,
} = vi.hoisted(() => ({
    mockCreateBundle: vi.fn(() => Promise.resolve({ data: 'test-bundle' })),
    mockUploadBundle: vi.fn(() =>
        Promise.resolve({ bundleId: 123, projectSlug: 'my-project', deployed: false, message: 'Test' })
    ),
    mockWaitForEnv: vi.fn(() => Promise.resolve({ state: 'ACTIVE' })),
    mockCreateMrtClient: vi.fn(() => ({
        /* mock client */
    })),
    mockGetMrtAuth: vi.fn(() => ({
        /* mock auth */
    })),
    mockRequireMrtCredentials: vi.fn(),
    mockGenerateMetadata: vi.fn(() => Promise.resolve()),
    mockUploadCartridges: vi.fn(() => Promise.resolve()),
    mockGetActiveCodeVersion: vi.fn(() => Promise.resolve<{ id: string } | undefined>({ id: 'active-version' })),
    mockGetMrtBackendContext: vi.fn(),
    mockCreateBundleV2: vi.fn(() => Promise.resolve({ message: 'Test', archive: Buffer.from(''), rootDir: 'bld' })),
    mockUploadBundleScapi: vi.fn(() =>
        Promise.resolve({ bundleId: 456, warnings: [] as string[], matches: {}, raw: {} })
    ),
    mockCreateDeploymentScapi: vi.fn(() => Promise.resolve({ deploymentId: 'dep-1', status: 'queued', raw: {} })),
    mockWaitForDeploymentScapi: vi.fn(() => Promise.resolve({ status: 'completed' })),
    mockUploadBundleV2: vi.fn(() =>
        Promise.resolve({ bundleId: 789, projectSlug: 'my-project', message: 'Test', warnings: [] as string[] })
    ),
    mockCreateDeployment: vi.fn(() =>
        Promise.resolve({ bundleId: 789, targetSlug: 'staging', status: 'queued', warnings: [] as string[] })
    ),
}));

const scapiConnection = { shortCode: 'kv7kzm78', tenantId: 'zzxy_prd', auth: {} };

// Mock dependencies
vi.mock('fs-extra', () => ({
    default: {
        existsSync: vi.fn(() => true),
        mkdirSync: vi.fn(),
    },
}));

vi.mock('../bundle', () => ({
    createBundle: mockCreateBundle,
    getBundleDependencies: vi.fn(() => ({ react: '19.0.0' })),
}));

vi.mock('@salesforce/b2c-tooling-sdk/operations/mrt', () => ({
    uploadBundle: mockUploadBundle,
    waitForEnv: mockWaitForEnv,
    createBundleV2: mockCreateBundleV2,
    uploadBundleV2: mockUploadBundleV2,
    createDeployment: mockCreateDeployment,
    uploadBundleScapi: mockUploadBundleScapi,
    createDeploymentScapi: mockCreateDeploymentScapi,
    waitForDeploymentScapi: mockWaitForDeploymentScapi,
    // Simplified backend selection: SCAPI when a connection is present (and not legacy), else legacy.
    runMrtWithFallback: async (
        opts: { preference: string; hasScapiConfig: boolean },
        branches: { scapi: () => Promise<unknown>; legacy: () => Promise<unknown> }
    ) =>
        opts.preference !== 'legacy' && opts.hasScapiConfig
            ? { backend: 'scapi', value: await branches.scapi() }
            : { backend: 'legacy', value: await branches.legacy() },
}));

vi.mock('@salesforce/b2c-tooling-sdk/clients', () => ({
    createMrtClient: mockCreateMrtClient,
    DEFAULT_MRT_ORIGIN: 'https://cloud.mobify.com',
}));

vi.mock('../cartridge-services/generate-cartridge', () => ({
    generateMetadata: mockGenerateMetadata,
}));

vi.mock('@salesforce/b2c-tooling-sdk/operations/code', () => ({
    uploadCartridges: mockUploadCartridges,
    createScriptsBackend: vi.fn(() => ({ getActiveCodeVersion: mockGetActiveCodeVersion })),
}));

vi.mock('@salesforce/b2c-tooling-sdk/cli', () => {
    // oxlint-disable-next-line @typescript-eslint/no-require-imports
    const { Command } = require('@oclif/core');
    class MrtCommand extends Command {
        static baseFlags = {};
        resolvedConfig = {
            values: {
                mrtProject: undefined,
                mrtEnvironment: undefined,
                mrtApiKey: undefined,
                mrtOrigin: undefined,
            },
        };
        logger = { debug: vi.fn() };
        getMrtAuth = mockGetMrtAuth;
        requireMrtCredentials = mockRequireMrtCredentials;
        getMrtBackendContext = mockGetMrtBackendContext;
    }
    return { MrtCommand };
});

vi.mock('../stale-build', () => ({ detectStaleBuild: vi.fn(() => undefined) }));

vi.mock('../utils', () => ({
    getDefaultBuildDir: vi.fn(() => '/test/project/build'),
    getDefaultMessage: vi.fn(() => 'main:abc123'),
}));

vi.mock('../config', () => ({
    buildMrtConfig: vi.fn(() => ({
        ssrParameters: {},
        ssrOnly: [],
        ssrShared: [],
    })),
    CARTRIDGES_BASE_DIR: 'cartridges',
    SFNEXT_BASE_CARTRIDGE_NAME: 'app_storefrontnext_base',
    SFNEXT_BASE_CARTRIDGE_OUTPUT_DIR: 'app_storefrontnext_base/cartridge/experience',
    GENERATE_AND_DEPLOY_CARTRIDGE_ON_MRT_PUSH: false,
}));

describe('push command', () => {
    const originalMrtProject = process.env.MRT_PROJECT;
    const originalMrtTarget = process.env.MRT_TARGET;

    beforeEach(() => {
        vi.clearAllMocks();
        // Default: legacy backend, which requires MRT credentials (mirrors MrtCommand).
        mockGetMrtBackendContext.mockImplementation(() => {
            mockRequireMrtCredentials();
            return { preference: 'legacy', scapiConnection: undefined, legacyAuth: {} };
        });
        (fs.existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
        delete process.env.MRT_PROJECT;
        delete process.env.MRT_TARGET;
    });

    afterEach(() => {
        if (originalMrtProject === undefined) {
            delete process.env.MRT_PROJECT;
        } else {
            process.env.MRT_PROJECT = originalMrtProject;
        }

        if (originalMrtTarget === undefined) {
            delete process.env.MRT_TARGET;
        } else {
            process.env.MRT_TARGET = originalMrtTarget;
        }
    });

    it('keeps the 1.x -t and -o short flags', () => {
        expect(Push.flags.environment).toMatchObject({ charAliases: ['t'] });
        expect(Push.flags['cloud-origin']).toMatchObject({ charAliases: ['o'] });
    });

    it('should push bundle with correct project slug', async () => {
        const cmd = new Push([], {} as never);
        const cmdAny = cmd as unknown as { run: () => Promise<void> };

        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/test/project',
                'build-directory': '/test/build',
                project: 'my-project',
                environment: 'staging',
                message: 'Test push',
                wait: false,
            },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});

        await cmdAny.run();

        expect(mockRequireMrtCredentials).toHaveBeenCalled();
        expect(mockCreateBundle).toHaveBeenCalledWith(
            expect.objectContaining({
                projectSlug: 'my-project',
                message: 'Test push',
            })
        );
        expect(mockCreateMrtClient).toHaveBeenCalled();
        expect(mockUploadBundle).toHaveBeenCalled();
    });

    it('should print non-blocking warnings returned from the push', async () => {
        const warning = 'x86 support ends January 31, 2027. Switch to ARM in environment settings to avoid disruptions';
        mockUploadBundle.mockResolvedValueOnce({
            bundleId: 123,
            projectSlug: 'my-project',
            target: 'staging',
            deployed: true,
            message: 'Test',
            warnings: [warning],
        } as any);

        const cmd = new Push([], {} as never);
        const cmdAny = cmd as unknown as { run: () => Promise<void> };

        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/test/project',
                'build-directory': '/test/build',
                project: 'my-project',
                environment: 'staging',
                wait: false,
            },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});
        const warnSpy = vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});

        await cmdAny.run();

        expect(warnSpy).toHaveBeenCalledWith(warning);
    });

    it('should not print any warnings when the push returns none', async () => {
        // Default mock returns no `warnings` field
        const cmd = new Push([], {} as never);
        const cmdAny = cmd as unknown as { run: () => Promise<void> };

        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/test/project',
                'build-directory': '/test/build',
                project: 'my-project',
                environment: 'staging',
                wait: false,
            },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});
        const warnSpy = vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});

        await cmdAny.run();

        const warning = 'x86 support ends January 31, 2027. Switch to ARM in environment settings to avoid disruptions';
        expect(warnSpy).not.toHaveBeenCalledWith(warning);
    });

    describe('stale build detection', () => {
        const stale = {
            sourceFile: 'src/routes/page.tsx',
            sourceModified: new Date('2026-12-04T10:00:00Z'),
            buildModified: new Date('2026-12-04T09:00:00Z'),
        };

        const makeCmd = (strict: boolean) => {
            const cmd = new Push([], {} as never);
            vi.spyOn(cmd as any, 'parse').mockResolvedValue({
                flags: {
                    'project-directory': '/test/project',
                    'build-directory': '/test/build',
                    project: 'my-project',
                    environment: 'staging',
                    wait: false,
                    strict,
                },
                args: {},
                argv: [],
                raw: [],
                metadata: {},
            });
            vi.spyOn(cmd as any, 'log').mockImplementation(() => {});
            const warnSpy = vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
            vi.spyOn(cmd as any, 'error').mockImplementation((msg: any) => {
                throw new Error(msg);
            });
            return { cmd: cmd as unknown as { run: () => Promise<void> }, warnSpy };
        };

        it('warns and still pushes by default when source is newer than the build', async () => {
            vi.mocked(detectStaleBuild).mockReturnValueOnce(stale);
            const { cmd, warnSpy } = makeCmd(false);

            await cmd.run();

            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('src/routes/page.tsx'));
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('does not build'));
            expect(mockUploadBundle).toHaveBeenCalled();
        });

        it('fails with --strict and uploads nothing', async () => {
            vi.mocked(detectStaleBuild).mockReturnValueOnce(stale);
            const { cmd } = makeCmd(true);

            await expect(cmd.run()).rejects.toThrow('Build output may be stale');
            expect(mockCreateBundle).not.toHaveBeenCalled();
            expect(mockUploadBundle).not.toHaveBeenCalled();
        });

        it('stays silent and pushes when the build is current, even with --strict', async () => {
            const { cmd, warnSpy } = makeCmd(true);

            await cmd.run();

            expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('stale'));
            expect(mockUploadBundle).toHaveBeenCalled();
        });

        it('defines a --strict flag that defaults to false', () => {
            expect(Push.flags.strict).toMatchObject({ default: false });
        });

        it('describes push as not building', () => {
            expect(Push.description).toContain('does not build');
        });
    });

    it('should error if project directory does not exist', async () => {
        (fs.existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);

        const cmd = new Push([], {} as never);
        const cmdAny = cmd as unknown as { run: () => Promise<void> };

        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/nonexistent/project',
                project: 'my-project',
            },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });
        vi.spyOn(cmd as any, 'error').mockImplementation((msg: any) => {
            throw new Error(msg);
        });

        await expect(cmdAny.run()).rejects.toThrow('does not exist');
    });

    it('should error if build directory does not exist', async () => {
        // First call (project dir) returns true, second call (build dir) returns false
        (fs.existsSync as ReturnType<typeof vi.fn>).mockReturnValueOnce(true).mockReturnValueOnce(false);

        const cmd = new Push([], {} as never);
        const cmdAny = cmd as unknown as { run: () => Promise<void> };

        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/test/project',
                'build-directory': '/nonexistent/build',
                project: 'my-project',
            },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });
        vi.spyOn(cmd as any, 'error').mockImplementation((msg: any) => {
            throw new Error(msg);
        });

        await expect(cmdAny.run()).rejects.toThrow('does not exist');
    });

    it('should error if wait is true but no environment specified', async () => {
        const cmd = new Push([], {} as never);
        const cmdAny = cmd as unknown as {
            run: () => Promise<void>;
            resolvedConfig: { values: { mrtProject: string; mrtEnvironment: undefined } };
        };

        // Override resolvedConfig to have no mrtEnvironment
        cmdAny.resolvedConfig = {
            values: {
                mrtProject: 'test-project',
                mrtEnvironment: undefined,
            },
        };

        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/test/project',
                project: 'my-project',
                environment: undefined,
                wait: true,
            },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });
        vi.spyOn(cmd as any, 'error').mockImplementation((msg: any) => {
            throw new Error(msg);
        });

        await expect(cmdAny.run()).rejects.toThrow('target environment');
    });

    it('should require MRT credentials before push', async () => {
        mockRequireMrtCredentials.mockImplementationOnce(() => {
            throw new Error('MRT API key is required');
        });

        const cmd = new Push([], {} as never);
        const cmdAny = cmd as unknown as { run: () => Promise<void> };

        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/test/project',
                project: 'my-project',
            },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });
        vi.spyOn(cmd as any, 'error').mockImplementation((msg: any) => {
            throw new Error(msg);
        });

        await expect(cmdAny.run()).rejects.toThrow('MRT API key is required');
    });

    it('should error if project slug is not provided', async () => {
        const cmd = new Push([], {} as never);
        const cmdAny = cmd as unknown as {
            run: () => Promise<void>;
            resolvedConfig: { values: { mrtProject: undefined; mrtEnvironment: undefined } };
        };

        // Override resolvedConfig to have no mrtProject
        cmdAny.resolvedConfig = {
            values: {
                mrtProject: undefined,
                mrtEnvironment: undefined,
            },
        };

        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/test/project',
                project: undefined,
            },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });
        vi.spyOn(cmd as any, 'error').mockImplementation((msg: any) => {
            throw new Error(msg);
        });

        await expect(cmdAny.run()).rejects.toThrow('Project slug is required');
    });

    it('should wait for deployment when wait flag is true', async () => {
        const cmd = new Push([], {} as never);
        const cmdAny = cmd as unknown as { run: () => Promise<void> };

        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/test/project',
                project: 'my-project',
                environment: 'staging',
                wait: true,
            },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});

        await cmdAny.run();

        expect(mockWaitForEnv).toHaveBeenCalledWith(
            expect.objectContaining({
                projectSlug: 'my-project',
                slug: 'staging',
            }),
            expect.anything()
        );
    });

    describe('--bundle-version 2 on the legacy backend', () => {
        const v2Flags = {
            'project-directory': '/test/project',
            'build-directory': '/test/build',
            project: 'my-project',
            environment: 'staging',
            message: 'Test push',
            wait: false,
            'bundle-version': '2',
        };

        const runWith = async (flags: Record<string, unknown>) => {
            const cmd = new Push([], {} as never);
            vi.spyOn(cmd as any, 'parse').mockResolvedValue({ flags, args: {}, argv: [], raw: [], metadata: {} });
            vi.spyOn(cmd as any, 'log').mockImplementation(() => {});
            const warnSpy = vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
            await (cmd as unknown as { run: () => Promise<void> }).run();
            return { warnSpy };
        };

        it('uploads a v2 bundle via the legacy API and deploys it to the target', async () => {
            await runWith(v2Flags);

            expect(mockCreateBundleV2).toHaveBeenCalledWith(
                expect.objectContaining({ message: 'Test push', matchMode: 'ignore_missing' })
            );
            expect(mockUploadBundleV2).toHaveBeenCalledWith(expect.anything(), 'my-project', expect.anything());
            expect(mockCreateDeployment).toHaveBeenCalledWith(
                expect.objectContaining({ projectSlug: 'my-project', targetSlug: 'staging', bundleId: 789 }),
                expect.anything()
            );
            expect(mockCreateBundle).not.toHaveBeenCalled();
            expect(mockUploadBundle).not.toHaveBeenCalled();
            expect(mockUploadBundleScapi).not.toHaveBeenCalled();
        });

        it('only uploads when no target is given', async () => {
            await runWith({ ...v2Flags, environment: undefined });

            expect(mockUploadBundleV2).toHaveBeenCalled();
            expect(mockCreateDeployment).not.toHaveBeenCalled();
        });

        it('surfaces warnings from the upload and the deployment', async () => {
            mockUploadBundleV2.mockResolvedValueOnce({
                bundleId: 789,
                projectSlug: 'my-project',
                message: 'Test',
                warnings: ['upload warning'],
            });
            mockCreateDeployment.mockResolvedValueOnce({
                bundleId: 789,
                targetSlug: 'staging',
                status: 'queued',
                warnings: ['deploy warning'],
            });
            const { warnSpy } = await runWith(v2Flags);

            expect(warnSpy).toHaveBeenCalledWith('upload warning');
            expect(warnSpy).toHaveBeenCalledWith('deploy warning');
        });
    });

    describe('SCAPI MRT backend', () => {
        const scapiFlags = {
            'project-directory': '/test/project',
            'build-directory': '/test/build',
            project: 'my-project',
            environment: 'staging',
            message: 'Test push',
            wait: false,
        };

        const runWith = async (flags: Record<string, unknown>) => {
            mockGetMrtBackendContext.mockReturnValue({ preference: 'scapi', scapiConnection, legacyAuth: undefined });
            const cmd = new Push([], {} as never);
            vi.spyOn(cmd as any, 'parse').mockResolvedValue({
                flags,
                args: {},
                argv: [],
                raw: [],
                metadata: {},
            });
            vi.spyOn(cmd as any, 'log').mockImplementation(() => {});
            const warnSpy = vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
            await (cmd as unknown as { run: () => Promise<void> }).run();
            return { warnSpy };
        };

        it('uploads a v2 bundle and deploys it via SCAPI', async () => {
            await runWith(scapiFlags);

            expect(mockCreateBundleV2).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: 'Test push',
                    buildDirectory: '/test/build',
                    matchMode: 'ignore_missing',
                    bundleMetadata: { dependencies: { react: '19.0.0' } },
                })
            );
            expect(mockUploadBundleScapi).toHaveBeenCalledWith(
                scapiConnection,
                expect.objectContaining({ storefrontId: 'my-project' })
            );
            expect(mockCreateDeploymentScapi).toHaveBeenCalledWith(scapiConnection, {
                storefrontId: 'my-project',
                environmentId: 'staging',
                bundleId: 456,
            });
            expect(mockCreateBundle).not.toHaveBeenCalled();
            expect(mockUploadBundle).not.toHaveBeenCalled();
            expect(mockRequireMrtCredentials).not.toHaveBeenCalled();
        });

        it('passes an absolute project directory to the v2 bundler for a relative -d', async () => {
            await runWith({ ...scapiFlags, 'project-directory': '.' });

            expect(mockCreateBundleV2).toHaveBeenCalledWith(
                expect.objectContaining({ projectDirectory: process.cwd() })
            );
        });

        it('sends PascalCase SSR parameter keys in the v2 bundle', async () => {
            vi.mocked(buildMrtConfig).mockResolvedValueOnce({
                ssrParameters: { ssrFunctionNodeVersion: '24.x', envBasePath: '/ca', Custom: 'kept' },
                ssrOnly: [],
                ssrShared: [],
            });
            await runWith(scapiFlags);

            expect(mockCreateBundleV2).toHaveBeenCalledWith(
                expect.objectContaining({
                    ssrParameters: { SSRFunctionNodeVersion: '24.x', EnvBasePath: '/ca', Custom: 'kept' },
                })
            );
        });

        it('uploads without deploying when no environment is set', async () => {
            await runWith({ ...scapiFlags, environment: undefined });

            expect(mockUploadBundleScapi).toHaveBeenCalled();
            expect(mockCreateDeploymentScapi).not.toHaveBeenCalled();
        });

        it('waits on the SCAPI deployment ID with --wait', async () => {
            await runWith({ ...scapiFlags, wait: true });

            expect(mockWaitForDeploymentScapi).toHaveBeenCalledWith(
                scapiConnection,
                expect.objectContaining({ storefrontId: 'my-project', environmentId: 'staging', deploymentId: 'dep-1' })
            );
            expect(mockWaitForEnv).not.toHaveBeenCalled();
        });

        it('reports a deploy failure after a successful upload without re-uploading', async () => {
            mockCreateDeploymentScapi.mockRejectedValueOnce(new Error('forbidden'));

            await expect(runWith(scapiFlags)).rejects.toThrow(
                'Bundle 456 uploaded but the deployment to staging failed: forbidden'
            );
            expect(mockUploadBundle).not.toHaveBeenCalled();
        });

        it('surfaces SCAPI upload warnings', async () => {
            mockUploadBundleScapi.mockResolvedValueOnce({
                bundleId: 456,
                warnings: ['heads up'],
                matches: {},
                raw: {},
            });

            const { warnSpy } = await runWith(scapiFlags);

            expect(warnSpy).toHaveBeenCalledWith('heads up');
        });
    });

    it('should support deprecated --project-slug flag', async () => {
        const cmd = new Push([], {} as never);
        const cmdAny = cmd as unknown as { run: () => Promise<void> };

        const warnSpy = vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/test/project',
                'project-slug': 'legacy-project',
                // --target is an MrtCommand alias of --environment, so oclif parses it into `environment`
                environment: 'legacy-target',
                wait: false,
            },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});

        await cmdAny.run();

        expect(warnSpy).toHaveBeenCalledWith('Flag --project-slug is deprecated. Use --project instead.');
        expect(mockCreateBundle).toHaveBeenCalledWith(expect.objectContaining({ projectSlug: 'legacy-project' }));
        expect(mockUploadBundle).toHaveBeenCalledWith(
            expect.anything(),
            'legacy-project',
            expect.anything(),
            'legacy-target'
        );
    });

    it('should resolve MRT_PROJECT and MRT_ENVIRONMENT env vars as primary', async () => {
        // The SDK resolves MRT_PROJECT/MRT_ENVIRONMENT (MRT_TARGET as fallback) as primary env vars,
        // so they appear in flags.project/flags.environment after parsing
        const cmd = new Push([], {} as never);
        const cmdAny = cmd as unknown as { run: () => Promise<void> };

        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/test/project',
                project: 'env-project',
                environment: 'env-target',
                wait: false,
            },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});

        await cmdAny.run();

        expect(mockCreateBundle).toHaveBeenCalledWith(expect.objectContaining({ projectSlug: 'env-project' }));
        expect(mockUploadBundle).toHaveBeenCalledWith(
            expect.anything(),
            'env-project',
            expect.anything(),
            'env-target'
        );
        expect(process.env.DEPLOY_TARGET).toBe('env-target');
    });

    it('should prefer canonical flags over deprecated aliases', async () => {
        const cmd = new Push([], {} as never);
        const cmdAny = cmd as unknown as { run: () => Promise<void> };

        const warnSpy = vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/test/project',
                project: 'canonical-project',
                'project-slug': 'legacy-project',
                environment: 'canonical-env',
                wait: false,
            },
            args: {},
            argv: [],
            raw: [],
            metadata: {},
        });
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});

        await cmdAny.run();

        // Deprecated flags still warn
        expect(warnSpy).toHaveBeenCalledWith('Flag --project-slug is deprecated. Use --project instead.');
        // Canonical flags win over deprecated aliases
        expect(mockCreateBundle).toHaveBeenCalledWith(expect.objectContaining({ projectSlug: 'canonical-project' }));
        expect(mockUploadBundle).toHaveBeenCalledWith(
            expect.anything(),
            'canonical-project',
            expect.anything(),
            'canonical-env'
        );
    });

    it('should skip cartridge deployment when B2C config is missing', async () => {
        const cmd = new Push([], {} as never);
        const warnSpy = vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});

        (cmd as any).resolvedConfig = {
            hasB2CInstanceConfig: () => false,
            values: {},
        };

        await (cmd as any).generateAndDeployCartridge('/test/project');

        expect(warnSpy).toHaveBeenCalledWith('B2C instance not configured, skipping cartridge deployment');
        expect(mockUploadCartridges).not.toHaveBeenCalled();
    });

    function cartridgeConfig(
        overrides: { codeVersion?: string; basicAuth?: boolean; oauth?: boolean; authMethods?: string[] } = {}
    ) {
        const { codeVersion, basicAuth = true, oauth = false, authMethods } = overrides;
        const instance = { config: { codeVersion } };
        return {
            instance,
            resolvedConfig: {
                hasB2CInstanceConfig: () => true,
                hasBasicAuthConfig: () => basicAuth,
                hasOAuthConfig: () => oauth,
                values: { codeVersion, authMethods },
                createB2CInstance: vi.fn(() => instance),
            },
        };
    }

    const originalIsTTY = process.stdin.isTTY;

    function setInteractive(interactive: boolean) {
        Object.defineProperty(process.stdin, 'isTTY', { value: interactive, configurable: true });
        vi.stubEnv('CI', interactive ? '' : 'true');
    }

    afterEach(() => {
        Object.defineProperty(process.stdin, 'isTTY', { value: originalIsTTY, configurable: true });
        vi.unstubAllEnvs();
    });

    it('should discover the active code version when none is configured', async () => {
        const cmd = new Push([], {} as never);
        vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});

        const { instance, resolvedConfig } = cartridgeConfig();
        (cmd as any).resolvedConfig = resolvedConfig;

        await (cmd as any).generateAndDeployCartridge('/test/project');

        expect(mockGetActiveCodeVersion).toHaveBeenCalled();
        expect(instance.config.codeVersion).toBe('active-version');
        expect(mockUploadCartridges).toHaveBeenCalledWith(instance, expect.any(Array), expect.anything());
    });

    it('should skip cartridge deployment when no active code version is found', async () => {
        const cmd = new Push([], {} as never);
        const warnSpy = vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});
        mockGetActiveCodeVersion.mockResolvedValueOnce(undefined);

        (cmd as any).resolvedConfig = cartridgeConfig().resolvedConfig;

        await (cmd as any).generateAndDeployCartridge('/test/project');

        expect(warnSpy).toHaveBeenCalledWith('No active code version found, skipping cartridge deployment');
        expect(mockUploadCartridges).not.toHaveBeenCalled();
    });

    it('should use browser sign-in for WebDAV when interactive without credentials', async () => {
        const cmd = new Push([], {} as never);
        vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});
        setInteractive(true);

        const { instance, resolvedConfig } = cartridgeConfig({ codeVersion: 'v1', basicAuth: false });
        (cmd as any).resolvedConfig = resolvedConfig;

        await (cmd as any).generateAndDeployCartridge('/test/project');

        expect(resolvedConfig.createB2CInstance).toHaveBeenCalledWith({ defaultWebDavClient: true });
        expect(mockUploadCartridges).toHaveBeenCalledWith(instance, expect.any(Array), expect.anything());
    });

    it('should skip cartridge deployment without credentials in CI', async () => {
        const cmd = new Push([], {} as never);
        const warnSpy = vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});
        setInteractive(false);

        const { resolvedConfig } = cartridgeConfig({ codeVersion: 'v1', basicAuth: false });
        (cmd as any).resolvedConfig = resolvedConfig;

        await (cmd as any).generateAndDeployCartridge('/test/project');

        expect(warnSpy).toHaveBeenCalledWith('WebDAV credentials not configured, skipping cartridge deployment');
        expect(resolvedConfig.createB2CInstance).not.toHaveBeenCalled();
        expect(mockUploadCartridges).not.toHaveBeenCalled();
    });

    it('should skip browser sign-in when auth methods exclude user', async () => {
        const cmd = new Push([], {} as never);
        const warnSpy = vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});
        setInteractive(true);

        const { resolvedConfig } = cartridgeConfig({ codeVersion: 'v1', basicAuth: false, authMethods: ['basic'] });
        (cmd as any).resolvedConfig = resolvedConfig;

        await (cmd as any).generateAndDeployCartridge('/test/project');

        expect(warnSpy).toHaveBeenCalledWith('WebDAV credentials not configured, skipping cartridge deployment');
        expect(mockUploadCartridges).not.toHaveBeenCalled();
    });

    it('should generate and upload cartridges when B2C config is complete', async () => {
        const cmd = new Push([], {} as never);
        vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});

        const { instance, resolvedConfig } = cartridgeConfig({ codeVersion: 'test-version' });
        (cmd as any).resolvedConfig = resolvedConfig;

        await (cmd as any).generateAndDeployCartridge('/test/project');

        expect(mockGetActiveCodeVersion).not.toHaveBeenCalled();
        expect(mockGenerateMetadata).toHaveBeenCalledWith(
            '/test/project',
            path.join('/test/project', 'cartridges', 'app_storefrontnext_base', 'cartridge', 'experience')
        );
        expect(mockUploadCartridges).toHaveBeenCalledWith(
            instance,
            [
                {
                    name: 'app_storefrontnext_base',
                    src: path.join('/test/project', 'cartridges', 'app_storefrontnext_base'),
                    dest: 'app_storefrontnext_base',
                },
            ],
            { ignoreDirs: undefined }
        );
    });

    it('should create metadata directory when it is missing', async () => {
        const cmd = new Push([], {} as never);
        vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});

        (fs.existsSync as ReturnType<typeof vi.fn>).mockReturnValueOnce(false);
        (cmd as any).resolvedConfig = {
            hasB2CInstanceConfig: () => false,
            values: {},
        };

        await (cmd as any).generateAndDeployCartridge('/test/project');

        expect(fs.mkdirSync).toHaveBeenCalledWith(
            path.join('/test/project', 'cartridges', 'app_storefrontnext_base', 'cartridge', 'experience'),
            { recursive: true }
        );
    });

    it('should warn and continue when cartridge generation throws', async () => {
        const cmd = new Push([], {} as never);
        const warnSpy = vi.spyOn(cmd as any, 'warn').mockImplementation(() => {});
        vi.spyOn(cmd as any, 'log').mockImplementation(() => {});

        mockGenerateMetadata.mockRejectedValueOnce(new Error('generation failed'));

        await (cmd as any).generateAndDeployCartridge('/test/project');

        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('Failed to generate or deploy cartridge: generation failed')
        );
    });
});
