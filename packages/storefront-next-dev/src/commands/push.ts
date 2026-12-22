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

import { Flags } from '@oclif/core';
import { MrtCommand } from '@salesforce/b2c-tooling-sdk/cli';
import fs from 'fs-extra';
import { createBundle, getBundleDependencies } from '../bundle';
import { toV2SsrParameters } from '../bundle-v2';
import {
    buildMrtConfig,
    CARTRIDGES_BASE_DIR,
    SFNEXT_BASE_CARTRIDGE_NAME,
    SFNEXT_BASE_CARTRIDGE_OUTPUT_DIR,
    GENERATE_AND_DEPLOY_CARTRIDGE_ON_MRT_PUSH,
} from '../config';
import { getDefaultBuildDir, getDefaultMessage } from '../utils';
import { detectStaleBuild } from '../stale-build';
import { BUNDLE_VERSIONS, withLegacyMrtShortFlags, type BundleVersion } from '../flags';
import { generateMetadata } from '../cartridge-services/generate-cartridge';
import {
    createScriptsBackend,
    uploadCartridges,
    type CartridgeMapping,
} from '@salesforce/b2c-tooling-sdk/operations/code';
import {
    createBundleV2,
    createDeployment,
    createDeploymentScapi,
    mrtScapiUnavailableMessage,
    runMrtWithFallback,
    uploadBundle,
    uploadBundleScapi,
    uploadBundleV2,
    waitForDeploymentScapi,
    waitForEnv,
    type CreateBundleV2Options,
    type MrtBackend,
    type ScapiMrtConnection,
} from '@salesforce/b2c-tooling-sdk/operations/mrt';
import { createMrtClient, DEFAULT_MRT_ORIGIN } from '@salesforce/b2c-tooling-sdk/clients';
import path from 'path';
import type { MrtSsrConfig } from '../types';

/** Options for the SDK's v2 bundler, shared by the legacy `--bundle-version 2` and SCAPI push paths. */
function toV2BundleOptions(options: PushBundleOptions): CreateBundleV2Options {
    const { message, config, buildDirectory, projectDirectory } = options;
    return {
        message,
        ssrParameters: toV2SsrParameters(config.ssrParameters),
        ssrOnly: config.ssrOnly,
        ssrShared: config.ssrShared,
        bundleMetadata: { dependencies: getBundleDependencies(projectDirectory) },
        buildDirectory,
        projectDirectory,
        // The default SSR patterns cover optional asset types that may not exist in every build.
        matchMode: 'ignore_missing',
    };
}

interface PushBundleOptions {
    message: string;
    config: MrtSsrConfig;
    buildDirectory: string;
    projectDirectory: string;
    projectSlug: string;
    target?: string;
    /** Bundle version for the legacy backend (the SCAPI backend always uses v2). */
    bundleVersion?: BundleVersion;
}

interface PushOutcome {
    backend: MrtBackend;
    bundleId: number;
    warnings: string[];
    /** SCAPI deployment ID, used to poll a SCAPI deploy with --wait. */
    deploymentId?: string;
}

/**
 * MRT Push command - bundles an existing build directory and pushes it to Managed Runtime.
 *
 * This command does NOT build the project. Run `pnpm build` first; if any project file is newer than
 * the build output, it warns (or fails with `--strict`) so a stale build is not shipped by accident.
 *
 * Inherits MRT flags from MrtCommand:
 * - --api-key: MRT API key (env: MRT_API_KEY, fallback: SFCC_MRT_API_KEY)
 * - --project/-p (alias --storefront/-s): MRT project slug (env: MRT_PROJECT, fallback: SFCC_MRT_PROJECT)
 * - --environment/-e (aliases --target, -t): MRT target environment (env: MRT_ENVIRONMENT, fallbacks: SFCC_MRT_ENVIRONMENT, MRT_TARGET)
 * - --cloud-origin/-u (alias -o): MRT cloud origin URL (env: MRT_CLOUD_ORIGIN, fallback: SFCC_MRT_CLOUD_ORIGIN)
 * - --credentials-file/-c: Path to MRT credentials file (env: MRT_CREDENTIALS_FILE)
 * - --mrt-backend: legacy (default), scapi, or auto (env: MRT_BACKEND, fallback: SFCC_MRT_BACKEND)
 * - --config: Path to dw.json config file (env: SFCC_CONFIG)
 * - --instance/-i: Named instance from config (env: SFCC_INSTANCE)
 *
 * The SCAPI backend (Storefront Deployments API) additionally reads OAuth flags/env:
 * SFCC_CLIENT_ID, SFCC_CLIENT_SECRET (client credentials), SFCC_SHORTCODE, SFCC_TENANT_ID.
 */
