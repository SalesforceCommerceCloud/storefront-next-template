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
import { readFile } from 'node:fs/promises';
import { beforeEach, expect, it, vi } from 'vitest';
import { loadPlatformConfig } from './platform-config';
vi.mock('node:fs/promises', () => ({ readFile: vi.fn() }));
const file = new URL('file:///bundle/server/platform-config.json');
beforeEach(() => vi.resetAllMocks());

it('uses the default integrations for older bundles with no metadata', async () => {
    vi.mocked(readFile).mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    await expect(loadPlatformConfig(file)).resolves.toEqual({ integrations: ['scapi'] });
});
it.each([
    ['{"integrations":[]}', []],
    ['{"integrations":["scapi"]}', ['scapi']],
])('loads the integrations recorded by the build %s', async (body, integrations) => {
    vi.mocked(readFile).mockResolvedValue(body);
    await expect(loadPlatformConfig(file)).resolves.toEqual({ integrations });
});
it.each([
    '{}',
    '{"scapi":false}',
    '{"integrations":"scapi"}',
    '{"integrations":[1]}',
    '[]',
    'null',
    'bad json',
])('fails closed for malformed artifact metadata %s', async (body) => {
    vi.mocked(readFile).mockResolvedValue(body);
    await expect(loadPlatformConfig(file)).rejects.toThrow();
});
it('preserves filesystem errors instead of treating unreadable metadata as omission', async () => {
    vi.mocked(readFile).mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }));
    await expect(loadPlatformConfig(file)).rejects.toThrow('denied');
});
