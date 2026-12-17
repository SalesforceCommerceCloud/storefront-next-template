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
import { mkdtempSync, writeFileSync, rmSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { build, createServer, createLogger } from 'vite';
import { commerceBackendPlugin } from './commerceBackend';
import { stripBackendMarkers } from '../extensibility/backend-markers';
import { trimCommerceBackend } from '../extensibility/trim-extensions';

const directories: string[] = [];
afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});
function fixture(metadata: object = {}) {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'backend-plugin-')));
    directories.push(root);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module', storefrontNext: metadata }));
    return root;
}

describe('commerce backend Vite selection', () => {
    it.each(['b2c', 'b2b'] as const)('matches generation in development and production for %s', async (backend) => {
        const root = fixture({ commerceBackend: backend });
        const source = [
            '// @sfdc-backend-line b2c',
            'import "./missing-retail.ts";',
            '// @sfdc-backend-line b2b',
            'import "./missing-native.ts";',
            '// @sfdc-backend-block-start b2c',
            'export const selected = "retail";',
            '// @sfdc-backend-block-end b2c',
            '// @sfdc-backend-block-start b2b',
            'export const selected = "native";',
            '// @sfdc-backend-block-end b2b',
        ].join('\n');
        writeFileSync(join(root, backend === 'b2c' ? 'missing-retail.ts' : 'missing-native.ts'), 'export {};');
        writeFileSync(join(root, 'entry.ts'), source);
        const config = {
            root,
            configFile: false as const,
            logLevel: 'silent' as const,
            plugins: [commerceBackendPlugin()],
        };
        const server = await createServer({
            ...config,
            server: { middlewareMode: true, ws: false },
            optimizeDeps: { noDiscovery: true },
        });
        try {
            const module = await server.ssrLoadModule('/entry.ts');
            expect(module.selected).toBe(backend === 'b2c' ? 'retail' : 'native');
            const client = await server.transformRequest('/entry.ts');
            expect(client?.code).toContain(backend === 'b2c' ? 'retail' : 'native');
            expect(client?.code).not.toContain(backend === 'b2c' ? 'native' : 'retail');
        } finally {
            await server.close();
        }
        const output = await build({
            ...config,
            build: { write: false, minify: false, lib: { entry: join(root, 'entry.ts'), formats: ['es'] } },
        });
        const bundle = Array.isArray(output) ? output[0] : output;
        expect('output' in bundle && bundle.output[0].type === 'chunk' && bundle.output[0].code).toContain(
            backend === 'b2c' ? 'retail' : 'native'
        );
        trimCommerceBackend(root, backend);
        expect(readFileSync(join(root, 'entry.ts'), 'utf8').replaceAll(/[\s'"]/g, '')).toBe(
            stripBackendMarkers(source, backend, 'entry.ts')?.replaceAll(/[\s'"]/g, '')
        );
    });

    it('defaults to B2C and fails an imported excluded file instead of silently exporting nothing', async () => {
        const root = fixture();
        writeFileSync(join(root, 'entry.ts'), '// @sfdc-backend-file b2b\nexport const value = true;');
        const server = await createServer({
            root,
            configFile: false,
            logLevel: 'silent',
            plugins: [commerceBackendPlugin()],
            server: { middlewareMode: true, ws: false },
            optimizeDeps: { noDiscovery: true },
        });
        try {
            await expect(server.ssrLoadModule('/entry.ts')).rejects.toThrow('excluded from the B2C backend');
        } finally {
            await server.close();
        }
    });

    it('rejects an explicit override of a generated project backend', async () => {
        const root = fixture({ commerceBackend: 'b2b' });
        await expect(
            createServer({ root, configFile: false, plugins: [commerceBackendPlugin({ backend: 'b2c' })] })
        ).rejects.toThrow('does not support B2C');
    });

    it('applies backend selection during the client dependency scan too', async () => {
        const root = fixture({ commerceBackend: 'b2b' });
        writeFileSync(join(root, 'index.html'), '<script type="module" src="/entry.ts"></script>');
        writeFileSync(
            join(root, 'entry.ts'),
            '// @sfdc-backend-line b2c\nimport "missing-retail-package";\nexport const shared = true;'
        );
        const errors: string[] = [];
        const server = await createServer({
            root,
            configFile: false,
            plugins: [commerceBackendPlugin()],
            server: { middlewareMode: true, ws: false },
            optimizeDeps: { entries: ['index.html'] },
            customLogger: { ...createLogger('silent'), error: (message) => void errors.push(message) },
        });
        try {
            await server.environments.client.depsOptimizer?.scanProcessing;
            expect(errors).toEqual([]);
        } finally {
            await server.close();
        }
    });
});
