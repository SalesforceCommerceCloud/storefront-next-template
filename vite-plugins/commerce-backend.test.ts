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
import { afterEach, expect, it, vi } from 'vitest';
import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { excludedBackendTests, resolveCommerceBackend } from './commerce-backend';

vi.mock('node:fs', async (importOriginal) => {
    const fs = await importOriginal<typeof import('node:fs')>();
    return { ...fs, globSync: vi.fn(fs.globSync) };
});

const directories: string[] = [];
afterEach(() => {
    vi.unstubAllEnvs();
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture(commerceBackend?: string) {
    const root = mkdtempSync(join(tmpdir(), 'backend-routes-'));
    directories.push(root);
    mkdirSync(join(root, 'src/verticals'), { recursive: true });
    mkdirSync(join(root, 'src/extensions'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ storefrontNext: { commerceBackend } }));
    writeFileSync(
        join(root, 'src/extensions/config.json'),
        JSON.stringify({
            extensions: {
                RETAIL: { folder: 'store-locator' },
                GRAPHQL: { folder: 'graphql-transport-http' },
                BOPIS: { folder: 'bopis', dependencies: ['RETAIL'] },
                SHARED: { folder: 'shared', supportedCommerceBackends: ['b2c', 'b2b'] },
            },
        })
    );
    return root;
}

it('selects the B2B backend for B2B source builds', () => {
    vi.stubEnv('VERTICAL', 'b2b');
    expect(resolveCommerceBackend(fixture())).toBe('b2b');
});

it('selects the B2C backend for retail source builds', () => {
    vi.stubEnv('VERTICAL', 'fashion');
    expect(resolveCommerceBackend(fixture())).toBe('b2c');
});

it('uses the fixed project backend regardless of the selected source vertical', () => {
    vi.stubEnv('VERTICAL', 'b2b');
    expect(resolveCommerceBackend(fixture('b2c'))).toBe('b2c');
});

it('excludes only test files marked for the other backend', () => {
    const root = fixture('b2b');
    writeFileSync(join(root, 'src/retail.test.ts'), '// @sfdc-backend-file b2c\n');
    writeFileSync(join(root, 'src/native.test.ts'), '// @sfdc-backend-file b2b\n');
    writeFileSync(join(root, 'src/shared.test.ts'), 'export {};\n');
    expect(excludedBackendTests(root)).toEqual(['src/retail.test.ts']);
});

it('normalizes Windows glob results for Vitest exclusions', () => {
    const root = fixture('b2b');
    writeFileSync(join(root, 'src/retail.test.ts'), '// @sfdc-backend-file b2c\n');
    writeFileSync(join(root, 'src/native.test.ts'), '// @sfdc-backend-file b2b\n');
    writeFileSync(join(root, 'src/shared.test.ts'), 'export {};\n');
    vi.mocked(globSync).mockReturnValueOnce(['src\\retail.test.ts', 'src\\native.test.ts', 'src/shared.test.ts']);

    expect(excludedBackendTests(root)).toEqual(['src/retail.test.ts']);
});
