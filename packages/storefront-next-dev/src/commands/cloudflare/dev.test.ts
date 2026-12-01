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

vi.mock('vite', () => ({
    createServer: vi.fn(),
}));

vi.mock('../../server/config', () => ({
    loadProjectConfig: vi.fn(),
}));

vi.mock('../../utils/logger', () => ({
    printServerInfo: vi.fn(),
    printServerConfig: vi.fn(),
    printShutdownMessage: vi.fn(),
}));

import Dev from './dev';
import { createServer } from 'vite';
import { loadProjectConfig } from '../../server/config';
import { printServerInfo, printServerConfig, printShutdownMessage } from '../../utils/logger';

interface ParsedFlags {
    'project-directory'?: string;
    port?: number;
    host?: boolean;
}

function buildCmd(flags: ParsedFlags = {}) {
    const cmd = new Dev([], {} as never);
    vi.spyOn(cmd as never as { parse: () => unknown }, 'parse').mockResolvedValue({
        flags: {
            'project-directory': '/tmp/proj',
            host: false,
            ...flags,
        },
        args: {},
        argv: [],
        raw: [],
        metadata: {},
    });
    vi.spyOn(cmd, 'log').mockImplementation(() => undefined as never);
    return { cmd };
}

describe('Cloudflare dev command', () => {
    const origEnv = process.env;
    beforeEach(() => {
        vi.resetAllMocks();
        process.env = { ...origEnv };
        delete process.env.RUNTIME_TARGET;
        delete process.env.NODE_ENV;
        delete process.env.SFNEXT_CLOUDFLARE_LOCAL_CACHE;

        vi.mocked(loadProjectConfig).mockResolvedValue({
            commerce: {
                api: {
                    shortCode: 'zzrf_001',
                    organizationId: 'f_ecom_acme_001',
                    clientId: 'cid',
                },
            },
        });
        vi.mocked(createServer).mockResolvedValue({
            listen: vi.fn().mockResolvedValue(undefined),
            close: vi.fn().mockResolvedValue(undefined),
        } as never);
    });
    afterEach(() => {
        process.env = origEnv;
        process.removeAllListeners('SIGTERM');
        process.removeAllListeners('SIGINT');
    });

    it('happy path with default port (5173) sets env vars and listens', async () => {
        const { cmd } = buildCmd({});
        await cmd.run();

        expect(process.env.RUNTIME_TARGET).toBe('cloudflare');
        expect(process.env.NODE_ENV).toBe('development');
        expect(loadProjectConfig).toHaveBeenCalledWith(resolve('/tmp/proj'));
        expect(createServer).toHaveBeenCalledWith(
            expect.objectContaining({
                root: resolve('/tmp/proj'),
                server: { port: 5173 },
            })
        );
        const server = await vi.mocked(createServer).mock.results[0].value;
        expect(server.listen).toHaveBeenCalled();
        expect(printServerInfo).toHaveBeenCalledWith('development', 5173, expect.any(Number), resolve('/tmp/proj'));
        expect(printServerConfig).toHaveBeenCalledWith(
            expect.objectContaining({
                mode: 'development',
                port: 5173,
                shortCode: 'zzrf_001',
                organizationId: 'f_ecom_acme_001',
                clientId: 'cid',
                localCacheEnabled: false,
            })
        );
    });

    it('respects --port flag', async () => {
        const { cmd } = buildCmd({ port: 5174 });
        await cmd.run();
        expect(createServer).toHaveBeenCalledWith(expect.objectContaining({ server: { port: 5174 } }));
    });

    it('respects --host flag (sets host: true)', async () => {
        const { cmd } = buildCmd({ host: true });
        await cmd.run();
        expect(createServer).toHaveBeenCalledWith(
            expect.objectContaining({
                server: expect.objectContaining({ host: true }),
            })
        );
    });

    it('reads SFNEXT_CLOUDFLARE_LOCAL_CACHE=true from env into localCacheEnabled', async () => {
        process.env.SFNEXT_CLOUDFLARE_LOCAL_CACHE = 'true';
        const { cmd } = buildCmd({});
        await cmd.run();
        expect(printServerConfig).toHaveBeenCalledWith(expect.objectContaining({ localCacheEnabled: true }));
    });

    it('reads SFNEXT_CLOUDFLARE_LOCAL_CACHE=1 as true', async () => {
        process.env.SFNEXT_CLOUDFLARE_LOCAL_CACHE = '1';
        const { cmd } = buildCmd({});
        await cmd.run();
        expect(printServerConfig).toHaveBeenCalledWith(expect.objectContaining({ localCacheEnabled: true }));
    });

    it('preserves an existing NODE_ENV', async () => {
        process.env.NODE_ENV = 'staging';
        const { cmd } = buildCmd({});
        await cmd.run();
        expect(process.env.NODE_ENV).toBe('staging');
    });

    it('registers SIGTERM/SIGINT handlers that call printShutdownMessage', async () => {
        const onceSpy = vi.spyOn(process, 'once').mockImplementation((() => process) as never);
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((_code?: number) => {
            return undefined as never;
        }) as never);
        const closeMock = vi.fn().mockResolvedValue(undefined);
        vi.mocked(createServer).mockResolvedValue({
            listen: vi.fn().mockResolvedValue(undefined),
            close: closeMock,
        } as never);

        const { cmd } = buildCmd({});
        await cmd.run();

        const calls = onceSpy.mock.calls.map((c) => c[0]);
        expect(calls).toContain('SIGTERM');
        expect(calls).toContain('SIGINT');

        // Invoke the SIGTERM handler manually and confirm shutdown wiring fires
        const termHandler = onceSpy.mock.calls.find((c) => c[0] === 'SIGTERM')?.[1] as () => void;
        termHandler();
        // Allow the close().then() chain to settle.
        await new Promise((r) => setTimeout(r, 0));
        expect(printShutdownMessage).toHaveBeenCalled();
        expect(closeMock).toHaveBeenCalled();

        exitSpy.mockRestore();
        onceSpy.mockRestore();
    });
});
