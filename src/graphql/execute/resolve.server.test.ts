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
 * Executor resolution: the executor target selects the remote executor, otherwise the project's own module runs.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';

const remote = vi.fn();
const createConfiguredRemoteExecutor = vi.fn(() => remote);

vi.mock('./remote.server', () => ({ createConfiguredRemoteExecutor }));

import { resolveExecutor } from './resolve.server';

afterEach(() => {
    vi.unstubAllEnvs();
    createConfiguredRemoteExecutor.mockClear();
});

describe('resolveExecutor', () => {
    test('returns the remote executor when an executor target is configured', async () => {
        vi.stubEnv('SFNEXT_GRAPHQL_REMOTE_TARGET', 'https://bff.example.com/api/graphql-remote');
        const own = vi.fn();

        const executor = await resolveExecutor({ './own.ts': () => Promise.resolve({ execute: own }) });

        expect(executor).toBe(remote);
        expect(createConfiguredRemoteExecutor).toHaveBeenCalledTimes(1);
    });

    test('returns the own executor when no executor target is configured', async () => {
        vi.stubEnv('SFNEXT_GRAPHQL_REMOTE_TARGET', '');
        const own = vi.fn();

        const executor = await resolveExecutor({ './own.ts': () => Promise.resolve({ execute: own }) });

        expect(executor).toBe(own);
        expect(createConfiguredRemoteExecutor).not.toHaveBeenCalled();
    });

    test('throws a message naming the variable when the project has no engine and no executor target', async () => {
        vi.stubEnv('SFNEXT_GRAPHQL_REMOTE_TARGET', '');

        await expect(resolveExecutor({})).rejects.toThrow('SFNEXT_GRAPHQL_REMOTE_TARGET');
    });
});