export default class Push extends MrtCommand<typeof Push> {
    static description =
        'Push an existing build to Managed Runtime (does not build; run your build first). Warns when source is newer than the build.';

    static examples = [
        '<%= config.bin %> <%= command.id %>',
        '<%= config.bin %> <%= command.id %> --project-directory ./my-project',
        '<%= config.bin %> <%= command.id %> --project my-project --environment staging',
        '<%= config.bin %> <%= command.id %> --wait',
        '<%= config.bin %> <%= command.id %> --mrt-backend scapi --environment staging --wait',
        '<%= config.bin %> <%= command.id %> --bundle-version 2 --environment staging',
    ];

    static flags = {
        ...withLegacyMrtShortFlags(MrtCommand.baseFlags),
        'build-directory': Flags.string({
            char: 'b',
            description: 'Build directory to push (default: auto-detected)',
        }),
        strict: Flags.boolean({
            description:
                'Fail instead of warning when any project file is newer than the build output (by modification time)',
            default: false,
        }),
        message: Flags.string({
            char: 'm',
            description: 'Bundle message (default: git branch:commit)',
        }),
        wait: Flags.boolean({
            char: 'w',
            description: 'Wait for deployment to complete',
            default: false,
        }),
        'bundle-version': Flags.string({
            description:
                'MRT bundle version for the legacy backend that uses the MRT API key authorization. Use 1 for the legacy format and 2 for the new format. Default is 1. The SCAPI backend always uses version 2.',
            options: [...BUNDLE_VERSIONS],
            default: '1',
        }),
        // MrtCommand aliases `-s`/--storefront to --project and --target to --environment.
        'project-slug': Flags.string({
            description: 'DEPRECATED: Use --project instead',
            hidden: true,
        }),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(Push);
        // Absolute so SDK bundling (which loads config.server.ts and resolves paths from cwd) works with `-d .`
        const projectDirectory = path.resolve(flags['project-directory'] || process.cwd());

        // Deprecated alias handling
        if (flags['project-slug']) {
            this.warn('Flag --project-slug is deprecated. Use --project instead.');
        }

        // Precedence: CLI flag > MRT_* env > SFCC_MRT_* env (fallback) > dw.json
        // flags.environment includes all oclif-resolved sources; resolvedConfig adds dw.json
        const target = flags.environment || this.resolvedConfig.values.mrtEnvironment;

        // Input validation
        if (flags.wait && !target) {
            this.error(
                'You must provide a target environment when using --wait (via --environment flag, MRT_ENVIRONMENT env var, or dw.json)'
            );
        }

        // Validate project directory exists
        if (!fs.existsSync(projectDirectory)) {
            this.error(`Project directory "${projectDirectory}" does not exist!`);
        }

        // Precedence: CLI flag > MRT_* env > SFCC_MRT_* env (fallback) > dw.json
        const projectSlug = flags.project || flags['project-slug'] || this.resolvedConfig.values.mrtProject;
        if (!projectSlug || projectSlug.trim() === '') {
            this.error(
                'Project slug is required. Provide --project, set MRT_PROJECT env var, or configure mrtProject in dw.json'
            );
        }

        // Set default build directory and validate it exists
        const buildDirectory = flags['build-directory'] ?? getDefaultBuildDir(projectDirectory);
        if (!fs.existsSync(buildDirectory)) {
            this.error(`Build directory "${buildDirectory}" does not exist!`);
        }

        // push uploads the existing build output as-is, so flag a build older than the source.
        const stale = detectStaleBuild(projectDirectory, buildDirectory);
        if (stale) {
            const detail =
                `Build output may be stale: ${JSON.stringify(stale.sourceFile)} was modified at ${stale.sourceModified.toISOString()}, ` +
                `after the build directory was last written (${stale.buildModified.toISOString()}). ` +
                'sfnext push does not build; run your build before pushing.';
            if (flags.strict) {
                this.error(detail);
            }
            this.warn(detail);
        }

        // Optionally generate and deploy cartridge metadata before MRT push
        if (GENERATE_AND_DEPLOY_CARTRIDGE_ON_MRT_PUSH) {
            await this.generateAndDeployCartridge(projectDirectory);
        }

        // Set deployment target environment variable
        if (target) {
            process.env.DEPLOY_TARGET = target;
        }

        // Resolves --mrt-backend and errors early when the selected backend has no credentials
        const { preference, scapiConnection, legacyAuth } = this.getMrtBackendContext();

        // Build SSR configuration for MRT bundle
        const config = await buildMrtConfig(buildDirectory, projectDirectory);

        // Set default message
        const message = flags.message ?? getDefaultMessage(projectDirectory);

        this.log(`Creating bundle for project: ${projectSlug}`);
        if (target) {
            this.log(`Target environment: ${target}`);
        }

        const pushOptions = {
            message,
            config,
            buildDirectory,
            projectDirectory,
            projectSlug,
            target,
            bundleVersion: flags['bundle-version'] as BundleVersion,
        };
        const { value: result } = await runMrtWithFallback<PushOutcome>(
            {
                preference,
                hasScapiConfig: Boolean(scapiConnection),
                canFallbackToLegacy: Boolean(legacyAuth),
                onFallback: (reason) => this.warn(`SCAPI MRT backend unavailable, using legacy MRT API: ${reason}`),
                onResolve: (backend) => this.logger.debug({ backend }, '[MRT] Pushing bundle via backend'),
            },
            {
                scapi: () => this.pushScapi(scapiConnection, pushOptions),
                legacy: () => this.pushLegacy(pushOptions),
            }
        );
        this.log(`Bundle ${result.bundleId} uploaded`);

        // Surface any non-blocking warnings the MRT backend returned for this deploy
        // (e.g. the x86 environment deprecation notice). `this.warn` prints to stderr in
        // yellow and does not throw, so the push still succeeds.
        for (const w of result.warnings) {
            this.warn(w);
        }

        if (flags.wait && target) {
            this.log(`Waiting for deployment to ${target}...`);
            if (result.backend === 'scapi') {
                if (!scapiConnection || !result.deploymentId) {
                    this.warn('SCAPI did not return a deployment ID; cannot wait for the deployment to complete.');
                    return;
                }
                await waitForDeploymentScapi(scapiConnection, {
                    storefrontId: projectSlug,
                    environmentId: target,
                    deploymentId: result.deploymentId,
                    onPoll: (info) => this.log(`  ${target}: ${info.status} (${info.elapsedSeconds}s)`),
                });
            } else {
                await this.waitLegacy(projectSlug, target);
            }
            this.log(`Deployment complete — bundle ${result.bundleId} is live on ${target}`);
        }
    }

