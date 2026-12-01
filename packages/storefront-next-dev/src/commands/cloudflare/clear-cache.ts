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
import { delegateToB2c } from './_shared/b2c';
import { resolveJsonMode } from './_shared/exit-codes';

/**
 * `sfnext cloudflare clear-cache` — clear one realm's Cloudflare caches by
 * delegating to `b2c edge clear-cache` (see `./_shared/b2c`). Always
 * clears the whole realm — there is no partial/shell-only mode.
 */
export default class ClearCache extends Command {
    static description = "Clear one realm's Cloudflare caches and report what was and was not cleared";

    static examples = [
        '<%= config.bin %> cloudflare clear-cache --org-id acme_001',
        '<%= config.bin %> cloudflare clear-cache --org-id acme_001 --json',
    ];

    static flags = {
        url: Flags.string({
            env: 'ADMIN_URL',
            description: 'Platform runtime URL (env: ADMIN_URL)',
        }),
        'admin-secret': Flags.string({
            description: 'Admin secret for authentication (env: ADMIN_SECRET)',
            env: 'ADMIN_SECRET',
        }),
        'org-id': Flags.string({
            description: 'Organization ID (e.g. acme_001 or f_ecom_acme_001)',
            env: 'ORG_ID',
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
        const { flags } = await this.parse(ClearCache);
        const json = resolveJsonMode({ json: flags.json, plain: flags.plain });

        const b2cArgs: string[] = [];
        if (flags['org-id']) b2cArgs.push('--org-id', flags['org-id']);

        if (!json && !flags.quiet) this.log('Clearing Cloudflare caches...');

        delegateToB2c(
            this,
            json,
            'clear-cache',
            b2cArgs,
            { adminUrl: flags.url, adminSecret: flags['admin-secret'] },
            (data) => {
                this.log(`Realm Cache Cleared — ${String(data.realmId ?? '')}`);
                this.log('─'.repeat(60));
                this.log(`  Epoch:        cache:realm:${String(data.realmId ?? '')} → ${String(data.epoch ?? '')}`);
                const propagationMs = typeof data.propagationMs === 'number' ? data.propagationMs : 0;
                this.log(`  Propagation:  every isolate within ~${Math.round(propagationMs / 1000)}s`);

                this.log('');
                this.log('Cleared');
                for (const entry of (Array.isArray(data.cleared) ? data.cleared : []) as Array<
                    Record<string, unknown>
                >) {
                    this.log(
                        `  ${String(entry.cache ?? '')} (${String(entry.mechanism ?? '')}) — ${String(entry.reach ?? '')}`
                    );
                }

                this.log('');
                this.log('Not Cleared');
                for (const entry of (Array.isArray(data.excluded) ? data.excluded : []) as Array<
                    Record<string, unknown>
                >) {
                    this.log(`  ${String(entry.cache ?? '')} — ${String(entry.reason ?? '')}`);
                }
            }
        );
    }
}
