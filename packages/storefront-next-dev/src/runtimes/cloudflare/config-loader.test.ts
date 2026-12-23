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
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadWorkerConfig } from './config-loader';

/**
 * Mirrors the module's own (now-internal) pinned compatibility date and
 * flags — asserted here as literals rather than imported, since the
 * loader no longer exports them (only `cloudflare push`, now gone, called
 * them from outside this module).
 */
const COMPATIBILITY_DATE = '2025-04-14';
const COMPATIBILITY_FLAGS = ['nodejs_compat'];

/**
 * Baseline env vars for a fully-populated `'dev'`-mode environment.
 * `loadWorkerConfig` only unconditionally requires org id, client id, and
 * default site id — short code is required too, but only when
 * `SCAPI_PROXY_HOST` is unset (see the dedicated describe block below).
 * This baseline includes short code so most tests don't need to think
 * about that conditional. Used as an override individual tests can
 * mutate.
 */
const REQUIRED_ENV: Record<string, string> = {
    PUBLIC__app__commerce__api__organizationId: 'f_ecom_acme_001',
    PUBLIC__app__commerce__api__shortCode: 'zzrf_001',
    PUBLIC__app__commerce__api__clientId: '00000000-0000-0000-0000-000000000000',
    PUBLIC__app__defaultSiteId: 'RefArch',
};

/**
 * Snapshot of every env var name we may touch during the test run. We
 * stash the previous value before each test and restore it after so the
 * suite never leaks state into adjacent test files.
 */
const TRACKED_ENV_VARS = [
    ...Object.keys(REQUIRED_ENV),
    'SCAPI_PROXY_HOST',
    'DIS_HOST',
    'NODE_ENV',
    'SFNEXT_GRAPHQL_REMOTE_TARGET',
    'SFNEXT_CLOUDFLARE_DUMP_CONFIG',
    'PUBLIC_FOO',
    'PUBLIC__bar__baz',
    'SCAPI_FOO',
    'COMMERCE_API_ORG_ID',
    'COMMERCE_API_SHORT_CODE',
    'NOT_ALLOWED_VAR',
];

let envBackup: Record<string, string | undefined>;
let tmpRoot: string;

beforeEach(() => {
    envBackup = {};
    for (const key of TRACKED_ENV_VARS) {
        envBackup[key] = process.env[key];
        delete process.env[key];
    }
    tmpRoot = mkdtempSync(path.join(tmpdir(), 'sfnext-cloudflare-config-'));
});

