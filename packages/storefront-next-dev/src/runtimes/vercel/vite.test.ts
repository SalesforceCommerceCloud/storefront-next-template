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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { vercelPlugin } from './vite';

describe('vercelPlugin', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    const baseOf = () => (vercelPlugin().config as () => { base: string })().base;

    it('derives base from BUNDLE_ID', () => {
        vi.stubEnv('BUNDLE_ID', 'abc123');
        expect(baseOf()).toBe('/mobify/bundle/abc123/client/');
    });

    it('defaults BUNDLE_ID to local, matching the runtime default', () => {
        vi.stubEnv('BUNDLE_ID', '');
        expect(baseOf()).toBe('/mobify/bundle/local/client/');
    });

    it('bundles server dependencies in ssr and ssrBundle_* environments only', () => {
        const hook = vercelPlugin().configEnvironment as (name: string) => unknown;

        expect(hook('ssr')).toMatchObject({ resolve: { noExternal: true } });
        expect(hook('ssrBundle_abc')).toMatchObject({ resolve: { noExternal: true } });
        expect(hook('client')).toBeUndefined();
    });

    describe('writeBundle', () => {
        type WriteBundle = (
            this: { environment?: { name: string } },
            options: { dir?: string; format: string }
        ) => void;
        const dirs: string[] = [];
        afterEach(() => {
            for (const dir of dirs.splice(0)) {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        });
        const run = (environment: string, format: string) => {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-vercel-'));
            dirs.push(dir);
            (vercelPlugin().writeBundle as WriteBundle).call({ environment: { name: environment } }, { dir, format });
            return path.join(dir, 'package.json');
        };

        it('marks the CommonJS server output as commonjs', () => {
            const file = run('ssrBundle_abc', 'cjs');
            expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ type: 'commonjs' });
        });

        it('leaves client and ESM output alone', () => {
            expect(fs.existsSync(run('client', 'es'))).toBe(false);
            expect(fs.existsSync(run('ssr', 'es'))).toBe(false);
        });
    });
});
