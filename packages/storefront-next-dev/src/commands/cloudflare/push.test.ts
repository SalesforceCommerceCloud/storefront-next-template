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
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('node:child_process', async () => {
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    return { ...actual, spawnSync: vi.fn() };
});

vi.mock('node:fs', async () => {
    const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
    return { ...actual, existsSync: vi.fn(() => true) };
});

// `_shared/build-descriptor` resolves the runtime version from real on-disk
// `node_modules` — mocked here so this file's fixtures (`/tmp/proj`, which
// doesn't exist) don't need a real installed runtime package.
// `_shared/build-descriptor.test.ts` covers the real resolution/build/write logic.
vi.mock('./_shared/build-descriptor', async () => {
    const actual = await vi.importActual<typeof import('./_shared/build-descriptor')>('./_shared/build-descriptor');
    return { ...actual, buildDescriptor: vi.fn(), writeBuildDescriptor: vi.fn() };
});

import Push from './push';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { buildDescriptor, writeBuildDescriptor } from './_shared/build-descriptor';

interface ParsedFlags {
    'project-directory'?: string;
    url?: string;
    'admin-secret'?: string;
    'org-id'?: string;
    activate?: boolean;
    tag?: string;
    'uploaded-by'?: string;
    'skip-build'?: boolean;
    json?: boolean;
    plain?: boolean;
    quiet?: boolean;
}

function buildCmd(flags: ParsedFlags = {}) {
    const cmd = new Push([], {} as never);
    vi.spyOn(cmd as never as { parse: () => unknown }, 'parse').mockResolvedValue({
        flags: {
            'project-directory': '/tmp/proj',
            url: 'https://runtime.example.test',
            'admin-secret': 'topsecret',
            'org-id': 'acme_001',
            activate: false,
            'skip-build': true, // default-on for tests so we don't shell out to a real build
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
    const warnSpy = vi.spyOn(cmd, 'warn').mockImplementation(((msg: string) => msg) as never);
    const errorSpy = vi.spyOn(cmd, 'error').mockImplementation(((msg: string) => {
        throw new Error(`SENTINEL_ERROR:${typeof msg === 'string' ? msg : (msg as Error).message}`);
    }) as never);
    vi.spyOn(cmd, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`SENTINEL_EXIT:${code ?? 0}`);
    }) as never);
    return { cmd, logSpy, logToStderrSpy, warnSpy, errorSpy };
}

/** A `spawnSync` return value shaped like Node's real result. */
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

/**
 * Wire up `spawnSync` so `b2c edge version --json` (the version gate) and
 * `b2c edge push ... --json` (the real invocation) each return a chosen
 * result, keyed off argv rather than call order.
 */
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
        // Any other b2c edge subcommand (push, the one under test here).
        const run = opts.run ?? { status: 0, json: { ok: true } };
        return spawnResult({ status: run.status ?? 0, stdout: run.raw ?? JSON.stringify(run.json ?? {}) });
    });
}

const baseUploadResponse = {
    ok: true,
    orgId: 'f_ecom_acme_001',
    versionId: 'v100',
    assetsCount: 5,
    active: false,
    tag: 'abc1234',
    uploadedBy: 'unknown',
};

const fakeDescriptor = {
    schemaVersion: '1',
    framework: {
        frameworkId: 'storefront-next',
        runtimePackage: '@salesforce/storefront-next-runtime',
        runtimeVersion: '9.9.9',
    },
};

