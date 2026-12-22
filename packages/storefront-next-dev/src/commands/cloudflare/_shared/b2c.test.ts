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
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('node:child_process', async () => {
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    return { ...actual, spawnSync: vi.fn() };
});

import { spawnSync } from 'node:child_process';
import type { Command } from '@oclif/core';
import {
    checkB2cPlugin,
    runB2cPlugin,
    flagWasGiven,
    emitB2cWarnings,
    failFromB2cError,
    delegateToB2c,
    formatSyncSummary,
    formatSyncWarning,
    MIN_CONTRACT_VERSION,
} from './b2c';

function spawnResult(opts: { status?: number | null; stdout?: string; error?: Error }) {
    return {
        pid: 1,
        stdout: opts.stdout ?? '',
        stderr: '',
        output: [],
        signal: null,
        status: opts.status === undefined ? 0 : opts.status,
        ...(opts.error ? { error: opts.error } : {}),
    } as never;
}

/** A minimal stand-in for an oclif `Command` instance, spying on every method `_shared/b2c` calls. */
function makeFakeCli() {
    const log = vi.fn();
    const logToStderr = vi.fn();
    const error = vi.fn((msg: string, opts?: { exit?: number }) => {
        throw new Error(`SENTINEL_ERROR[${opts?.exit ?? ''}]:${msg}`);
    });
    const exit = vi.fn((code?: number) => {
        throw new Error(`SENTINEL_EXIT:${code ?? 0}`);
    });
    return { log, logToStderr, error, exit } as unknown as Command & {
        log: ReturnType<typeof vi.fn>;
        logToStderr: ReturnType<typeof vi.fn>;
        error: ReturnType<typeof vi.fn>;
        exit: ReturnType<typeof vi.fn>;
    };
}

describe('checkB2cPlugin', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns undefined when the installed plugin meets MIN_CONTRACT_VERSION', () => {
        vi.mocked(spawnSync).mockReturnValue(
            spawnResult({ stdout: JSON.stringify({ pluginVersion: '1.0.0', contractVersion: MIN_CONTRACT_VERSION }) })
        );
        expect(checkB2cPlugin()).toBeUndefined();
    });

    it('returns undefined when the installed plugin is newer than MIN_CONTRACT_VERSION', () => {
        vi.mocked(spawnSync).mockReturnValue(
            spawnResult({
                stdout: JSON.stringify({ pluginVersion: '2.0.0', contractVersion: MIN_CONTRACT_VERSION + 5 }),
            })
        );
        expect(checkB2cPlugin()).toBeUndefined();
    });

    it('mode 1: b2c not on PATH (ENOENT) → white-labeled, no internal names', () => {
        vi.mocked(spawnSync).mockReturnValue(
            spawnResult({ status: null, error: Object.assign(new Error('spawn b2c ENOENT'), { code: 'ENOENT' }) })
        );
        const failure = checkB2cPlugin();
        expect(failure).toBeDefined();
        expect(failure?.message).toMatch(/not found on your PATH/);
        expect(failure?.message).not.toMatch(/odyssey|edge-runtime|workspace/i);
        expect(failure?.code).toBe(1);
    });

    it('a non-ENOENT launch error is still reported, distinctly from ENOENT', () => {
        vi.mocked(spawnSync).mockReturnValue(
            spawnResult({ status: null, error: new Error('EACCES: permission denied') })
        );
        const failure = checkB2cPlugin();
        expect(failure?.message).toMatch(/could not be run/);
        expect(failure?.message).toContain('EACCES: permission denied');
    });

    it('mode 2: plugin not installed (unparseable / empty stdout) → white-labeled', () => {
        vi.mocked(spawnSync).mockReturnValue(spawnResult({ stdout: '' }));
        const failure = checkB2cPlugin();
        expect(failure?.message).toMatch(/edge plugin isn't installed/);
        expect(failure?.message).not.toMatch(/odyssey|edge-runtime|workspace/i);
    });

    it('mode 2: plugin not installed (oclif "command not found" style stderr text on stdout) → white-labeled', () => {
        vi.mocked(spawnSync).mockReturnValue(spawnResult({ stdout: 'command edge:version not found' }));
        const failure = checkB2cPlugin();
        expect(failure?.message).toMatch(/edge plugin isn't installed/);
    });

    it('mode 3: contract version below MIN_CONTRACT_VERSION → white-labeled, names both versions', () => {
        vi.mocked(spawnSync).mockReturnValue(
            spawnResult({
                stdout: JSON.stringify({ pluginVersion: '0.9.0', contractVersion: MIN_CONTRACT_VERSION - 1 }),
            })
        );
        const failure = checkB2cPlugin();
        expect(failure?.message).toMatch(/out of date/);
        expect(failure?.message).toContain(String(MIN_CONTRACT_VERSION - 1));
        expect(failure?.message).toContain(String(MIN_CONTRACT_VERSION));
        expect(failure?.code).toBe(1);
    });

    it('relays a legitimate JSON error payload from the plugin’s own version check', () => {
        vi.mocked(spawnSync).mockReturnValue(
            spawnResult({ stdout: JSON.stringify({ ok: false, error: 'realm locked', code: 4 }) })
        );
        const failure = checkB2cPlugin();
        expect(failure).toEqual({ message: 'realm locked', code: 4 });
    });

    it('invokes exactly `b2c edge version --json` with shell disabled', () => {
        vi.mocked(spawnSync).mockReturnValue(
            spawnResult({ stdout: JSON.stringify({ pluginVersion: '1.0.0', contractVersion: 1 }) })
        );
        checkB2cPlugin();
        expect(spawnSync).toHaveBeenCalledWith(
            'b2c',
            ['edge', 'version', '--json'],
            expect.objectContaining({ shell: false })
        );
    });
});