    protected override supportsScapiMrt(): boolean {
        return true;
    }

    /** Upload a bundle (v1, or v2 with `--bundle-version 2`) through the legacy MRT Cloud API (API key auth). */
    private async pushLegacy(options: PushBundleOptions): Promise<PushOutcome> {
        const { message, config, buildDirectory, projectDirectory, projectSlug, target, bundleVersion } = options;
        const origin = this.resolvedConfig.values.mrtOrigin || DEFAULT_MRT_ORIGIN;
        const auth = this.getMrtAuth();
        const client = createMrtClient({ origin }, auth);

        if (bundleVersion === '2') {
            const bundle = await createBundleV2(toV2BundleOptions(options));

            this.log(`Uploading v2 bundle to ${origin}`);
            const uploaded = await uploadBundleV2(client, projectSlug, bundle);
            const warnings = [...uploaded.warnings];
            // The v2 upload endpoint is upload-only, so deploy separately when a target is given.
            if (target) {
                const deployment = await createDeployment(
                    { projectSlug, targetSlug: target, bundleId: uploaded.bundleId, origin },
                    auth
                );
                warnings.push(...(deployment.warnings ?? []));
            }
            return { backend: 'legacy', bundleId: uploaded.bundleId, warnings };
        }

        const bundle = await createBundle({
            message,
            ssr_parameters: config.ssrParameters,
            ssr_only: config.ssrOnly,
            ssr_shared: config.ssrShared,
            buildDirectory,
            projectDirectory,
            projectSlug,
        });

        this.log(`Uploading bundle to ${origin}`);
        const result = await uploadBundle(client, projectSlug, bundle, target);
        return { backend: 'legacy', bundleId: result.bundleId, warnings: result.warnings ?? [] };
    }

    /**
     * Upload a v2 bundle through the SCAPI Storefront Deployments API (OAuth), then
     * deploy it when a target is given (the SCAPI upload endpoint is upload-only).
     */
    private async pushScapi(conn: ScapiMrtConnection | undefined, options: PushBundleOptions): Promise<PushOutcome> {
        // runMrtWithFallback only selects SCAPI when a connection exists
        if (!conn) {
            throw new Error(mrtScapiUnavailableMessage());
        }
        const { projectSlug, target } = options;
        const bundle = await createBundleV2(toV2BundleOptions(options));

        this.log(`Uploading bundle via SCAPI (${conn.shortCode})`);
        const uploaded = await uploadBundleScapi(conn, { storefrontId: projectSlug, bundle });
        if (!target) {
            return { backend: 'scapi', bundleId: uploaded.bundleId, warnings: uploaded.warnings };
        }

        // The bundle now exists on SCAPI; rethrow deploy failures as plain errors so
        // runMrtWithFallback does not fall back to legacy and upload a second bundle.
        try {
            const deployment = await createDeploymentScapi(conn, {
                storefrontId: projectSlug,
                environmentId: target,
                bundleId: uploaded.bundleId,
            });
            return {
                backend: 'scapi',
                bundleId: uploaded.bundleId,
                warnings: uploaded.warnings,
                deploymentId: deployment.deploymentId,
            };
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            throw new Error(`Bundle ${uploaded.bundleId} uploaded but the deployment to ${target} failed: ${reason}`);
        }
    }

