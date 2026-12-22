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
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGraphqlOperationsApi } from './load-api';

let root: string;
const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
};

beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'load-api-')));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('loadGraphqlOperationsApi', () => {
    it('returns the api of the graphql operations plugin of the project Vite config', async () => {
        put(
            'vite.config.mjs',
            `export default {
                plugins: [
                    { name: 'other', api: { other: true } },
                    { name: 'storefront-next:graphql-operations', api: { generate: () => 'generated', check: () => 'checked' } },
                ],
            };`
        );
        const api = await loadGraphqlOperationsApi(root);
        expect(api && (await api.check())).toBe('checked');
    });

    it('resolves the config in production mode, so a development-only preflight does not fail it', async () => {
        put(
            'vite.config.mjs',
            `export default ({ mode }) => ({
                plugins: [
                    { name: 'preflight', config() { if (mode === 'development') throw new Error('needs development env'); } },
                    { name: 'storefront-next:graphql-operations', api: { generate: () => 'ok', check: () => 'ok' } },
                ],
            });`
        );
        expect(await loadGraphqlOperationsApi(root)).toBeDefined();
    });

    it('keeps build-time generation off while it resolves the config, and only then', async () => {
        put(
            'vite.config.mjs',
            `import { writeFileSync } from 'node:fs';
            export default {
                plugins: [
                    { name: 'child-compiler-like', configResolved() { writeFileSync(${JSON.stringify(join(root, 'seen.txt'))}, process.env.SFNEXT_GRAPHQL_RESOLVE_ONLY ?? 'unset'); } },
                    { name: 'storefront-next:graphql-operations', api: { generate: () => 'ok', check: () => 'ok' } },
                ],
            };`
        );
        await loadGraphqlOperationsApi(root);
        expect(readFileSync(join(root, 'seen.txt'), 'utf8')).toBe('1');
        expect(process.env.SFNEXT_GRAPHQL_RESOLVE_ONLY).toBeUndefined();
    });

    it('restores the guard when the config cannot be resolved', async () => {
        put('vite.config.mjs', 'throw new Error("broken config");');
        await expect(loadGraphqlOperationsApi(root)).rejects.toThrow();
        expect(process.env.SFNEXT_GRAPHQL_RESOLVE_ONLY).toBeUndefined();
    });

    it('returns undefined when the config has no graphql operations plugin', async () => {
        put('vite.config.mjs', 'export default { plugins: [{ name: "other" }] };');
        expect(await loadGraphqlOperationsApi(root)).toBeUndefined();
    });

    it('returns undefined for the transform-only plugin, which has no api', async () => {
        put('vite.config.mjs', "export default { plugins: [{ name: 'storefront-next:graphql-operations' }] };");
        expect(await loadGraphqlOperationsApi(root)).toBeUndefined();
    });

    it.each([
        ['neither method', '{}'],
        ['no generate()', '{ check: () => "ok" }'],
        ['no check()', '{ generate: () => "ok" }'],
        ['non-function members', '{ generate: true, check: "yes" }'],
    ])('rejects an api with %s instead of failing later on a missing method', async (_label, api) => {
        put(
            'vite.config.mjs',
            `export default { plugins: [{ name: 'storefront-next:graphql-operations', api: ${api} }] };`
        );
        await expect(loadGraphqlOperationsApi(root)).rejects.toThrow(/generate\(\) and check\(\)/);
    });
});