describe('runB2cPlugin', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('builds argv as `edge <subcommand> ...args --json`', () => {
        vi.mocked(spawnSync).mockReturnValue(spawnResult({ stdout: '{"ok":true}' }));
        runB2cPlugin('activate', ['v1', '--org-id', 'acme_001'], {});
        expect(spawnSync).toHaveBeenCalledWith(
            'b2c',
            ['edge', 'activate', 'v1', '--org-id', 'acme_001', '--json'],
            expect.objectContaining({ shell: false })
        );
    });

    it('forwards adminUrl/adminSecret through the child env, never on argv', () => {
        vi.mocked(spawnSync).mockReturnValue(spawnResult({ stdout: '{"ok":true}' }));
        runB2cPlugin('status', [], { adminUrl: 'https://runtime.example.test', adminSecret: 's3cret' });
        const call = vi.mocked(spawnSync).mock.calls.at(-1) as unknown as [
            string,
            string[],
            { env?: NodeJS.ProcessEnv },
        ];
        const argv = call[1] as string[];
        const options = call[2] as { env?: NodeJS.ProcessEnv };
        expect(argv.join(' ')).not.toContain('s3cret');
        expect(argv.join(' ')).not.toContain('https://runtime.example.test');
        expect(options?.env?.ADMIN_URL).toBe('https://runtime.example.test');
        expect(options?.env?.ADMIN_SECRET).toBe('s3cret');
    });

    it('omits ADMIN_URL/ADMIN_SECRET overrides when adminEnv leaves them undefined, inheriting process.env', () => {
        const prevUrl = process.env.ADMIN_URL;
        process.env.ADMIN_URL = 'https://inherited.example.test';
        try {
            vi.mocked(spawnSync).mockReturnValue(spawnResult({ stdout: '{"ok":true}' }));
            runB2cPlugin('status', [], {});
            const options = vi.mocked(spawnSync).mock.calls.at(-1)?.[2] as { env?: NodeJS.ProcessEnv };
            expect(options?.env?.ADMIN_URL).toBe('https://inherited.example.test');
        } finally {
            process.env.ADMIN_URL = prevUrl;
        }
    });

    it('mirrors the child exit code and parses stdout as JSON', () => {
        vi.mocked(spawnSync).mockReturnValue(spawnResult({ status: 4, stdout: '{"ok":false,"error":"nf","code":4}' }));
        const result = runB2cPlugin('activate', [], {});
        expect(result.exitCode).toBe(4);
        expect(result.json).toEqual({ ok: false, error: 'nf', code: 4 });
    });

    it('defaults exitCode to EXIT_FAILURE (1) when status is null', () => {
        vi.mocked(spawnSync).mockReturnValue(spawnResult({ status: null, stdout: '{}' }));
        const result = runB2cPlugin('activate', [], {});
        expect(result.exitCode).toBe(1);
    });

    it('returns a synthetic failure envelope when the plugin vanishes mid-run', () => {
        vi.mocked(spawnSync).mockReturnValue(spawnResult({ status: null, error: new Error('spawn b2c ENOENT') }));
        const result = runB2cPlugin('activate', [], {});
        expect(result.exitCode).toBe(1);
        expect(result.json).toMatchObject({ ok: false, code: 1 });
        expect(result.raw).toBe('');
    });

    it('json is undefined when stdout does not parse', () => {
        vi.mocked(spawnSync).mockReturnValue(spawnResult({ stdout: 'not json at all' }));
        const result = runB2cPlugin('activate', [], {});
        expect(result.json).toBeUndefined();
        expect(result.raw).toBe('not json at all');
    });
});

