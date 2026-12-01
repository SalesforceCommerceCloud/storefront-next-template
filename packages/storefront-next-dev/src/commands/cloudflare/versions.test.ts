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
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('node:child_process', async () => {
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    return { ...actual, spawnSync: vi.fn() };
});

import Versions from './versions';
import { spawnSync } from 'node:child_process';

interface ParsedFlags {
    url?: string;
    'admin-secret'?: string;
    'org-id'?: string;
    json?: boolean;
    plain?: boolean;
    quiet?: boolean;
}

function buildCmd(flags: ParsedFlags = {}) {
    const cmd = new Versions([], {} as never);
    vi.spyOn(cmd as never as { parse: () => unknown }, 'parse').mockResolvedValue({
        flags: {
            url: 'https://runtime.example.test',
            'admin-secret': 'topsecret',
            'org-id': 'acme_001',
            json: false,
            plain: true,
            quiet: false,
            ...flags,
        },
        args: {},
        argv: [],
        raw: [],
        metadata: {},
    });
    const logSpy = vi.spyOn(cmd, 'log').mockImplementation(() => undefined as never);
    const errorSpy = vi.spyOn(cmd, 'error').mockImplementation(((msg: string) => {
        throw new Error(`SENTINEL_ERROR:${typeof msg === 'string' ? msg : (msg as Error).message}`);
    }) as never);
    const exitSpy = vi.spyOn(cmd, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`SENTINEL_EXIT:${code ?? 0}`);
    }) as never);
    return { cmd, logSpy, errorSpy, exitSpy };
}

function spawnResult(opts: { status?: number | null; stdout?: string; error?: Error }) {
    return {
        pid: 1,
        stdout: opts.stdout ?? '',
        stderr: '',
        output: [],
        signal: null,
        status: opts.status ?? 0,
        ...(opts.error ? { error: opts.error } : {}),
    } as never;
}

/** Stub `b2c edge version --json` and `b2c edge versions ... --json`, keyed off argv. */
function stubB2c(opts: {
    version?: { contractVersion: number } | 'enoent';
    run?: { status?: number; json?: Record<string, unknown>; raw?: string };
}) {
    vi.mocked(spawnSync).mockImplementation((_bin, args) => {
        const argv = (args ?? []) as string[];
        if (argv[1] === 'version') {
            if (opts.version === 'enoent') {
                return spawnResult({ status: null, error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) });
            }
            const version = opts.version ?? { contractVersion: 1 };
            return spawnResult({ status: 0, stdout: JSON.stringify({ pluginVersion: '1.0.0', ...version }) });
        }
        const run = opts.run ?? { status: 0, json: { ok: true } };
        return spawnResult({ status: run.status ?? 0, stdout: run.raw ?? JSON.stringify(run.json ?? {}) });
    });
}

const baseSnapshot = {
    realmId: 'acme_001',
    activeVersion: 'v2',
    latestVersion: 'v3',
    versions: [
        {
            versionId: 'v3',
            uploadedAt: 1730000000000,
            uploadedBy: 'alice',
            tag: 'release',
            assetsCount: 12,
            bundleBytes: 2048,
        },
    ],
};

