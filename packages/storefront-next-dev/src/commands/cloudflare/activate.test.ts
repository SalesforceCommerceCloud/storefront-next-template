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

import Activate from './activate';
import { spawnSync } from 'node:child_process';

interface ParsedFlags {
    url?: string;
    'admin-secret'?: string;
    'org-id'?: string;
    version?: string;
    json?: boolean;
    plain?: boolean;
    quiet?: boolean;
}

function buildCmd(flags: ParsedFlags = {}, args: { version?: string } = {}, argv: string[] = []) {
    const cmd = new Activate(argv, {} as never);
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
        args,
        argv,
        raw: [],
        metadata: {},
    });
    const logSpy = vi.spyOn(cmd, 'log').mockImplementation(() => undefined as never);
    const warnSpy = vi.spyOn(cmd, 'warn').mockImplementation(((msg: string) => msg) as never);
    const logToStderrSpy = vi.spyOn(cmd, 'logToStderr').mockImplementation(() => undefined as never);
    const errorSpy = vi.spyOn(cmd, 'error').mockImplementation(((msg: string) => {
        throw new Error(`SENTINEL_ERROR:${typeof msg === 'string' ? msg : (msg as Error).message}`);
    }) as never);
    const exitSpy = vi.spyOn(cmd, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`SENTINEL_EXIT:${code ?? 0}`);
    }) as never);
    return { cmd, logSpy, warnSpy, logToStderrSpy, errorSpy, exitSpy };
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

/** Stub `b2c edge version --json` and `b2c edge activate ... --json`, keyed off argv. */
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

const baseActivateResponse = {
    ok: true,
    orgId: 'f_ecom_acme_001',
    activeVersion: 'v042',
    previousVersion: 'v041',
    sync: { synced: true },
};

describe('Cloudflare activate command', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        stubB2c({ run: { json: baseActivateResponse } });
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('happy path JSON mode re-emits the plugin JSON verbatim', async () => {
        const { cmd, logSpy } = buildCmd({ json: true, plain: false }, { version: 'v042' });
        await cmd.run();
        const parsed = JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string);
        expect(parsed).toEqual(baseActivateResponse);
    });

    it('happy path plain mode renders active/previous/sync lines', async () => {
        const { cmd, logSpy } = buildCmd({}, { version: 'v042' });
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).toContain('Activating v042...');
        expect(out).toContain('Active now:      v042');
        expect(out).toContain('Previous active: v041');
        expect(out).toContain('Config vars:     Re-applied');
        expect(out).toContain('Activate complete.');
    });

    it('warns when the config-var sync did not land, naming the active version', async () => {
        stubB2c({
            run: {
                json: { ...baseActivateResponse, sync: { synced: false, reason: 'timeout' } },
            },
        });
        const { cmd, warnSpy } = buildCmd({}, { version: 'v042' });
        await cmd.run();
        const warned = warnSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(warned).toContain('config vars were not re-applied to v042: timeout');
        expect(warned).toContain('activate v042 again to retry');
    });

    it('forwards the positional version and --org-id on argv, with no --version flag', async () => {
        const { cmd } = buildCmd({}, { version: 'v042' });
        await cmd.run();
        const runCall = vi.mocked(spawnSync).mock.calls.find((c) => (c[1] as string[])[1] === 'activate');
        expect(runCall?.[1]).toEqual(['edge', 'activate', 'v042', '--org-id', 'acme_001', '--json']);
    });

    it('forwards --version when given instead of a positional arg', async () => {
        const { cmd } = buildCmd({ version: 'vFlag' }, {});
        await cmd.run();
        const runCall = vi.mocked(spawnSync).mock.calls.find((c) => (c[1] as string[])[1] === 'activate');
        expect(runCall?.[1]).toEqual(['edge', 'activate', '--version', 'vFlag', '--org-id', 'acme_001', '--json']);
    });

    it('keeps ADMIN_URL / ADMIN_SECRET off argv — forwarded only via the child env', async () => {
        const { cmd } = buildCmd({}, { version: 'v042' });
        await cmd.run();
        const runCall = vi.mocked(spawnSync).mock.calls.find((c) => (c[1] as string[])[1] === 'activate');
        const argv = runCall?.[1] as string[];
        const options = runCall?.[2] as { env?: NodeJS.ProcessEnv };
        expect(argv.join(' ')).not.toContain('topsecret');
        expect(options?.env?.ADMIN_SECRET).toBe('topsecret');
        expect(options?.env?.ADMIN_URL).toBe('https://runtime.example.test');
    });

    it('plain mode quiet suppresses the "Activating..." progress line', async () => {
        const { cmd, logSpy } = buildCmd({ quiet: true }, { version: 'v042' });
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).not.toContain('Activating v042');
        expect(out).toContain('Active now:      v042');
    });

    it('warnings[] are relayed to stderr in human mode', async () => {
        stubB2c({
            run: { json: { ...baseActivateResponse, warnings: [{ code: 'config-drift', hint: 'review env vars' }] } },
        });
        const { cmd, logToStderrSpy } = buildCmd({}, { version: 'v042' });
        await cmd.run();
        const stderrOut = logToStderrSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(stderrOut).toContain('Warning: config-drift');
        expect(stderrOut).toContain('review env vars');
    });

    it('version gate: plugin not installed → white-labeled error', async () => {
        vi.mocked(spawnSync).mockImplementation((_bin, args) => {
            const argv = (args ?? []) as string[];
            if (argv[1] === 'version') return spawnResult({ status: 2, stdout: '' });
            return spawnResult({ status: 0, stdout: JSON.stringify(baseActivateResponse) });
        });
        const { cmd, errorSpy } = buildCmd({}, { version: 'v042' });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:The b2c CLI edge plugin isn't installed/);
        expect(errorSpy.mock.calls[0][0] as string).not.toMatch(/odyssey|edge-runtime|workspace/i);
    });

    it('exit-code passthrough: usage error (2) mirrored verbatim in JSON mode', async () => {
        stubB2c({ run: { status: 2, json: { ok: false, error: 'No org ID found', code: 2 } } });
        const { cmd, logSpy } = buildCmd({ json: true, plain: false }, { version: 'v042' });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_EXIT:2/);
        const parsed = JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string);
        expect(parsed).toEqual({ ok: false, error: 'No org ID found', code: 2 });
    });

    it('exit-code passthrough: auth failure (3) in human mode', async () => {
        stubB2c({ run: { status: 3, json: { ok: false, error: 'bad admin secret', code: 3 } } });
        const { cmd, errorSpy } = buildCmd({}, { version: 'v042' });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:bad admin secret/);
        expect((errorSpy.mock.calls[0][1] as { exit?: number }).exit).toBe(3);
    });

    it('exit-code passthrough: not-found (4) in human mode', async () => {
        stubB2c({ run: { status: 4, json: { ok: false, error: 'version not found', code: 4 } } });
        const { cmd, errorSpy } = buildCmd({}, { version: 'v999' });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:version not found/);
        expect((errorSpy.mock.calls[0][1] as { exit?: number }).exit).toBe(4);
    });

    it('exit-code passthrough: transport failure (5) in JSON mode', async () => {
        stubB2c({ run: { status: 5, json: { ok: false, error: 'network error', code: 5 } } });
        const { cmd, logSpy } = buildCmd({ json: true, plain: false }, { version: 'v042' });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_EXIT:5/);
        const parsed = JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string);
        expect(parsed.code).toBe(5);
    });
});