describe('flagWasGiven', () => {
    it('detects a literal --name on argv', () => {
        expect(flagWasGiven(['--url', 'https://x'], 'url')).toBe(true);
    });

    it('detects --name=value form', () => {
        expect(flagWasGiven(['--url=https://x'], 'url')).toBe(true);
    });

    it('returns false when the flag is absent (env-fallback case)', () => {
        expect(flagWasGiven(['--org-id', 'acme'], 'url')).toBe(false);
    });

    it('ignores anything after a bare `--` separator', () => {
        expect(flagWasGiven(['--org-id', 'acme', '--', '--url', 'https://x'], 'url')).toBe(false);
    });
});

describe('emitB2cWarnings', () => {
    it('does nothing when warnings is absent', () => {
        const cli = makeFakeCli();
        emitB2cWarnings(cli, {});
        expect(cli.logToStderr).not.toHaveBeenCalled();
    });

    it('prints one Warning heading plus hint per entry', () => {
        const cli = makeFakeCli();
        emitB2cWarnings(cli, {
            warnings: [{ code: 'stale-config', hint: 'Re-run the push.' }, { code: 'partial-propagation' }],
        });
        expect(cli.logToStderr).toHaveBeenCalledWith('Warning: stale-config');
        expect(cli.logToStderr).toHaveBeenCalledWith('Re-run the push.');
        expect(cli.logToStderr).toHaveBeenCalledWith('Warning: partial-propagation');
    });

    it('ignores non-object entries defensively', () => {
        const cli = makeFakeCli();
        emitB2cWarnings(cli, { warnings: ['oops', null, 42] });
        expect(cli.logToStderr).not.toHaveBeenCalled();
    });
});

