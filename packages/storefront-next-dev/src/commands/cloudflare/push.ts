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

import { Command, Flags } from '@oclif/core';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { delegateToB2c, flagWasGiven } from './_shared/b2c';
import { buildDescriptor, writeBuildDescriptor } from './_shared/build-descriptor';
import { EXIT_USAGE, resolveJsonMode } from './_shared/exit-codes';

/**
 * `sfnext cloudflare push` — build the storefront for the Cloudflare runtime, then
 * upload it as a new version via `b2c edge push`. The build step and the
 * `build/server/index.js` existence check happen here, in-process;
 * everything after `--from` — admin-flag resolution, provisioning
 * warnings, asset/bundle collection, the upload itself — is the
 * installed `b2c` CLI's `Cloudflare` plugin (see `./_shared/b2c`).
 */
export default class Push extends Command {
    static description = 'Build the storefront for the Cloudflare runtime and upload it as a new version';

    static examples = [
        '<%= config.bin %> cloudflare push                                  # stage only (default)',
        '<%= config.bin %> cloudflare push --activate                       # stage + activate immediately',
        '<%= config.bin %> cloudflare push --tag v1.2.3 --uploaded-by ci',
        '<%= config.bin %> cloudflare push --org-id acme_001',
        '<%= config.bin %> cloudflare push -d ./my-project',
    ];

    static flags = {
        'project-directory': Flags.string({
            char: 'd',
            description: 'Project directory',
            default: process.cwd(),
        }),
        url: Flags.string({
            env: 'ADMIN_URL',
            description: 'Platform runtime URL (env: ADMIN_URL)',
        }),
        'admin-secret': Flags.string({
            description: 'Admin secret for authentication (env: ADMIN_SECRET)',
            env: 'ADMIN_SECRET',
        }),
        'org-id': Flags.string({
            description:
                'Organization ID (e.g. f_ecom_acme_001). Falls back to ORG_ID, then PUBLIC__app__commerce__api__organizationId.',
            env: 'ORG_ID',
        }),
        activate: Flags.boolean({
            description: 'Activate the uploaded version immediately (default: stage only)',
            default: false,
        }),
        tag: Flags.string({
            description: 'Release tag for this upload (defaults to the git commit of the build output)',
        }),
        'uploaded-by': Flags.string({
            description: 'Who uploaded this bundle (defaults to $USER)',
        }),
        'skip-build': Flags.boolean({
            description:
                'Skip running `react-router build` before upload. Use when the build/ output is already up-to-date.',
            default: false,
        }),
        json: Flags.boolean({
            description: 'Emit structured JSON and use canonical exit codes.',
            default: false,
        }),
        plain: Flags.boolean({
            description: 'Force human-readable output even when stdout is piped/redirected.',
            default: false,
        }),
        quiet: Flags.boolean({
            char: 'q',
            description: 'Suppress informational stderr output (errors still surface).',
            default: false,
        }),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(Push);
        const json = resolveJsonMode({ json: flags.json, plain: flags.plain });
        const quiet = flags.quiet;

        const info = (msg: string): void => {
            if (!json && !quiet) this.log(msg);
        };

        const projectDir = resolve(flags['project-directory']);
        const buildDir = resolve(projectDir, 'build');
        const serverDir = resolve(buildDir, 'server');
        const clientDir = resolve(buildDir, 'client');

        // Build first (unless --skip-build). `RUNTIME_TARGET=cloudflare` is
        // stamped here so `storefrontNext()` composes the Cloudflare plugin
        // set without the customer touching their `vite.config.ts`. This
        // mirrors `sfnext cloudflare dev`, which sets the same env var when it
        // spawns `react-router dev`.
        if (!flags['skip-build']) {
            info('Building Cloudflare bundle...');
            const result = spawnSync('react-router', ['build'], {
                cwd: projectDir,
                stdio: json || quiet ? 'pipe' : 'inherit',
                env: { ...process.env, RUNTIME_TARGET: 'cloudflare' },
                shell: false,
            });
            if (result.error) {
                // Fall back to `pnpm exec` so the customer doesn't need a
                // global `react-router` binary.
                const fallback = spawnSync('pnpm', ['exec', 'react-router', 'build'], {
                    cwd: projectDir,
                    stdio: json || quiet ? 'pipe' : 'inherit',
                    env: { ...process.env, RUNTIME_TARGET: 'cloudflare' },
                    shell: false,
                });
                if (fallback.error || fallback.status !== 0) {
                    this.error(`Cloudflare build failed: ${fallback.error?.message ?? `exit ${fallback.status}`}`, {
                        exit: 2,
                    });
                }
            } else if (result.status !== 0) {
                this.error(`Cloudflare build failed with exit code ${result.status}`, { exit: 2 });
            }
            info('✓ Cloudflare bundle built');
        }

        if (!existsSync(serverDir) || !existsSync(resolve(serverDir, 'index.js'))) {
            this.error(
                'No build/server/index.js found. Run with --skip-build only when the build is already current.',
                {
                    exit: 2,
                }
            );
        }
        if (!existsSync(clientDir)) {
            this.error(
                'No build/client/ directory found. Run with --skip-build only when the build is already current.',
                {
                    exit: 2,
                }
            );
        }

        // Write `edge-build.json` unconditionally once the build output is
        // confirmed to exist above — including on a `--skip-build` run
        // against an already-current build — so `b2c edge push --from`
        // always finds a fresh descriptor to read framework metadata from.
        let descriptor: ReturnType<typeof buildDescriptor>;
        try {
            descriptor = buildDescriptor(projectDir);
        } catch (err) {
            this.error(err instanceof Error ? err.message : String(err), { exit: EXIT_USAGE });
        }
        writeBuildDescriptor(buildDir, descriptor);
        info('✓ Wrote edge-build.json');

        const b2cArgs: string[] = ['--from', buildDir];
        if (flags['org-id']) b2cArgs.push('--org-id', flags['org-id']);
        if (flags.activate) b2cArgs.push('--activate');
        if (flags.tag !== undefined) b2cArgs.push('--tag', flags.tag);
        if (flags['uploaded-by'] !== undefined) b2cArgs.push('--uploaded-by', flags['uploaded-by']);

        info(`Uploading to ${flags['org-id'] ?? 'the configured realm'}...`);

        delegateToB2c(
            this,
            json,
            'push',
            b2cArgs,
            { adminUrl: flags.url, adminSecret: flags['admin-secret'] },
            (data) => {
                const orgId = String(data.orgId ?? '');
                const versionId = String(data.versionId ?? '');
                const active = data.active === true;
                this.log(`\nPushed ${versionId} to ${orgId}${active ? ' (active)' : ' (staged)'}`);
                this.log(`  Assets:       ${typeof data.assetsCount === 'number' ? data.assetsCount : 0}`);
                if (typeof data.tag === 'string') this.log(`  Tag:          ${data.tag}`);
                this.log(`  Uploaded by:  ${String(data.uploadedBy ?? '')}`);
                if (!active) {
                    const urlFlag = flagWasGiven(this.argv, 'url') ? ` --url ${flags.url}` : '';
                    this.log(
                        `\nActivate it with: ${this.config.bin} cloudflare activate ${versionId} --org-id ${orgId}${urlFlag}`
                    );
                }
            }
        );
    }
}