    private async waitLegacy(projectSlug: string, target: string): Promise<void> {
        let lastState = '';
        await waitForEnv(
            {
                projectSlug,
                slug: target,
                origin: this.resolvedConfig.values.mrtOrigin || DEFAULT_MRT_ORIGIN,
                onPoll: (info) => {
                    if (info.state !== lastState) {
                        lastState = info.state;
                        this.log(`  ${target}: ${info.state} (${info.elapsedSeconds}s)`);
                    }
                },
            },
            this.getMrtAuth()
        );
    }

    /**
     * Whether WebDAV can fall back to an Account Manager browser login (built-in public client)
     * when neither a WebDAV access key nor an API client is configured. Only for interactive
     * terminals, since the login waits for the browser; never in CI.
     *
     * Environment variables:
     * - `CI` (optional): when set (e.g. `true`), disables the browser login.
     * - `SFCC_AUTH_METHODS` (optional): when set, must include `user` (e.g. `basic,user`).
     */
    private canUseBrowserLoginForWebDav(): boolean {
        if (!process.stdin.isTTY || process.env.CI) return false;
        const authMethods = this.resolvedConfig.values.authMethods;
        return !authMethods || authMethods.includes('user');
    }

    /**
     * Generate and deploy cartridge metadata to B2C instance.
     * This is a pre-MRT-push step that ensures Page Designer metadata is current.
     */
    private async generateAndDeployCartridge(projectDirectory: string): Promise<void> {
        const metadataDir = path.join(projectDirectory, CARTRIDGES_BASE_DIR, SFNEXT_BASE_CARTRIDGE_OUTPUT_DIR);

        try {
            this.log('Generating cartridge metadata before MRT push...');

            // Ensure the metadata directory exists
            if (!fs.existsSync(metadataDir)) {
                fs.mkdirSync(metadataDir, { recursive: true });
            }

            await generateMetadata(projectDirectory, metadataDir);
            this.log('Cartridge metadata generated successfully!');

            this.log('Deploying cartridge to Commerce Cloud...');

            if (!this.resolvedConfig.hasB2CInstanceConfig()) {
                this.warn('B2C instance not configured, skipping cartridge deployment');
                return;
            }

            const browserLogin = this.canUseBrowserLoginForWebDav();
            if (!this.resolvedConfig.hasBasicAuthConfig() && !this.resolvedConfig.hasOAuthConfig()) {
                if (!browserLogin) {
                    this.warn('WebDAV credentials not configured, skipping cartridge deployment');
                    return;
                }
                this.log('No WebDAV credentials configured, using Account Manager browser sign-in...');
            }

            const instance = this.resolvedConfig.createB2CInstance({ defaultWebDavClient: browserLogin });
            if (!instance.config.codeVersion) {
                // SCAPI/OCAPI with an API client, otherwise read from WebDAV
                const activeVersion = await createScriptsBackend({ instance }).getActiveCodeVersion();
                if (!activeVersion?.id) {
                    this.warn('No active code version found, skipping cartridge deployment');
                    return;
                }
                instance.config.codeVersion = activeVersion.id;
                this.log(`Using active code version "${activeVersion.id}"`);
            }

            const cartridgeSrc = path.join(projectDirectory, CARTRIDGES_BASE_DIR, SFNEXT_BASE_CARTRIDGE_NAME);
            const cartridges: CartridgeMapping[] = [
                {
                    name: SFNEXT_BASE_CARTRIDGE_NAME,
                    src: cartridgeSrc,
                    dest: SFNEXT_BASE_CARTRIDGE_NAME,
                },
            ];

            await uploadCartridges(instance, cartridges, {
                ignoreDirs: this.resolvedConfig.values.cartridgeIgnoreDirs,
            });
            this.log('Cartridge deployed successfully!');
        } catch (cartridgeError) {
            // Don't fail the push if cartridge generation/deployment fails
            this.warn(`Failed to generate or deploy cartridge: ${(cartridgeError as Error).message}`);
        }
    }
}
