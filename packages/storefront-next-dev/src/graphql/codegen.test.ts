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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inlineOperations, loadInlineOperations } from './codegen-loader';
import { preset, removeStaleModules } from './codegen-preset';

describe('graphql codegen subpath entry', () => {
    it('exports the preset, as named and default export, and the loader', async () => {
        const entry = await import('./codegen');
        expect(Object.keys(entry).sort()).toEqual([
            'default',
            'inlineOperations',
            'loadInlineOperations',
            'preset',
            'removeStaleModules',
        ]);
        expect(entry.preset).toBe(preset);
        expect(entry.removeStaleModules).toBe(removeStaleModules);
        expect(entry.default).toBe(preset);
        expect(entry.loadInlineOperations).toBe(loadInlineOperations);
        expect(entry.inlineOperations).toBe(inlineOperations);
    });

    it('exports both subpaths with plain types and default conditions, which is what require.resolve needs', () => {
        // Codegen resolves a string `preset` and a string `loader` through `createRequire`, which does not match an `import`
        // condition: nesting these entries under `import`, as the older subpaths are, makes the specifier unresolvable.
        const { exports } = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8'));
        for (const name of ['codegen', 'codegen-loader']) {
            expect(exports[`./graphql/${name}`]).toEqual({
                types: `./dist/graphql/${name}.d.ts`,
                default: `./dist/graphql/${name}.js`,
            });
        }
    });
});
