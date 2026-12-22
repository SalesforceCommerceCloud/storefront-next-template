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
import { commonFlags } from '../../flags';
import { runVercelCli } from '../../runtimes/vercel/cli';
import { stageMonorepoDeploy } from '../../runtimes/vercel/stage';

/**
 * `sfnext vercel push` (alias `vercel deploy`) — build for Vercel, then deploy the prebuilt output.
 */
export default class VercelPush extends Command {
    static description = 'Build the storefront for Vercel and push it (wraps vercel build + vercel deploy --prebuilt)';

    static aliases = ['vercel:deploy'];

    static examples = [
        '<%= config.bin %> <%= command.id %>',
        '<%= config.bin %> <%= command.id %> --prod',
        '<%= config.bin %> <%= command.id %> --prod --skip-domain',
    ];

    static flags = {
        ...commonFlags,
        prod: Flags.boolean({ description: 'Deploy to production', default: false }),
        'skip-domain': Flags.boolean({
            description: 'Production only: do not assign the production domain (promote later with `vercel promote`)',
            default: false,
            dependsOn: ['prod'],
        }),
        'skip-build': Flags.boolean({
            description: 'Deploy the existing .vercel/output without rebuilding',
            default: false,
        }),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(VercelPush);
        const dir = flags['project-directory'];
        const prod = flags.prod ? ['--prod'] : [];
        try {
            if (!flags['skip-build']) {
                runVercelCli(dir, ['build', ...prod]);
            }
            const deployArgs = ['deploy', '--prebuilt', ...prod, ...(flags['skip-domain'] ? ['--skip-domain'] : [])];
            // In a monorepo checkout the prebuilt output only deploys from a staged copy.
            const staged = stageMonorepoDeploy(dir);
            try {
                runVercelCli(dir, deployArgs, { cwd: staged?.directory });
            } finally {
                staged?.cleanup();
            }
        } catch (error) {
            this.error(error instanceof Error ? error.message : String(error));
        }
    }
}
