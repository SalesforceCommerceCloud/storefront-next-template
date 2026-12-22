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
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger, createServer, type Plugin } from 'vite';
import { commerceBackendPlugin } from './commerceBackend';
import { extensionGatePlugin } from './extensionGate';

const extension = (overrides: Record<string, unknown> = {}) => ({
    name: 'x',
    description: 'x',
    installationInstructions: '',
    uninstallationInstructions: '',
    folder: 'x',
    dependencies: [],
    ...overrides,
});

// One file guarded by both kinds of marker: the scan must apply both selections to it.
const ENTRY = [
    '// @sfdc-extension-line SFDC_EXT_OFF',
    'import "missing-extension-package";',
    '// @sfdc-backend-line b2c',
    'import "missing-retail-package";',
    'export const shared = true;',
].join('\n');

describe('dependency scan source selection', () => {
    let root: string;

    beforeEach(() => {
        // Vitest otherwise reads every extension as enabled.
        vi.stubEnv('VITEST', '');
        root = realpathSync.native(mkdtempSync(join(tmpdir(), 'scan-source-')));
        writeFileSync(
            join(root, 'package.json'),
            JSON.stringify({ type: 'module', storefrontNext: { commerceBackend: 'b2b' } })
        );
        mkdirSync(join(root, 'src', 'extensions'), { recursive: true });
        writeFileSync(
            join(root, 'src', 'extensions', 'config.json'),
            JSON.stringify({ extensions: { SFDC_EXT_ON: extension(), SFDC_EXT_OFF: extension({ defaultOn: false }) } })
        );
        writeFileSync(join(root, 'index.html'), '<script type="module" src="/src/entry.ts"></script>');
        writeFileSync(join(root, 'src', 'entry.ts'), ENTRY);
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        rmSync(root, { recursive: true, force: true });
    });

    const scanErrors = async (plugins: Plugin[]) => {
        const errors: string[] = [];
        const server = await createServer({
            root,
            configFile: false,
            plugins,
            server: { middlewareMode: true, ws: false },
            optimizeDeps: { entries: ['index.html'] },
            customLogger: { ...createLogger('silent'), error: (message) => void errors.push(message) },
        });
        try {
            await server.environments.client.depsOptimizer?.scanProcessing;
        } finally {
            await server.close();
        }
        return errors.join('\n');
    };

    it.each([
        ['backend first', () => [commerceBackendPlugin(), extensionGatePlugin()]],
        ['extension gate first', () => [extensionGatePlugin(), commerceBackendPlugin()]],
    ])('applies backend and extension selection to the same file (%s)', async (_order, plugins) => {
        expect(await scanErrors(plugins())).toBe('');
    });

    it('follows the imports of a disabled extension without the extension gate', async () => {
        expect(await scanErrors([commerceBackendPlugin()])).toContain('missing-extension-package');
    });

    it('follows the imports of the other backend without the backend plugin', async () => {
        expect(await scanErrors([extensionGatePlugin()])).toContain('missing-retail-package');
    });
});