describe('failFromB2cError', () => {
    it('surfaces mayHaveLanded first, with the check command, and exits with the given code', () => {
        const cli = makeFakeCli();
        expect(() =>
            failFromB2cError(
                cli,
                {
                    error: 'upload timed out',
                    detail: { mayHaveLanded: true, check: 'sfnext cloudflare versions --org-id acme_001' },
                },
                5
            )
        ).toThrow(/SENTINEL_ERROR\[5\]/);
        const [message, opts] = cli.error.mock.calls[0] as [string, { exit?: number }];
        expect(message).toContain('upload timed out');
        expect(message).toContain('do not retry');
        expect(message).toContain('sfnext cloudflare versions --org-id acme_001');
        expect(opts.exit).toBe(5);
    });

    it('includes hint, correlationId, and retryAfterSeconds when present', () => {
        const cli = makeFakeCli();
        expect(() =>
            failFromB2cError(
                cli,
                {
                    error: 'rate limited',
                    detail: { hint: 'slow down', correlationId: 'abc-123', retryAfterSeconds: 30 },
                },
                1
            )
        ).toThrow();
        const [message] = cli.error.mock.calls[0] as [string];
        expect(message).toContain('Hint: slow down');
        expect(message).toContain('Correlation ID: abc-123');
        expect(message).toContain('Retry after: 30s');
    });

    it('falls back to a generic message when `error` is missing', () => {
        const cli = makeFakeCli();
        expect(() => failFromB2cError(cli, {}, 1)).toThrow();
        const [message] = cli.error.mock.calls[0] as [string];
        expect(message).toBe('The edge plugin reported an error.');
    });
});

describe('delegateToB2c', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('json mode re-emits the plugin stdout verbatim on success', () => {
        vi.mocked(spawnSync).mockImplementation((_bin, args) => {
            const argv = (args ?? []) as string[];
            return argv[1] === 'version'
                ? spawnResult({ stdout: JSON.stringify({ pluginVersion: '1.0.0', contractVersion: 1 }) })
                : spawnResult({ stdout: '{"ok":true,"versionId":"v1"}' });
        });
        const cli = makeFakeCli();
        delegateToB2c(cli, true, 'activate', [], {}, () => undefined);
        expect(cli.log).toHaveBeenCalledWith('{"ok":true,"versionId":"v1"}');
        expect(cli.exit).not.toHaveBeenCalled();
    });

    it('json mode mirrors a non-zero exit code', () => {
        vi.mocked(spawnSync).mockImplementation((_bin, args) => {
            const argv = (args ?? []) as string[];
            if (argv[1] === 'version')
                return spawnResult({ stdout: JSON.stringify({ pluginVersion: '1.0.0', contractVersion: 1 }) });
            return spawnResult({ status: 3, stdout: '{"ok":false,"error":"nope","code":3}' });
        });
        const cli = makeFakeCli();
        expect(() => delegateToB2c(cli, true, 'activate', [], {}, () => undefined)).toThrow(/SENTINEL_EXIT:3/);
    });

    it('json mode synthesizes a failure envelope when the plugin produced no output', () => {
        vi.mocked(spawnSync).mockImplementation((_bin, args) => {
            const argv = (args ?? []) as string[];
            if (argv[1] === 'version')
                return spawnResult({ stdout: JSON.stringify({ pluginVersion: '1.0.0', contractVersion: 1 }) });
            return spawnResult({ status: 1, stdout: '' });
        });
        const cli = makeFakeCli();
        expect(() => delegateToB2c(cli, true, 'activate', [], {}, () => undefined)).toThrow(/SENTINEL_EXIT:1/);
        const logged = cli.log.mock.calls[0][0] as string;
        expect(JSON.parse(logged)).toMatchObject({ ok: false, code: 1 });
    });

    it('human mode calls renderSuccess with the parsed body and relays warnings first', () => {
        vi.mocked(spawnSync).mockImplementation((_bin, args) => {
            const argv = (args ?? []) as string[];
            if (argv[1] === 'version')
                return spawnResult({ stdout: JSON.stringify({ pluginVersion: '1.0.0', contractVersion: 1 }) });
            return spawnResult({ stdout: '{"ok":true,"versionId":"v1","warnings":[{"code":"drift"}]}' });
        });
        const cli = makeFakeCli();
        const renderSuccess = vi.fn();
        delegateToB2c(cli, false, 'activate', [], {}, renderSuccess);
        expect(cli.logToStderr).toHaveBeenCalledWith('Warning: drift');
        expect(renderSuccess).toHaveBeenCalledWith({ ok: true, versionId: 'v1', warnings: [{ code: 'drift' }] });
    });

    it('human mode renders the error envelope itself on failure, mirroring the exit code', () => {
        vi.mocked(spawnSync).mockImplementation((_bin, args) => {
            const argv = (args ?? []) as string[];
            if (argv[1] === 'version')
                return spawnResult({ stdout: JSON.stringify({ pluginVersion: '1.0.0', contractVersion: 1 }) });
            return spawnResult({ status: 4, stdout: '{"ok":false,"error":"not found","code":4}' });
        });
        const cli = makeFakeCli();
        expect(() => delegateToB2c(cli, false, 'activate', [], {}, () => undefined)).toThrow(/SENTINEL_ERROR\[4\]/);
    });

    it('human mode errors out when stdout does not parse as JSON', () => {
        vi.mocked(spawnSync).mockImplementation((_bin, args) => {
            const argv = (args ?? []) as string[];
            if (argv[1] === 'version')
                return spawnResult({ stdout: JSON.stringify({ pluginVersion: '1.0.0', contractVersion: 1 }) });
            return spawnResult({ stdout: 'not json' });
        });
        const cli = makeFakeCli();
        expect(() => delegateToB2c(cli, false, 'activate', [], {}, () => undefined)).toThrow(/could not read/);
    });

    it('fails the version gate before ever invoking the real subcommand', () => {
        vi.mocked(spawnSync).mockImplementation((_bin, args) => {
            const argv = (args ?? []) as string[];
            if (argv[1] === 'version') {
                return spawnResult({ status: null, error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) });
            }
            throw new Error('must not reach the real subcommand when the gate fails');
        });
        const cli = makeFakeCli();
        const callsBefore = vi.mocked(spawnSync).mock.calls.length;
        expect(() => delegateToB2c(cli, false, 'activate', [], {}, () => undefined)).toThrow(/SENTINEL_ERROR/);
        expect(vi.mocked(spawnSync).mock.calls.length - callsBefore).toBe(1);
    });

    it('json mode emits a buildJsonError envelope and exits when the version gate fails', () => {
        vi.mocked(spawnSync).mockReturnValue(
            spawnResult({ status: null, error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) })
        );
        const cli = makeFakeCli();
        expect(() => delegateToB2c(cli, true, 'activate', [], {}, () => undefined)).toThrow(/SENTINEL_EXIT:1/);
        const logged = JSON.parse(cli.log.mock.calls[0][0] as string);
        expect(logged).toMatchObject({ ok: false, code: 1 });
    });
});

