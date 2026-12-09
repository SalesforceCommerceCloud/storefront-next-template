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
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stageMonorepoDeploy } from './stage';

const FILE = 'packages/app/build/server/index.js';

describe('stageMonorepoDeploy', () => {
    let root: string;
    let project: string;

    beforeEach(() => {
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-stage-test-')));
        project = path.join(root, 'packages', 'app');
        const func = path.join(project, '.vercel', 'output', 'functions', 'index.func');
        fs.mkdirSync(func, { recursive: true });
        fs.writeFileSync(path.join(func, '.vc-config.json'), JSON.stringify({ filePathMap: { 'index.js': FILE } }));
        fs.writeFileSync(path.join(project, '.vercel', 'project.json'), '{}');
        fs.mkdirSync(path.join(project, 'build', 'server'), { recursive: true });
        fs.writeFileSync(path.join(root, FILE), 'ok');
        execFileSync('git', ['init', '-q'], { cwd: root });
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('copies the referenced files, output and project link outside the repository', () => {
        const staged = stageMonorepoDeploy(project);
        if (!staged) {
            throw new Error('expected a staged directory');
        }
        try {
            expect(fs.readFileSync(path.join(staged.directory, FILE), 'utf8')).toBe('ok');
            expect(fs.existsSync(path.join(staged.directory, '.vercel', 'output', 'functions'))).toBe(true);
            expect(fs.existsSync(path.join(staged.directory, '.vercel', 'project.json'))).toBe(true);
            expect(fs.existsSync(path.join(staged.directory, '.git'))).toBe(false);
        } finally {
            staged.cleanup();
        }
        expect(fs.existsSync(staged.directory)).toBe(false);
    });

    it('does nothing when the project is the repository root', () => {
        fs.rmSync(path.join(project, '.git'), { recursive: true, force: true });
        execFileSync('git', ['init', '-q'], { cwd: project });
        expect(stageMonorepoDeploy(project)).toBeUndefined();
    });

    it('fails and cleans up when a referenced file is missing', () => {
        fs.rmSync(path.join(root, FILE));
        expect(() => stageMonorepoDeploy(project)).toThrow(/does not exist/);
    });
});
