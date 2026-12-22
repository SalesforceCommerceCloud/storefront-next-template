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
 * `sfnext cloudflare versions` — list all uploaded Cloudflare bundle versions for a
 * realm by delegating to `b2c edge versions` (see `./_shared/b2c`).
 */
export default class Versions extends Command {
    static description = 'List all uploaded Cloudflare bundle versions for a realm';

    static examples = [
        '<%= config.bin %> cloudflare versions --org-id acme_001',
        '<%= config.bin %> cloudflare versions --org-id acme_001 --json',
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
            description: 'Print the raw JSON response instead of a formatted table',
            default: false,
        }),
        plain: Flags.boolean({
            description: 'Force human-readable line-by-line output.',
            default: false,
        }),
        quiet: Flags.boolean({
            char: 'q',
            description: 'Suppress informational stderr output (errors still surface).',
            default: false,
        }),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(Versions);
        const json = resolveJsonMode({ json: flags.json, plain: flags.plain });

        const b2cArgs: string[] = [];
        if (flags['org-id']) b2cArgs.push('--org-id', flags['org-id']);

        delegateToB2c(
            this,
            json,
            'versions',
            b2cArgs,
            { adminUrl: flags.url, adminSecret: flags['admin-secret'] },
            (data) => {
                this.renderPlainSnapshot((data.snapshot ?? {}) as Record<string, unknown>);
            }
        );
    }

    /**
     * Plain-mode snapshot — column-aligned table.
     */
    private renderPlainSnapshot(snapshot: Record<string, unknown>): void {
        this.log(`Realm:          ${String(snapshot.realmId ?? '')}`);
        this.log(`Active version: ${String(snapshot.activeVersion ?? '(none)')}`);
        this.log(`Latest version: ${String(snapshot.latestVersion ?? '(none)')}`);
        this.log('');

        const versions = Array.isArray(snapshot.versions) ? (snapshot.versions as Array<Record<string, unknown>>) : [];
        if (versions.length === 0) {
            this.log('No versions uploaded yet.');
            return;
        }

        const rows = versions.map((v) => ({
            version: String(v.versionId ?? ''),
            active: v.versionId === snapshot.activeVersion ? 'yes' : '',
            uploaded:
                typeof v.uploadedAt === 'number' ? new Date(v.uploadedAt).toISOString() : String(v.uploadedAt ?? ''),
            by: typeof v.uploadedBy === 'string' ? v.uploadedBy : '',
            tag: typeof v.tag === 'string' ? v.tag : '',
            assets: String(v.assetsCount ?? 0),
            kb: formatKb(typeof v.bundleBytes === 'number' ? v.bundleBytes : undefined),
        }));

        const widths = {
            version: Math.max(7, ...rows.map((r) => r.version.length)),
            active: Math.max(7, ...rows.map((r) => r.active.length)),
            uploaded: Math.max(20, ...rows.map((r) => r.uploaded.length)),
            by: Math.max(7, ...rows.map((r) => r.by.length)),
            tag: Math.max(3, ...rows.map((r) => r.tag.length)),
            assets: Math.max(6, ...rows.map((r) => r.assets.length)),
            kb: Math.max(9, ...rows.map((r) => r.kb.length)),
        };

        const pad = (s: string, w: number): string => (s.length >= w ? s : s + ' '.repeat(w - s.length));
        const header = `${pad('Version', widths.version)}  ${pad('Active?', widths.active)}  ${pad(
            'Uploaded',
            widths.uploaded
        )}  ${pad('By', widths.by)}  ${pad('Tag', widths.tag)}  ${pad('Assets', widths.assets)}  ${pad(
            'Bundle (KB)',
            widths.kb
        )}`;
        this.log(header);
        this.log('-'.repeat(header.length));
        for (const r of rows) {
            this.log(
                `${pad(r.version, widths.version)}  ${pad(r.active, widths.active)}  ${pad(
                    r.uploaded,
                    widths.uploaded
                )}  ${pad(r.by, widths.by)}  ${pad(r.tag, widths.tag)}  ${pad(r.assets, widths.assets)}  ${pad(
                    r.kb,
                    widths.kb
                )}`
            );
        }
    }
}

/**
 * Format byte count as KB. Avoids pulling in a date/format library.
 */
function formatKb(bytes: number | undefined): string {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '-';
    return `${(bytes / 1024).toFixed(1)} KB`;
}