describe('formatSyncSummary / formatSyncWarning', () => {
    it('formatSyncSummary reports "(unknown)" when sync is absent', () => {
        expect(formatSyncSummary(undefined)).toBe('(unknown)');
    });

    it('formatSyncSummary reports Re-applied / Not re-applied', () => {
        expect(formatSyncSummary({ synced: true })).toBe('Re-applied');
        expect(formatSyncSummary({ synced: false })).toBe('Not re-applied');
    });

    it('formatSyncWarning is undefined when sync is absent or already synced', () => {
        expect(formatSyncWarning(undefined, 'v1')).toBeUndefined();
        expect(formatSyncWarning({ synced: true }, 'v1')).toBeUndefined();
    });

    it('formatSyncWarning names the active version and tells the caller to retry', () => {
        const warning = formatSyncWarning({ synced: false, reason: 'timeout' }, 'v42');
        expect(warning).toContain('not re-applied to v42: timeout');
        expect(warning).toContain('activate v42 again to retry');
    });

    it('formatSyncWarning omits the ": <reason>" suffix when reason is absent', () => {
        const warning = formatSyncWarning({ synced: false }, 'v42');
        expect(warning).toContain('not re-applied to v42. ');
        expect(warning).not.toContain('not re-applied to v42:');
    });
});