afterEach(() => {
    for (const [key, value] of Object.entries(envBackup)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    try {
        rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
        // best-effort cleanup
    }
});

function setRequiredEnv(): void {
    for (const [k, v] of Object.entries(REQUIRED_ENV)) process.env[k] = v;
}

describe('loadWorkerConfig', () => {
    describe('happy path', () => {
        it('produces a fully resolved Cloudflare runtime config in dev mode', async () => {
            setRequiredEnv();
            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });

            // Worker name derives from the org id via realmSlug.
            expect(workerConfig.name).toBe('sfnext-acme-001');
            expect(workerConfig.compatibility_date).toBe('2025-04-14');
            expect(workerConfig.compatibility_flags).toEqual(['nodejs_compat']);
            expect(workerConfig.observability).toEqual({ enabled: true, head_sampling_rate: 1 });
            expect(typeof workerConfig.main).toBe('string');
            expect((workerConfig.main as string).length).toBeGreaterThan(0);

            expect(workerConfig.durable_objects).toBeUndefined();
            expect(workerConfig.migrations).toBeUndefined();

            // Allowlisted vars echoed verbatim.
            const vars = workerConfig.vars as Record<string, string>;
            expect(vars.PUBLIC__app__commerce__api__organizationId).toBe('f_ecom_acme_001');
            expect(vars.PUBLIC__app__commerce__api__shortCode).toBe('zzrf_001');

            // Local-dev aliases derived from PUBLIC__ counterparts.
            expect(vars.COMMERCE_API_ORG_ID).toBe('f_ecom_acme_001');
            expect(vars.COMMERCE_API_SHORT_CODE).toBe('zzrf_001');
        });

        it('echoes optional exact-match env vars when present', async () => {
            setRequiredEnv();
            process.env.DIS_HOST = 'images.example.test';
            process.env.NODE_ENV = 'production';

            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            const vars = workerConfig.vars as Record<string, string>;
            expect(vars.DIS_HOST).toBe('images.example.test');
            expect(vars.NODE_ENV).toBe('production');
        });

        it('passes the configured GraphQL target to the dev worker', async () => {
            setRequiredEnv();
            const target = 'service://graphql-engine/api/graphql-remote';
            process.env.SFNEXT_GRAPHQL_REMOTE_TARGET = target;
            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            expect(workerConfig.vars).toMatchObject({ SFNEXT_GRAPHQL_REMOTE_TARGET: target });
        });

        it('echoes additional PUBLIC_, PUBLIC__, and SCAPI_ prefixed vars', async () => {
            setRequiredEnv();
            process.env.PUBLIC_FOO = 'foo-val';
            process.env.PUBLIC__bar__baz = 'bar-val';
            process.env.SCAPI_FOO = 'scapi-val';
            process.env.NOT_ALLOWED_VAR = 'should-not-appear';

            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            const vars = workerConfig.vars as Record<string, string>;
            expect(vars.PUBLIC_FOO).toBe('foo-val');
            expect(vars.PUBLIC__bar__baz).toBe('bar-val');
            expect(vars.SCAPI_FOO).toBe('scapi-val');
            expect(vars.NOT_ALLOWED_VAR).toBeUndefined();
        });

        it('populates COMMERCE_API_ORG_ID and COMMERCE_API_SHORT_CODE aliases from PUBLIC__ counterparts', async () => {
            setRequiredEnv();
            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            const vars = workerConfig.vars as Record<string, string>;
            expect(vars.COMMERCE_API_ORG_ID).toBe('f_ecom_acme_001');
            expect(vars.COMMERCE_API_SHORT_CODE).toBe('zzrf_001');
        });
    });

    describe('build mode', () => {
        it('never throws with a completely empty environment', async () => {
            // Deliberately set none of the required env vars.
            await expect(loadWorkerConfig({ cwd: tmpRoot, mode: 'build' })).resolves.toBeDefined();
        });

        it('produces an empty vars object and a constant worker name', async () => {
            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'build' });

            expect(workerConfig.vars).toEqual({});
            expect(workerConfig.name).toBe('sfnext-cloudflare');
            expect(workerConfig.compatibility_date).toBe(COMPATIBILITY_DATE);
            expect(workerConfig.compatibility_flags).toEqual([...COMPATIBILITY_FLAGS]);
            expect(typeof workerConfig.main).toBe('string');
            expect((workerConfig.main as string).length).toBeGreaterThan(0);
        });

        // The template reads the SLAS secret from `process.env.COMMERCE_API_SLAS_SECRET`. On Cloudflare, workerd fills
        // `process.env` from string bindings only with `nodejs_compat` and a compatibility date of 2025-04-01 or later.
        // Without that a private client silently becomes a public one.
        it('keeps a compatibility config that populates process.env from worker bindings', async () => {
            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'build' });

            expect(String(workerConfig.compatibility_date) >= '2025-04-01').toBe(true);
            expect(workerConfig.compatibility_flags).toContain('nodejs_compat');
            expect(workerConfig.compatibility_flags).not.toContain('nodejs_compat_do_not_populate_process_env');
        });

        it('ignores a fully-set environment — name and vars stay constant/empty regardless', async () => {
            setRequiredEnv();
            process.env.PUBLIC_FOO = 'should-be-ignored';

            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'build' });

            expect(workerConfig.vars).toEqual({});
            expect(workerConfig.name).toBe('sfnext-cloudflare');
        });

        it('omits durable_objects + migrations', async () => {
            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'build' });

            expect(workerConfig.durable_objects).toBeUndefined();
            expect(workerConfig.migrations).toBeUndefined();
        });
    });

    describe('missing required env vars', () => {
        it('throws a single collated error listing every missing key', async () => {
            // Set zero of the required keys.
            await expect(loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' })).rejects.toThrow(
                /Missing required environment variables/
            );

            try {
                await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            } catch (e) {
                const message = (e as Error).message;
                expect(message).toContain('PUBLIC__app__commerce__api__organizationId');
                expect(message).toContain('PUBLIC__app__commerce__api__shortCode');
                expect(message).toContain('PUBLIC__app__commerce__api__clientId');
                expect(message).toContain('PUBLIC__app__defaultSiteId');
            }
        });

        it('throws when only some required keys are present', async () => {
            process.env.PUBLIC__app__commerce__api__organizationId = 'f_ecom_acme_001';
            process.env.PUBLIC__app__commerce__api__shortCode = 'zzrf_001';

            await expect(loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' })).rejects.toThrow(
                /Missing required environment variables/
            );

            try {
                await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            } catch (e) {
                const message = (e as Error).message;
                // Only the still-missing two are listed.
                expect(message).toContain('PUBLIC__app__commerce__api__clientId');
                expect(message).toContain('PUBLIC__app__defaultSiteId');
                expect(message).not.toContain('PUBLIC__app__commerce__api__organizationId');
                expect(message).not.toContain('PUBLIC__app__commerce__api__shortCode');
            }
        });

        it('treats an empty-string env var as missing', async () => {
            setRequiredEnv();
            process.env.PUBLIC__app__commerce__api__shortCode = '';

            await expect(loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' })).rejects.toThrow(
                /PUBLIC__app__commerce__api__shortCode/
            );
        });
    });

    describe('SCAPI_PROXY_HOST / shortCode conditional requirement', () => {
        it('does not require shortCode when SCAPI_PROXY_HOST is set', async () => {
            process.env.PUBLIC__app__commerce__api__organizationId = 'f_ecom_acme_001';
            process.env.PUBLIC__app__commerce__api__clientId = '00000000-0000-0000-0000-000000000000';
            process.env.PUBLIC__app__defaultSiteId = 'RefArch';
            process.env.SCAPI_PROXY_HOST = 'https://acme-001.api.commercecloud.salesforce.com';
            // shortCode deliberately left unset.

            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            const vars = workerConfig.vars as Record<string, string>;
            expect(vars.SCAPI_PROXY_HOST).toBe('https://acme-001.api.commercecloud.salesforce.com');
            expect(vars.PUBLIC__app__commerce__api__shortCode).toBeUndefined();
            expect(vars.COMMERCE_API_SHORT_CODE).toBeUndefined();
        });

        it('still requires shortCode when SCAPI_PROXY_HOST is absent', async () => {
            process.env.PUBLIC__app__commerce__api__organizationId = 'f_ecom_acme_001';
            process.env.PUBLIC__app__commerce__api__clientId = '00000000-0000-0000-0000-000000000000';
            process.env.PUBLIC__app__defaultSiteId = 'RefArch';
            // Neither shortCode nor SCAPI_PROXY_HOST is set.

            await expect(loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' })).rejects.toThrow(
                /PUBLIC__app__commerce__api__shortCode/
            );
        });

        it('treats an empty-string SCAPI_PROXY_HOST the same as unset — shortCode still required', async () => {
            process.env.PUBLIC__app__commerce__api__organizationId = 'f_ecom_acme_001';
            process.env.PUBLIC__app__commerce__api__clientId = '00000000-0000-0000-0000-000000000000';
            process.env.PUBLIC__app__defaultSiteId = 'RefArch';
            process.env.SCAPI_PROXY_HOST = '';

            await expect(loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' })).rejects.toThrow(
                /PUBLIC__app__commerce__api__shortCode/
            );
        });
    });

    describe('.env file parsing', () => {
        it('reads KEY=VALUE pairs and trims whitespace', async () => {
            writeFileSync(
                path.join(tmpRoot, '.env'),
                [
                    `PUBLIC__app__commerce__api__organizationId=f_ecom_envfile_001`,
                    `PUBLIC__app__commerce__api__shortCode=envfile_short`,
                    `PUBLIC__app__commerce__api__clientId=11111111-2222-3333-4444-555555555555`,
                    `PUBLIC__app__defaultSiteId=EnvFileSite`,
                ].join('\n')
            );

            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            const vars = workerConfig.vars as Record<string, string>;
            expect(vars.PUBLIC__app__commerce__api__organizationId).toBe('f_ecom_envfile_001');
            expect(vars.PUBLIC__app__defaultSiteId).toBe('EnvFileSite');
            expect(workerConfig.name).toBe('sfnext-envfile-001');
        });

        it('strips double-quoted, single-quoted values and ignores comments + blank lines', async () => {
            writeFileSync(
                path.join(tmpRoot, '.env'),
                [
                    `# top-of-file comment`,
                    ``,
                    `PUBLIC__app__commerce__api__organizationId="f_ecom_quoted_001"`,
                    `PUBLIC__app__commerce__api__shortCode='single_quoted'`,
                    `   `,
                    `# inline-style comment line`,
                    `PUBLIC__app__commerce__api__clientId=00000000-0000-0000-0000-000000000000`,
                    `PUBLIC__app__defaultSiteId=RefArch`,
                    `SCAPI_PROXY_HOST=https://api.example.test #trailing-comment`,
                ].join('\n')
            );

            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            const vars = workerConfig.vars as Record<string, string>;
            expect(vars.PUBLIC__app__commerce__api__organizationId).toBe('f_ecom_quoted_001');
            expect(vars.PUBLIC__app__commerce__api__shortCode).toBe('single_quoted');
            // Trailing ` #...` comment stripped on unquoted value.
            expect(vars.SCAPI_PROXY_HOST).toBe('https://api.example.test');
        });

        it('ignores malformed keys and lines without an "=" separator', async () => {
            writeFileSync(
                path.join(tmpRoot, '.env'),
                [
                    `# malformed lines below`,
                    `=novaluekey`,
                    `1BAD_KEY=value`,
                    `key with spaces=oops`,
                    `noequalshere`,
                    // valid required keys mixed in
                    `PUBLIC__app__commerce__api__organizationId=f_ecom_acme_001`,
                    `PUBLIC__app__commerce__api__shortCode=zzrf_001`,
                    `PUBLIC__app__commerce__api__clientId=00000000-0000-0000-0000-000000000000`,
                    `PUBLIC__app__defaultSiteId=RefArch`,
                ].join('\n')
            );

            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            const vars = workerConfig.vars as Record<string, string>;
            expect(vars).not.toHaveProperty('1BAD_KEY');
            expect(vars).not.toHaveProperty('key with spaces');
            expect(vars).not.toHaveProperty('noequalshere');
            expect(vars.PUBLIC__app__commerce__api__organizationId).toBe('f_ecom_acme_001');
        });

        it('drops keys not on the allowlist', async () => {
            writeFileSync(
                path.join(tmpRoot, '.env'),
                [
                    `INTERNAL_SECRET=should-not-leak`,
                    `MY_RANDOM_VAR=nope`,
                    // valid required keys mixed in
                    `PUBLIC__app__commerce__api__organizationId=f_ecom_acme_001`,
                    `PUBLIC__app__commerce__api__shortCode=zzrf_001`,
                    `PUBLIC__app__commerce__api__clientId=00000000-0000-0000-0000-000000000000`,
                    `PUBLIC__app__defaultSiteId=RefArch`,
                ].join('\n')
            );

            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            const vars = workerConfig.vars as Record<string, string>;
            expect(vars).not.toHaveProperty('INTERNAL_SECRET');
            expect(vars).not.toHaveProperty('MY_RANDOM_VAR');
        });

        it('lets process.env values override .env file values', async () => {
            writeFileSync(
                path.join(tmpRoot, '.env'),
                [
                    `PUBLIC__app__commerce__api__organizationId=f_ecom_fromfile_001`,
                    `PUBLIC__app__commerce__api__shortCode=zzrf_file`,
                    `PUBLIC__app__commerce__api__clientId=00000000-0000-0000-0000-000000000000`,
                    `PUBLIC__app__defaultSiteId=RefArch`,
                    `SCAPI_PROXY_HOST=https://fromfile.example.test`,
                ].join('\n')
            );
            // process.env wins.
            process.env.SCAPI_PROXY_HOST = 'https://fromproc.example.test';

            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            const vars = workerConfig.vars as Record<string, string>;
            expect(vars.SCAPI_PROXY_HOST).toBe('https://fromproc.example.test');
        });

        it('returns empty when .env file does not exist', async () => {
            // No .env written; required vars from process.env only.
            setRequiredEnv();
            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            expect(workerConfig.name).toBe('sfnext-acme-001');
        });
    });

    describe('realmSlug derivation via worker name', () => {
        const cases: ReadonlyArray<{ orgId: string; expected: string }> = [
            { orgId: 'f_ecom_acme_001', expected: 'sfnext-acme-001' },
            { orgId: 'zzrf_001', expected: 'sfnext-zzrf-001' },
            { orgId: 'ACME.SomeSite', expected: 'sfnext-acme-somesite' },
            // Every char gets normalized to "-" then collapsed, then stripped — falls back to default slug.
            { orgId: '!!!', expected: 'sfnext-storefront' },
        ];

        for (const { orgId, expected } of cases) {
            it(`derives ${expected} from ${orgId}`, async () => {
                setRequiredEnv();
                process.env.PUBLIC__app__commerce__api__organizationId = orgId;
                const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
                expect(workerConfig.name).toBe(expected);
            });
        }
    });

    describe('SFNEXT_CLOUDFLARE_DUMP_CONFIG', () => {
        it('writes the resolved Cloudflare runtime config to stderr when truthy', async () => {
            setRequiredEnv();
            process.env.SFNEXT_CLOUDFLARE_DUMP_CONFIG = '1';

            const writes: string[] = [];
            const spy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array): boolean => {
                writes.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf-8'));
                return true;
            }) as typeof process.stderr.write);

            try {
                await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            } finally {
                spy.mockRestore();
            }

            const all = writes.join('');
            expect(all).toContain('[sfnext-cloudflare] resolved Cloudflare runtime config (mode=dev):');
            expect(all).toContain('"name": "sfnext-acme-001"');
        });

        it.each(['0', 'false', 'no', 'off', ''])('treats %j as falsy and skips the dump', async (value) => {
            setRequiredEnv();
            process.env.SFNEXT_CLOUDFLARE_DUMP_CONFIG = value;

            const spy = vi
                .spyOn(process.stderr, 'write')
                .mockImplementation((() => true) as typeof process.stderr.write);

            try {
                await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
                expect(spy).not.toHaveBeenCalled();
            } finally {
                spy.mockRestore();
            }
        });

        it.each(['true', '1', 'yes'])('treats %j as truthy and dumps', async (value) => {
            setRequiredEnv();
            process.env.SFNEXT_CLOUDFLARE_DUMP_CONFIG = value;

            const writes: string[] = [];
            const spy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array): boolean => {
                writes.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf-8'));
                return true;
            }) as typeof process.stderr.write);

            try {
                await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            } finally {
                spy.mockRestore();
            }
            expect(writes.join('')).toContain('[sfnext-cloudflare] resolved Cloudflare runtime config');
        });
    });

    describe('resolveDefaultWorkerEntry (indirect)', () => {
        it('returns a non-empty absolute string for `main`', async () => {
            setRequiredEnv();
            const { workerConfig } = await loadWorkerConfig({ cwd: tmpRoot, mode: 'dev' });
            const main = workerConfig.main;
            expect(typeof main).toBe('string');
            expect((main as string).length).toBeGreaterThan(0);
            // It should resolve to a default-entry path inside the SDK.
            expect(main as string).toMatch(/default-entry\.(?:[jt]s)$/);
        });
    });
});
