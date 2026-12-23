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
import { RouterContextProvider } from 'react-router';
import { describe, expect, test, vi } from 'vitest';

const { loadExecutor, loadRuntime } = vi.hoisted(() => ({
    loadExecutor: vi.fn(() => ({})),
    loadRuntime: vi.fn(() => ({})),
}));

vi.mock('./remote.server', loadExecutor);
vi.mock('@salesforce/storefront-next-runtime/graphql', loadRuntime);

describe('remoteConnectionContext', () => {
    test('middleware can import the context without loading the remote executor or GraphQL runtime', async () => {
        const { remoteConnectionContext } = await import('./connection.server');

        expect(new RouterContextProvider().get(remoteConnectionContext)).toBeNull();
        expect(loadExecutor).not.toHaveBeenCalled();
        expect(loadRuntime).not.toHaveBeenCalled();
    });

    test('keeps the registered connection resolver scoped to its request', async () => {
        const { remoteConnectionContext } = await import('./connection.server');
        const first = new RouterContextProvider();
        const second = new RouterContextProvider();
        const resolve = (target: URL) => ({
            url: new URL(target.pathname, 'https://bff.internal'),
            fetch: globalThis.fetch,
        });

        first.set(remoteConnectionContext, resolve);

        expect(first.get(remoteConnectionContext)).toBe(resolve);
        expect(second.get(remoteConnectionContext)).toBeNull();
    });
});
