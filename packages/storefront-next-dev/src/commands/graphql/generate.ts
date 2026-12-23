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
import { commonFlags } from '../../flags.js';
import { loadGraphqlOperationsApi } from '../../graphql/load-api.js';

export default class Generate extends Command {
    static description =
        'Generate the typed GraphQL operations, the persisted-operations manifest, the resolver types, the effect types and the schema file, exactly as the build does. Needs the GraphQL operations plugin, which `storefrontNext({ graphql })` adds to the Vite config of the project.';

    static examples = ['<%= config.bin %> <%= command.id %>', '<%= config.bin %> <%= command.id %> --check'];

    static flags = {
        ...commonFlags,
        check: Flags.boolean({
            description: 'Write nothing; fail and list the files that are out of date (for CI)',
            default: false,
        }),
        'if-present': Flags.boolean({
            description:
                'Succeed with "nothing to generate" when the project has no GraphQL operations plugin (a project without a schema source)',
            default: false,
        }),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(Generate);
        const api = await loadGraphqlOperationsApi(flags['project-directory']);
        if (!api) {
            if (flags['if-present']) {
                this.log('No GraphQL operations plugin in this project: nothing to generate.');
                return;
            }
            this.error(
                `No generating GraphQL operations plugin found in the Vite config of ${flags['project-directory']}. Pass \`graphql\` to \`storefrontNext()\` and check that its schema module exists and that \`graphql\` and \`@graphql-codegen/visitor-plugin-common\` are installed, or run the command in the project that has the GraphQL feature. A plugin with \`generate: false\` leaves generation to GraphQL Code Generator: run graphql-codegen instead.`
            );
        }
        if (flags.check) {
            const pending = await api.check();
            const lines = [
                ...pending.written.map((file) => `  changed or missing: ${file}`),
                ...pending.removed.map((file) => `  obsolete: ${file}`),
            ];
            if (lines.length === 0) {
                this.log('GraphQL generated files are up to date.');
                return;
            }
            this.error(
                `GraphQL generated files are out of date:\n${lines.join('\n')}\nRun "sfnext graphql generate" and commit the result.`
            );
        }
        const { result, blocked } = await api.generate();
        if (blocked) this.error(blocked);
        if (result.written.length === 0 && result.removed.length === 0) {
            this.log('GraphQL generated files are up to date.');
            return;
        }
        this.log(`${result.operations.length} operations.`);
        for (const file of result.written) this.log(`  written ${file}`);
        for (const file of result.removed) this.log(`  removed ${file}`);
    }
}
