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

/**
 * `sfnext vercel build` — build the storefront into `.vercel/output` with the Vercel runtime selected.
 */
export default class VercelBuild extends Command {
    static description = 'Build the storefront for Vercel (wraps `vercel build`)';

    static examples = ['<%= config.bin %> <%= command.id %>', '<%= config.bin %> <%= command.id %> --prod'];

    static flags = {
        ...commonFlags,
        prod: Flags.boolean({ description: 'Build with production environment variables', default: false }),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(VercelBuild);
        try {
            runVercelCli(flags['project-directory'], ['build', ...(flags.prod ? ['--prod'] : [])]);
        } catch (error) {
            this.error(error instanceof Error ? error.message : String(error));
        }
    }
}
