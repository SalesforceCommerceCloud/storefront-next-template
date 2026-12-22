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
import fs from 'node:fs';
import { join } from 'node:path';
import { commonFlags, schemaFlag } from '../../flags.js';
import { hasInspector } from '../../graphql/schema-diff.js';
import { compareSchemas, FAIL_ON_LEVELS, readBaseSchema, REPORT_FORMATS } from '../../graphql/schema-report.js';

export default class SchemaDiff extends Command {
    static description =
        'Compare the GraphQL schema contract with the one on a git ref and fail on breaking changes. Needs @graphql-inspector/core.';

    static examples = [
        '<%= config.bin %> <%= command.id %> --base origin/main',
        '<%= config.bin %> <%= command.id %> --base origin/main --format markdown',
        '<%= config.bin %> <%= command.id %> --base origin/main --fail-on none',
    ];

    static flags = {
        ...commonFlags,
        base: Flags.string({
            description:
                'Git ref that holds the accepted schema, for example origin/main; it must be fetched (in CI: git fetch --depth=1 origin <branch>)',
            required: true,
        }),
        schema: schemaFlag,
        'fail-on': Flags.option({
            description:
                'Lowest change level that fails the command; none reports only, for projects that approve breaking changes another way',
            options: FAIL_ON_LEVELS,
            default: 'breaking',
        })(),
        format: Flags.option({
            description: 'Report format',
            options: REPORT_FORMATS,
            default: 'text',
        })(),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(SchemaDiff);
        if (!(await hasInspector())) {
            this.error(
                '@graphql-inspector/core is not installed. Add it to the project (pnpm add -D @graphql-inspector/core).'
            );
        }
        const projectDirectory = flags['project-directory'];
        const file = join(projectDirectory, flags.schema);
        if (!fs.existsSync(file)) this.error(`Schema file not found: ${file}`);
        let baseSdl: string | undefined;
        try {
            baseSdl = readBaseSchema({ ref: flags.base, file: flags.schema, cwd: projectDirectory });
        } catch (error) {
            this.error((error as Error).message);
        }
        if (baseSdl === undefined) {
            this.log(`No schema at ${flags.base}:${flags.schema}; nothing to compare (a new schema).`);
            return;
        }
        const { failed, output } = await compareSchemas({
            baseSdl,
            headSdl: fs.readFileSync(file, 'utf8'),
            failOn: flags['fail-on'],
            format: flags.format,
        });
        this.log(output);
        if (failed) this.exit(1);
    }
}
