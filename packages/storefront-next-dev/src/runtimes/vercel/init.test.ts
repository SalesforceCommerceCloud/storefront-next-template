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
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createVercelConfig, getVercelInitProblem, initVercel } from './init';

describe('vercel init', () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-vercel-init-'));
    });

    afterEach(() => {
        fs.removeSync(dir);
    });

    it('writes vercel.json and ignores local Vercel files', () => {
        const result = initVercel({ projectDirectory: dir });

        expect(result).toEqual({ configWritten: true, gitignoreAdded: ['.vercel', '.env.local'] });
        expect(fs.readJsonSync(path.join(dir, 'vercel.json'))).toEqual(createVercelConfig());
        expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8')).toBe('.vercel\n.env.local\n');
        expect(getVercelInitProblem(dir)).toBeUndefined();
    });

    it('is idempotent', () => {
        initVercel({ projectDirectory: dir });
        const second = initVercel({ projectDirectory: dir });

        expect(second).toEqual({ configWritten: false, gitignoreAdded: [] });
    });

    it('appends to an existing .gitignore without a trailing newline', () => {
        fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n.vercel');
        initVercel({ projectDirectory: dir });

        expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8')).toBe('node_modules\n.vercel\n.env.local\n');
    });

    it('refuses to overwrite a foreign vercel.json without --force', () => {
        fs.writeJsonSync(path.join(dir, 'vercel.json'), { buildCommand: 'custom' });

        expect(() => initVercel({ projectDirectory: dir })).toThrow(/--force/);
        expect(fs.readJsonSync(path.join(dir, 'vercel.json'))).toEqual({ buildCommand: 'custom' });
    });

    it('overwrites a foreign vercel.json with force', () => {
        fs.writeJsonSync(path.join(dir, 'vercel.json'), { buildCommand: 'custom' });

        expect(initVercel({ projectDirectory: dir, force: true }).configWritten).toBe(true);
        expect(getVercelInitProblem(dir)).toBeUndefined();
    });

    it('reports invalid JSON', () => {
        fs.writeFileSync(path.join(dir, 'vercel.json'), '{ nope');
        expect(getVercelInitProblem(dir)).toMatch(/not valid JSON/);
    });
});
