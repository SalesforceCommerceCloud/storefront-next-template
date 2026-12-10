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
import path from 'node:path';
import { Flags } from '@oclif/core';
import { AuditCommand } from '../../audit/command';
import { PAPER_SIZES, exportAuditPdf } from '../../audit/export';
import { text, workspaceFlag, workspaceFor } from '../../audit/flags';
import { commonFlags } from '../../flags';

export default class Export extends AuditCommand {
    static override hidden = true;
    protected static override readonly reportsUsage = false;
    static override summary = 'Export a finished audit report as a PDF';
    static override description =
        "Prints the latest run's report (or --run's) to a PDF and prints the file's path. The PDF is written as audit-report.pdf to the run folder (beside the file, with --input) unless --out names another file. Uses the same Chromium as prepare, downloading it once if it is missing.";
    static override examples = [
        '<%= config.bin %> <%= command.id %>',
        '<%= config.bin %> <%= command.id %> --paper a4 --out ./launch-review.pdf',
        '<%= config.bin %> <%= command.id %> --input ./audit-result.json',
    ];
    static override flags = {
        ...commonFlags,
        workspace: workspaceFlag('The audit workspace; its latest run is exported unless --run names another', {
            exclusive: ['input'],
        }),
        input: text({
            exclusive: ['workspace', 'run'],
            helpValue: '<file>',
            description: 'A finished audit-result.json, exported on its own',
        }),
        run: text({ helpValue: '<id>', description: 'The run to export, e.g. 2026-10-14T10-26-00Z (default: latest)' }),
        out: text({ helpValue: '<file>', description: 'Where to write the PDF (default: <run>/audit-report.pdf)' }),
        paper: Flags.option({ description: 'Paper size', options: PAPER_SIZES, default: 'letter' })(),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(Export);
        const file = await exportAuditPdf({
            ...(flags.input === undefined ? { workspace: workspaceFor(flags) } : { input: path.resolve(flags.input) }),
            run: flags.run,
            out: flags.out === undefined ? undefined : path.resolve(flags.out),
            paper: flags.paper,
            log: (message) => {
                this.logToStderr(message);
                return Promise.resolve();
            },
        });
        this.log(file);
    }
}
