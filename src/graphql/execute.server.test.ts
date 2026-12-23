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
/**
 * `execute` switch tests: the executor target selects the remote executor, otherwise the project's own engine runs.
 */
import { parse } from 'graphql';
import type { InProcessDocument } from '@salesforce/storefront-next-runtime/graphql';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const remote = vi.fn();
const local = vi.fn();
const createConfiguredRemoteExecutor = vi.fn(() => remote);

vi.mock('./execute/remote.server', () => ({ createConfiguredRemoteExecutor }));
vi.mock('./execute/local.server', () => ({ execute: local }));

const query = parse('{ _ping }') as unknown as InProcessDocument<{ _ping: boolean }, Record<string, never>>;
const args = { request: new Request('http://localhost/page'), context: {} as never };

describe('execute', () => {
    beforeEach(() => {
        vi.resetModules();
        remote.mockReset().mockResolvedValue({ data: { _ping: true } });
        local.mockReset().mockResolvedValue({ data: { _ping: true } });
        createConfiguredRemoteExecutor.mockClear();
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_SCHEMA
    test('runs in this project when no executor target is configured', async () => {
        vi.stubEnv('SFNEXT_GRAPHQL_REMOTE_TARGET', '');
        const { execute } = await import('./execute.server');

        await execute(args, { query });

        expect(local).toHaveBeenCalledWith(args, { query });
        expect(remote).not.toHaveBeenCalled();
        expect(createConfiguredRemoteExecutor).not.toHaveBeenCalled();
    });
    // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_SCHEMA

    test.each([
        'https://bff.example.com/api/graphql-remote',
        'service://graphql-engine/api/graphql-remote',
    ])('runs on the BFF for %s', async (target) => {
        vi.stubEnv('SFNEXT_GRAPHQL_REMOTE_TARGET', target);
        const { execute } = await import('./execute.server');

        await execute(args, { query });

        expect(remote).toHaveBeenCalledWith(args, { query });
        expect(local).not.toHaveBeenCalled();
    });

    test('creates the executor once and reuses it', async () => {
        vi.stubEnv('SFNEXT_GRAPHQL_REMOTE_TARGET', 'https://bff.example.com/api/graphql-remote');
        const { execute } = await import('./execute.server');

        await execute(args, { query });
        await execute(args, { query });

        expect(createConfiguredRemoteExecutor).toHaveBeenCalledTimes(1);
        expect(remote).toHaveBeenCalledTimes(2);
    });

    test('resolves the executor once for concurrent first calls', async () => {
        vi.stubEnv('SFNEXT_GRAPHQL_REMOTE_TARGET', 'https://bff.example.com/api/graphql-remote');
        const { execute } = await import('./execute.server');

        await Promise.all([execute(args, { query }), execute(args, { query })]);

        expect(createConfiguredRemoteExecutor).toHaveBeenCalledTimes(1);
    });

    test('does not keep a failed resolution, so a corrected configuration takes effect on the next call', async () => {
        vi.stubEnv('SFNEXT_GRAPHQL_REMOTE_TARGET', 'https://bff.example.com/api/graphql-remote');
        createConfiguredRemoteExecutor.mockImplementationOnce(() => {
            throw new Error('contract missing');
        });
        const { execute } = await import('./execute.server');

        await expect(execute(args, { query })).rejects.toThrow('contract missing');
        await expect(execute(args, { query })).resolves.toEqual({ data: { _ping: true } });
    });
});