describe('Cloudflare versions command', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        stubB2c({ run: { json: { ok: true, orgId: 'f_ecom_acme_001', snapshot: baseSnapshot } } });
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('happy path JSON mode re-emits the plugin JSON verbatim', async () => {
        const { cmd, logSpy } = buildCmd({ json: true, plain: false });
        await cmd.run();
        const parsed = JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string);
        expect(parsed).toEqual({ ok: true, orgId: 'f_ecom_acme_001', snapshot: baseSnapshot });
    });

    it('plain mode renders table with multiple versions and active marker', async () => {
        stubB2c({
            run: {
                json: {
                    ok: true,
                    orgId: 'f_ecom_acme_001',
                    snapshot: {
                        realmId: 'acme_001',
                        activeVersion: 'v2',
                        latestVersion: 'v3',
                        versions: [
                            {
                                versionId: 'v3',
                                uploadedAt: 1730000000000,
                                uploadedBy: 'alice',
                                tag: 'rel',
                                assetsCount: 10,
                                bundleBytes: 1024,
                            },
                            { versionId: 'v2', uploadedAt: '2025-04-01T00:00:00Z', assetsCount: 8, bundleBytes: 2048 },
                            { versionId: 'v1', uploadedAt: 1729900000000, assetsCount: 5 },
                        ],
                    },
                },
            },
        });
        const { cmd, logSpy } = buildCmd({});
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).toContain('Realm:          acme_001');
        expect(out).toContain('Active version: v2');
        expect(out).toContain('Latest version: v3');
        expect(out).toContain('Version');
        expect(out).toContain('v3');
        expect(out).toContain('v2');
        expect(out).toContain('1.0 KB');
        expect(out).toContain('2.0 KB');
        expect(out).toContain(' - '); // dash for missing bundleBytes
    });

    it('plain mode handles an empty version list', async () => {
        stubB2c({
            run: {
                json: {
                    ok: true,
                    orgId: 'f_ecom_acme_001',
                    snapshot: { realmId: 'acme_001', activeVersion: null, latestVersion: null, versions: [] },
                },
            },
        });
        const { cmd, logSpy } = buildCmd({});
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).toContain('No versions uploaded yet.');
        expect(out).toContain('Active version: (none)');
        expect(out).toContain('Latest version: (none)');
    });

    it('forwards --org-id on argv', async () => {
        const { cmd } = buildCmd({});
        await cmd.run();
        const runCall = vi.mocked(spawnSync).mock.calls.find((c) => (c[1] as string[])[1] === 'versions');
        expect(runCall?.[1]).toEqual(['edge', 'versions', '--org-id', 'acme_001', '--json']);
    });

    it('keeps ADMIN_URL / ADMIN_SECRET off argv — forwarded only via the child env', async () => {
        const { cmd } = buildCmd({});
        await cmd.run();
        const runCall = vi.mocked(spawnSync).mock.calls.find((c) => (c[1] as string[])[1] === 'versions');
        const argv = runCall?.[1] as string[];
        const options = runCall?.[2] as { env?: NodeJS.ProcessEnv };
        expect(argv.join(' ')).not.toContain('topsecret');
        expect(options?.env?.ADMIN_SECRET).toBe('topsecret');
        expect(options?.env?.ADMIN_URL).toBe('https://runtime.example.test');
    });

    it('version gate: b2c not on PATH → white-labeled error', async () => {
        stubB2c({ version: 'enoent' });
        const { cmd, errorSpy } = buildCmd({});
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:The b2c CLI was not found on your PATH/);
        expect(errorSpy.mock.calls[0][0] as string).not.toMatch(/odyssey|edge-runtime|workspace/i);
    });

    it('version gate failure in JSON mode emits a JSON error envelope and exits with EXIT_FAILURE (1)', async () => {
        stubB2c({ version: 'enoent' });
        const { cmd, logSpy } = buildCmd({ json: true, plain: false });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_EXIT:1/);
        const parsed = JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string);
        expect(parsed).toMatchObject({ ok: false, code: 1 });
    });

    it('exit-code passthrough: auth failure (3) in human mode', async () => {
        stubB2c({ run: { status: 3, json: { ok: false, error: 'bad admin secret', code: 3 } } });
        const { cmd, errorSpy } = buildCmd({});
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:bad admin secret/);
        expect((errorSpy.mock.calls[0][1] as { exit?: number }).exit).toBe(3);
    });

    it('exit-code passthrough: not-found (4) mirrored verbatim in JSON mode', async () => {
        stubB2c({ run: { status: 4, json: { ok: false, error: 'realm not found', code: 4 } } });
        const { cmd, logSpy } = buildCmd({ json: true, plain: false });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_EXIT:4/);
        const parsed = JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string);
        expect(parsed).toEqual({ ok: false, error: 'realm not found', code: 4 });
    });

    it('exit-code passthrough: transport failure (5) in JSON mode', async () => {
        stubB2c({ run: { status: 5, json: { ok: false, error: 'network error', code: 5 } } });
        const { cmd, logSpy } = buildCmd({ json: true, plain: false });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_EXIT:5/);
        const parsed = JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string);
        expect(parsed.code).toBe(5);
    });
});