describe('Cloudflare push command', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(existsSync).mockReturnValue(true);
        vi.mocked(buildDescriptor).mockReturnValue(fakeDescriptor);
        stubB2c({ run: { json: baseUploadResponse } });
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('happy path JSON mode re-emits the plugin JSON verbatim', async () => {
        const { cmd, logSpy } = buildCmd({ json: true, plain: false });
        await cmd.run();
        const parsed = JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string);
        expect(parsed).toEqual(baseUploadResponse);
    });

    it('happy path plain renders summary and an activate hint when staged', async () => {
        const { cmd, logSpy } = buildCmd({});
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).toContain('Pushed v100 to f_ecom_acme_001 (staged)');
        expect(out).toContain('Assets:       5');
        expect(out).toContain('Tag:          abc1234');
        expect(out).toContain('Uploaded by:  unknown');
        expect(out).toContain('cloudflare activate v100 --org-id f_ecom_acme_001');
    });

    it('happy path plain omits the activate hint once the push already activated it', async () => {
        stubB2c({ run: { json: { ...baseUploadResponse, active: true } } });
        const { cmd, logSpy } = buildCmd({ activate: true });
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).toContain('Pushed v100 to f_ecom_acme_001 (active)');
        expect(out).not.toContain('Activate it with');
    });

    it('echoes --url in the activate hint only when --url was given literally on argv', async () => {
        const cmd = new Push(['--url', 'https://runtime.example.test'], {} as never);
        vi.spyOn(cmd as never as { parse: () => unknown }, 'parse').mockResolvedValue({
            flags: {
                'project-directory': '/tmp/proj',
                url: 'https://runtime.example.test',
                'admin-secret': 'topsecret',
                'org-id': 'acme_001',
                activate: false,
                'skip-build': true,
                json: false,
                plain: true,
                quiet: false,
            },
            args: {},
            argv: ['--url', 'https://runtime.example.test'],
            raw: [],
            metadata: {},
        });
        const logSpy = vi.spyOn(cmd, 'log').mockImplementation(() => undefined as never);
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).toContain('--url https://runtime.example.test');
    });

    it('quiet mode suppresses informational output but keeps the result', async () => {
        const { cmd, logSpy } = buildCmd({ quiet: true });
        await cmd.run();
        const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(out).not.toContain('Uploading to');
        expect(out).toContain('Pushed v100');
    });

    it('maps flags onto the b2c argv: --from <buildDir> plus org-id/activate/tag/uploaded-by', async () => {
        const { cmd } = buildCmd({ activate: true, tag: 'v1.2.3', 'uploaded-by': 'ci' });
        await cmd.run();
        const runCall = vi.mocked(spawnSync).mock.calls.find((c) => (c[1] as string[])[1] === 'push');
        const argv = runCall?.[1] as string[];
        expect(argv).toEqual([
            'edge',
            'push',
            '--from',
            resolve('/tmp/proj/build'),
            '--org-id',
            'acme_001',
            '--activate',
            '--tag',
            'v1.2.3',
            '--uploaded-by',
            'ci',
            '--json',
        ]);
    });

    it('keeps ADMIN_URL / ADMIN_SECRET off argv — forwarded only via the child env', async () => {
        const { cmd } = buildCmd({});
        await cmd.run();
        const runCall = vi.mocked(spawnSync).mock.calls.find((c) => (c[1] as string[])[1] === 'push');
        const argv = runCall?.[1] as string[];
        const options = runCall?.[2] as { env?: NodeJS.ProcessEnv };
        expect(argv.join(' ')).not.toContain('topsecret');
        expect(argv.join(' ')).not.toContain('https://runtime.example.test');
        expect(options?.env?.ADMIN_SECRET).toBe('topsecret');
        expect(options?.env?.ADMIN_URL).toBe('https://runtime.example.test');
    });

    it('warnings[] are relayed to stderr in human mode and do not block the result', async () => {
        stubB2c({
            run: {
                json: {
                    ...baseUploadResponse,
                    warnings: [{ code: 'stale-config', hint: 'Re-run the push to confirm.' }],
                },
            },
        });
        const { cmd, logToStderrSpy } = buildCmd({});
        await cmd.run();
        const stderrOut = logToStderrSpy.mock.calls.map((c) => c[0]).join('\n');
        expect(stderrOut).toContain('Warning: stale-config');
        expect(stderrOut).toContain('Re-run the push to confirm.');
    });

    it('version gate: b2c not on PATH → white-labeled error, no mention of internal names', async () => {
        stubB2c({ version: 'enoent' });
        const { cmd, errorSpy } = buildCmd({});
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:The b2c CLI was not found on your PATH/);
        const message = errorSpy.mock.calls[0][0] as string;
        expect(message).not.toMatch(/odyssey|edge-runtime|workspace/i);
    });

    it('version gate: contract version too old → json envelope exits with EXIT_FAILURE (1)', async () => {
        stubB2c({ version: { contractVersion: 0 } });
        const { cmd, logSpy } = buildCmd({ json: true, plain: false });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_EXIT:1/);
        const parsed = JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string);
        expect(parsed).toMatchObject({ ok: false, code: 1 });
        expect(parsed.error).toMatch(/out of date/);
    });

    it('mirrors a non-zero exit code from the plugin verbatim (JSON mode)', async () => {
        stubB2c({ run: { status: 3, json: { ok: false, error: 'bad admin secret', code: 3 } } });
        const { cmd, logSpy } = buildCmd({ json: true, plain: false });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_EXIT:3/);
        const parsed = JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string);
        expect(parsed).toEqual({ ok: false, error: 'bad admin secret', code: 3 });
    });

    it('renders detail.mayHaveLanded prominently in human mode and mirrors the exit code', async () => {
        stubB2c({
            run: {
                status: 5,
                json: {
                    ok: false,
                    error: 'upload timed out',
                    code: 5,
                    detail: { mayHaveLanded: true, check: 'sfnext cloudflare versions --org-id acme_001' },
                },
            },
        });
        const { cmd, errorSpy } = buildCmd({});
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:upload timed out/);
        const [message, opts] = errorSpy.mock.calls[0] as [string, { exit?: number }];
        expect(message).toContain('do not retry');
        expect(message).toContain('sfnext cloudflare versions --org-id acme_001');
        expect(opts.exit).toBe(5);
    });

    // ── Build path coverage (no --skip-build) ─────────────────────────────

    it('without --skip-build runs react-router build with RUNTIME_TARGET=cloudflare', async () => {
        const { cmd } = buildCmd({ 'skip-build': false });
        await cmd.run();
        expect(spawnSync).toHaveBeenCalledWith(
            'react-router',
            ['build'],
            expect.objectContaining({ env: expect.objectContaining({ RUNTIME_TARGET: 'cloudflare' }) })
        );
    });

    it('without --skip-build, react-router missing → falls back to pnpm exec (success)', async () => {
        vi.mocked(spawnSync).mockImplementation((bin, args) => {
            const argv = (args ?? []) as string[];
            if (bin === 'react-router') {
                return spawnResult({ status: null, error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) });
            }
            if (bin === 'pnpm') {
                return spawnResult({ status: 0 });
            }
            if (argv[1] === 'version')
                return spawnResult({
                    status: 0,
                    stdout: JSON.stringify({ pluginVersion: '1.0.0', contractVersion: 1 }),
                });
            return spawnResult({ status: 0, stdout: JSON.stringify(baseUploadResponse) });
        });
        const { cmd } = buildCmd({ 'skip-build': false });
        await cmd.run();
        expect(spawnSync).toHaveBeenCalledWith('pnpm', ['exec', 'react-router', 'build'], expect.anything());
    });

    it('without --skip-build, both spawns fail → usage error (exit 2)', async () => {
        vi.mocked(spawnSync).mockImplementation((bin) => {
            if (bin === 'react-router') {
                return spawnResult({ status: null, error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) });
            }
            return spawnResult({ status: 1 });
        });
        const { cmd } = buildCmd({ 'skip-build': false });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:Cloudflare build failed/);
    });

    it('without --skip-build, primary build returns nonzero → usage error (exit 2)', async () => {
        vi.mocked(spawnSync).mockImplementation((bin) => {
            if (bin === 'react-router') return spawnResult({ status: 7 });
            return spawnResult({ status: 0 });
        });
        const { cmd } = buildCmd({ 'skip-build': false });
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:Cloudflare build failed with exit code 7/);
    });

    it('missing build/server/index.js → usage error', async () => {
        vi.mocked(existsSync).mockImplementation((p) => {
            const path = String(p);
            return !path.endsWith('index.js') && !path.endsWith('server');
        });
        const { cmd } = buildCmd({});
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:No build\/server\/index.js found/);
    });

    it('missing build/client → usage error', async () => {
        vi.mocked(existsSync).mockImplementation((p) => {
            const path = String(p);
            if (path.endsWith('client')) return false;
            return true;
        });
        const { cmd } = buildCmd({});
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:No build\/client\/ directory found/);
    });

    // ── edge-build.json ────────────────────────────────────────────────────

    it('writes edge-build.json after a successful build', async () => {
        const { cmd } = buildCmd({ 'skip-build': false });
        await cmd.run();
        expect(buildDescriptor).toHaveBeenCalledWith(resolve('/tmp/proj'));
        expect(writeBuildDescriptor).toHaveBeenCalledWith(resolve('/tmp/proj/build'), fakeDescriptor);
    });

    it('writes edge-build.json when --skip-build runs against an existing build', async () => {
        const { cmd } = buildCmd({ 'skip-build': true });
        await cmd.run();
        expect(buildDescriptor).toHaveBeenCalledWith(resolve('/tmp/proj'));
        expect(writeBuildDescriptor).toHaveBeenCalledWith(resolve('/tmp/proj/build'), fakeDescriptor);
    });

    it('fails with a usage error when the runtime version cannot be resolved, without ever running the real push', async () => {
        vi.mocked(buildDescriptor).mockImplementation(() => {
            throw new Error('Could not resolve "@salesforce/storefront-next-runtime" from /tmp/proj.');
        });
        const { cmd, errorSpy } = buildCmd({});
        await expect(cmd.run()).rejects.toThrow(/SENTINEL_ERROR:Could not resolve/);
        const [message, opts] = errorSpy.mock.calls[0] as [string, { exit?: number }];
        expect(message).toMatch(/Could not resolve "@salesforce\/storefront-next-runtime"/);
        expect(opts.exit).toBe(2);
        expect(writeBuildDescriptor).not.toHaveBeenCalled();
        const pushCalls = vi.mocked(spawnSync).mock.calls.filter((c) => (c[1] as string[])[1] === 'push');
        expect(pushCalls).toHaveLength(0);
    });
});
