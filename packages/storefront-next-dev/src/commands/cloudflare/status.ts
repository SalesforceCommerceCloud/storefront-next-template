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
 * `sfnext cloudflare status` — provisioning, active release, SCAPI health, and
 * recent versions for one realm, by delegating to `b2c edge status` (see
 * `./_shared/b2c`). Provisioning completeness is reported entirely
 * through the response's `warnings[]` (relayed to stderr by
 * `delegateToB2c` before this command's own rendering runs) rather than
 * dedicated fields.
 */
export default class Status extends Command {
    static description = 'Cloudflare deployment status — provisioning, active release, SCAPI health, recent versions.';

    static examples = [
        '<%= config.bin %> cloudflare status',
        '<%= config.bin %> cloudflare status --org-id acme_001',
        '<%= config.bin %> cloudflare status --json',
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
            description: 'Print the raw JSON response instead of a formatted summary',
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
        const { flags } = await this.parse(Status);
        const json = resolveJsonMode({ json: flags.json, plain: flags.plain });

        const b2cArgs: string[] = [];
        if (flags['org-id']) b2cArgs.push('--org-id', flags['org-id']);

        delegateToB2c(
            this,
            json,
            'status',
            b2cArgs,
            { adminUrl: flags.url, adminSecret: flags['admin-secret'] },
            (data) => {
                this.renderPlainSnapshot((data.snapshot ?? {}) as Record<string, unknown>);
            }
        );
    }

    /**
     * Plain-mode snapshot — sectioned line-by-line output.
     */
    private renderPlainSnapshot(status: Record<string, unknown>): void {
        this.log('Cloudflare Runtime Status');
        this.log('─'.repeat(40));

        this.log(`  Environment:  ${String(status.environment ?? 'unknown')}`);
        this.log(`  Enabled:      ${status.enabled === false ? 'no (kill-switch active)' : 'yes'}`);
        if (typeof status.opsBuildCommit === 'string') this.log(`  Platform:     ${status.opsBuildCommit}`);

        const scapi = status.scapi as { health?: string; detail?: string } | undefined;
        if (scapi?.health) {
            const marker =
                scapi.health === 'healthy' ? '[ok]' : scapi.health === 'degraded' ? '[degraded]' : '[unknown]';
            this.log(`  SCAPI:        ${marker} ${scapi.health}${scapi.detail ? ` (${scapi.detail})` : ''}`);
        }

        const hasRealmInfo =
            status.orgId !== undefined ||
            status.sites !== undefined ||
            status.defaultSiteId !== undefined ||
            status.shortCode !== undefined ||
            status.scapiBaseUrl !== undefined ||
            status.slasClientId !== undefined;

        if (hasRealmInfo) {
            this.log('');
            this.log('  Realm:');
            if (status.orgId) this.log(`    Org ID:      ${String(status.orgId)}`);
            if (Array.isArray(status.sites) && status.sites.length > 0) {
                this.log(`    Sites:       ${status.sites.join(', ')}`);
            }
            if (status.defaultSiteId) this.log(`    Default:     ${String(status.defaultSiteId)}`);
            if (status.scapiBaseUrl) this.log(`    SCAPI:       ${String(status.scapiBaseUrl)}`);
            // `shortCode` is `undefined` on a proxied realm with no short code
            // configured (see `CloudflarePlatformContext.getScapiShortCode()`) — omitted
            // entirely rather than printed as a placeholder, same as every
            // other optional field in this section.
            if (status.shortCode) this.log(`    Short code:  ${String(status.shortCode)}`);
            if (status.slasClientId) this.log(`    SLAS client: ${String(status.slasClientId)}`);
        }

        this.log('');
        if (typeof status.activeVersion === 'string') {
            this.log(`  Active Release:  ${status.activeVersion}`);
        } else {
            this.log('  Active Release:  (none — no version activated for this realm)');
        }

        const hasReleaseMeta = status.lastPushedAt !== undefined || status.stagedVersions !== undefined;
        if (hasReleaseMeta) {
            this.log('');
            this.log('  Releases:');
            if (typeof status.lastPushedAt === 'number') {
                this.log(`    Last push:   ${new Date(status.lastPushedAt).toISOString()}`);
            }
            if (typeof status.stagedVersions === 'number') {
                const plural = status.stagedVersions === 1 ? 'version' : 'versions';
                this.log(`    Staged:      ${status.stagedVersions} ${plural} not yet activated`);
            }
        }

        if (Array.isArray(status.recentVersions) && status.recentVersions.length > 0) {
            this.log('');
            this.log('  Recent Versions:');
            for (const entry of status.recentVersions as Array<Record<string, unknown>>) {
                const marker = status.activeVersion === entry.versionId ? ' *' : '';
                const uploadedAt = typeof entry.uploadedAt === 'number' ? new Date(entry.uploadedAt).toISOString() : '';
                this.log(`    ${String(entry.versionId ?? '')}${marker}  ${uploadedAt}`);
            }
        }
    }
}
