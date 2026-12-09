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
import { VERCEL_CONFIG_FILE, initVercel } from '../../runtimes/vercel/init';

/**
 * `sfnext vercel init` — prepares a project for Vercel. Required before any build that targets Vercel.
 */
export default class VercelInit extends Command {
    static description = `Prepare the project for Vercel: write ${VERCEL_CONFIG_FILE} and ignore local Vercel files`;

    static examples = ['<%= config.bin %> <%= command.id %>', '<%= config.bin %> <%= command.id %> -d ./my-project'];

    static flags = {
        ...commonFlags,
        force: Flags.boolean({
            description: `Overwrite an existing ${VERCEL_CONFIG_FILE} that is not a Storefront Next config`,
            default: false,
        }),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(VercelInit);

        let result;
        try {
            result = initVercel({ projectDirectory: flags['project-directory'], force: flags.force });
        } catch (error) {
            this.error(error instanceof Error ? error.message : String(error));
        }

        this.log(result.configWritten ? `Wrote ${VERCEL_CONFIG_FILE}.` : `${VERCEL_CONFIG_FILE} is already set up.`);
        if (result.gitignoreAdded.length > 0) {
            this.log(`Added to .gitignore: ${result.gitignoreAdded.join(', ')}`);
        }
        this.log(
            'Next: install @vercel/react-router in the project (`pnpm add @vercel/react-router`), commit, then ' +
                'build with `sfnext vercel build` or let Vercel build on push.'
        );
    }
}
