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

import Status from './status';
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
    const cmd = new Status([], {} as never);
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
    const logToStderrSpy = vi.spyOn(cmd, 'logToStderr').mockImplementation(() => undefined as never);
    const errorSpy = vi.spyOn(cmd, 'error').mockImplementation(((msg: string) => {
        throw new Error(`SENTINEL_ERROR:${typeof msg === 'string' ? msg : (msg as Error).message}`);
    }) as never);
    const exitSpy = vi.spyOn(cmd, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`SENTINEL_EXIT:${code ?? 0}`);
    }) as never);
    return { cmd, logSpy, logToStderrSpy, errorSpy, exitSpy };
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

/** Stub `b2c edge version --json` and `b2c edge status ... --json`, keyed off argv. */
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

describe('Cloudflare status command', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        stubB2c({
            run: {
                json: {
                    ok: true,
                    orgId: 'f_ecom_acme_001',
                    snapshot: {
                        environment: 'prod',
                        enabled: true,
                        opsBuildCommit: 'abc1234',
                        scapi: { health: 'healthy', detail: 'ok' },
                    },
                },
            },
        });
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('happy path JSON mode re-emits the plugin JSON verbatim', async () => {
        const { cmd, logSpy } = buildCmd({ json: true, plain: false });
        await cmd.run();
        const parsed = JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string);
        expect(parsed).toEqual({
            ok: true,
            orgId: 'f_ecom_acme_001',
            snapshot: {
                environment: 'prod',
                enabled: true,
                opsBuildCommit: 'abc1234',
                scapi: { health: 'healthy', detail: 'ok' },
            },
        });
    });

    it('plain — full snapshot with realm info, active release, and recent versions', async () => {
        stubB2c({
            run: {
                json: {
                    ok: true,
                    orgId: 'f_ecom_acme_001',
                    snapshot: {
                        environment: 'prod',
                        enabled: true,
                        opsBuildCommit: 'abc1234',
                        scapi: { health: 'healthy', detail: 'all good' },
                        orgId: 'f_ecom_acme_001',
                        sites: ['RefArch', 'RefArchGlobal'],
                        defaultSiteId: 'RefArch',
                        shortCode: 'zzrf_001',
                        scapiBaseUrl: 'https://zzrf_001.api.example.com',
                        slasClientId: 'abc-123',
                        activeVersion: 'v42',
                        recentVersions: [
                            { versionId: 'v42', uploadedAt: 1730000000000 },
                            { versionId: 'v41', uploadedAt: 1729900000000 },
                        ],
                        lastPushedAt: 1730000000000,
                        stagedVersions: 1,
                    },
                },
            },
        });
        const { cmd, logSpy } = buildCmd({});
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).toContain('Environment:  prod');
        expect(out).toContain('Enabled:      yes');
        expect(out).toContain('Platform:     abc1234');
        expect(out).toContain('SCAPI:        [ok] healthy (all good)');
        expect(out).toContain('Org ID:      f_ecom_acme_001');
        expect(out).toContain('Sites:       RefArch, RefArchGlobal');
        expect(out).toContain('Default:     RefArch');
        expect(out).toContain('SCAPI:       https://zzrf_001.api.example.com');
        expect(out).toContain('Short code:  zzrf_001');
        expect(out).toContain('SLAS client: abc-123');
        expect(out).toContain('Active Release:  v42');
        expect(out).toContain('Last push:   ');
        expect(out).toContain('Staged:      1 version not yet activated');
        expect(out).toContain('Recent Versions:');
        expect(out).toContain('v42 *');
        expect(out).toContain('v41');
    });

    it('plain — proxied realm with no short code omits the Short code line entirely', async () => {
        stubB2c({
            run: {
                json: {
                    ok: true,
                    orgId: 'f_ecom_acme_001',
                    snapshot: {
                        environment: 'prod',
                        orgId: 'f_ecom_acme_001',
                        scapiBaseUrl: 'https://scapi.example.com',
                    },
                },
            },
        });
        const { cmd, logSpy } = buildCmd({});
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).toContain('SCAPI:       https://scapi.example.com');
        expect(out).not.toContain('Short code:');
    });

    it('plain — degraded SCAPI and kill-switched', async () => {
        stubB2c({
            run: {
                json: {
                    ok: true,
                    orgId: 'f_ecom_acme_001',
                    snapshot: {
                        enabled: false,
                        scapi: { health: 'degraded', detail: 'slow upstream' },
                        stagedVersions: 2,
                        activeVersion: null,
                    },
                },
            },
        });
        const { cmd, logSpy } = buildCmd({});
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).toContain('Enabled:      no (kill-switch active)');
        expect(out).toContain('SCAPI:        [degraded] degraded (slow upstream)');
        expect(out).toContain('Active Release:  (none — no version activated for this realm)');
        expect(out).toContain('Staged:      2 versions not yet activated');
    });

    it('plain — unknown SCAPI health marker', async () => {
        stubB2c({
            run: {
                json: {
                    ok: true,
                    orgId: 'f_ecom_acme_001',
                    snapshot: { scapi: { health: 'unknown', detail: 'no probes yet' } },
                },
            },
        });
        const { cmd, logSpy } = buildCmd({});
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).toContain('SCAPI:        [unknown] unknown (no probes yet)');
    });

    it('plain — minimal snapshot does not crash', async () => {
        stubB2c({ run: { json: { ok: true, orgId: 'f_ecom_acme_001', snapshot: {} } } });
        const { cmd, logSpy } = buildCmd({});
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).toContain('Cloudflare Runtime Status');
        expect(out).toContain('Environment:  unknown');
    });

    it('provisioning gaps surface only via warnings[], relayed to stderr', async () => {
        stubB2c({
            run: {
                json: {
                    ok: true,
                    orgId: 'f_ecom_acme_001',
                    snapshot: { environment: 'prod' },
                    warnings: [
                        {
                            code: 'not-provisioned',
                            hint: 'Provision the SLAS client credentials for acme_001',
                        },
                    ],
                },
            },
        });
        const { cmd, logToStderrSpy, logSpy } = buildCmd({});
        await cmd.run();
        const stderrOut = logToStderrSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(stderrOut).toContain('Warning: not-provisioned');
        expect(stderrOut).toContain('Provision the SLAS client credentials for acme_001');
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).not.toContain('not-provisioned');
    });

    it('forwards --org-id on argv', async () => {
        const { cmd } = buildCmd({});
        await cmd.run();
        const runCall = vi.mocked(spawnSync).mock.calls.find((c) => (c[1] as string[])[1] === 'status');
        expect(runCall?.[1]).toEqual(['edge', 'status', '--org-id', 'acme_001', '--json']);
    });

    it('keeps ADMIN_URL / ADMIN_SECRET off argv — forwarded only via the child env', async () => {
        const { cmd } = buildCmd({});
        await cmd.run();
        const runCall = vi.mocked(spawnSync).mock.calls.find((c) => (c[1] as string[])[1] === 'status');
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

    it('exit-code passthrough: auth failure (3) in human mode', async () => {
        stubB2c({ run: { status: 3, json: { ok: false, error: 'forbidden', code: 3 } } });
        const { cmd, errorSpy } = buildCmd({});
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:forbidden/);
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
        stubB2c({ run: { status: 5, json: { ok: false, error: 'socket hangup', code: 5 } } });
        const { cmd, logSpy } = buildCmd({ json: true, plain: false });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_EXIT:5/);
        const parsed = JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string);
        expect(parsed.code).toBe(5);
    });
});
