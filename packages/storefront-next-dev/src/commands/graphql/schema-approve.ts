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
import { join } from 'node:path';
import { commonFlags, schemaFlag } from '../../flags.js';
import { approveExceptions, readExceptions, writeExceptions } from '../../graphql/schema-exceptions.js';
import { contractPaths } from '../../graphql/sync-schema.js';

export default class SchemaApprove extends Command {
    static description =
        'Approve the breaking GraphQL schema changes the last build found, so the next build accepts them as the new schema contract.';

    static examples = [
        '<%= config.bin %> <%= command.id %> --all --reason "clients migrated"',
        '<%= config.bin %> <%= command.id %> --path Query.legacy --path Mutation.oldCheckout',
    ];

    static flags = {
        ...commonFlags,
        schema: schemaFlag,
        all: Flags.boolean({ description: 'Approve every pending breaking change', default: false }),
        path: Flags.string({
            description: 'Approve the pending changes on this schema coordinate, for example Query.legacy (repeatable)',
            multiple: true,
            default: [],
        }),
        reason: Flags.string({ description: 'Why the changes are acceptable; recorded in the exceptions file' }),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(SchemaApprove);
        const file = contractPaths(join(flags['project-directory'], flags.schema)).exceptions;
        const pending = readExceptions(file);
        if (pending.length === 0) this.error('No pending breaking changes. Run the build first to find them.');
        let approved;
        try {
            approved = approveExceptions(pending, { all: flags.all, paths: flags.path, reason: flags.reason });
        } catch (error) {
            this.error((error as Error).message);
        }
        writeExceptions(file, approved);
        const count =
            approved.filter((entry) => entry.approved).length - pending.filter((entry) => entry.approved).length;
        this.log(
            count === 0
                ? 'Nothing new to approve; the selected changes are already approved.'
                : `${count} breaking ${count === 1 ? 'change' : 'changes'} approved. Run the build again to accept them.`
        );
    }
}
