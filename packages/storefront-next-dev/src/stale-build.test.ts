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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectStaleBuild } from './stale-build';

describe('detectStaleBuild', () => {
    let root: string;
    let build: string;

    const touch = (file: string, mtimeSeconds: number) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'x');
        fs.utimesSync(file, mtimeSeconds, mtimeSeconds);
    };

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-build-'));
        build = path.join(root, 'build');
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('returns undefined when the build is newer than the source', () => {
        touch(path.join(root, 'src/app.ts'), 1000);
        touch(path.join(build, 'server/index.js'), 2000);
        expect(detectStaleBuild(root, build)).toBeUndefined();
    });

    it('reports the newest source file when it is newer than the build', () => {
        touch(path.join(build, 'server/index.js'), 1000);
        touch(path.join(root, 'src/old.ts'), 500);
        touch(path.join(root, 'src/routes/page.tsx'), 3000);
        const result = detectStaleBuild(root, build);
        expect(result?.sourceFile).toBe(path.join('src', 'routes', 'page.tsx'));
        expect(result?.sourceModified.getTime()).toBe(3000 * 1000);
        expect(result?.buildModified.getTime()).toBe(1000 * 1000);
    });

    it('treats config files as build inputs', () => {
        touch(path.join(build, 'server/index.js'), 1000);
        touch(path.join(root, 'package.json'), 2000);
        expect(detectStaleBuild(root, build)?.sourceFile).toBe('package.json');
    });

    it('treats the root config.server.ts as a build input', () => {
        touch(path.join(build, 'server/index.js'), 1000);
        touch(path.join(root, 'config.server.ts'), 2000);
        expect(detectStaleBuild(root, build)?.sourceFile).toBe('config.server.ts');
    });

    it('treats files outside src/ as build inputs', () => {
        touch(path.join(build, 'server/index.js'), 1000);
        for (const [file, mtime] of [
            ['public/favicon.ico', 2000],
            ['vite-plugins/custom.ts', 3000],
            ['lib/brand/tokens.ts', 4000],
            ['.env.production', 5000],
        ] as const) {
            touch(path.join(root, file), mtime);
            expect(detectStaleBuild(root, build)?.sourceFile).toBe(path.join(...file.split('/')));
        }
    });

    it('ignores dot-directories, root-level docs/test output and non-bundled files', () => {
        touch(path.join(build, 'server/index.js'), 1000);
        const ignored = [
            '.git/index',
            '.react-router/types/root.ts',
            '.storybook/main.ts',
            'docs/guide.ts',
            'e2e/checkout.ts',
            'coverage/lcov.info',
            'README.md',
            'LICENSE',
            'LICENSE.txt',
            'vitest.config.ts',
            'lighthouserc.cjs',
            'src/__tests__/helper.ts',
            'src/button/__snapshots__/button.tsx.snap',
            'src/button/button.snap',
            'tsconfig.tsbuildinfo',
            'debug.log',
            'vite.config.ts.timestamp-1700000000-abc.mjs',
        ];
        for (const file of ignored) {
            touch(path.join(root, file), 5000);
            expect(detectStaleBuild(root, build), file).toBeUndefined();
        }
    });

    it('still scans folders and files that only share a skipped name', () => {
        touch(path.join(build, 'server/index.js'), 1000);
        for (const file of [
            'src/routes/docs/index.tsx',
            'src/features/coverage/policy.tsx',
            'src/e2e-helpers/index.ts',
            'src/components/LicenseBanner.tsx',
            'src/licenses.ts',
            'src/content/terms.md',
            'LICENSE-banner.ts',
        ]) {
            touch(path.join(root, file), 5000);
            expect(detectStaleBuild(root, build)?.sourceFile, file).toBe(path.join(...file.split('/')));
            fs.rmSync(path.join(root, file));
        }
    });

    it('works with a custom build directory inside the project', () => {
        const nested = path.join(root, 'out/mrt');
        touch(path.join(nested, 'server/index.js'), 1000);
        touch(path.join(nested, 'client/a.js'), 900);
        expect(detectStaleBuild(root, nested)).toBeUndefined();
        touch(path.join(root, 'src/app.ts'), 3000);
        expect(detectStaleBuild(root, nested)?.sourceFile).toBe(path.join('src', 'app.ts'));
    });

    it('resolves a symlinked project or build directory', () => {
        const realProject = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-build-real-'));
        const link = path.join(root, 'project-link');
        const buildLink = path.join(root, 'build-link');
        try {
            touch(path.join(realProject, 'build/server/index.js'), 1000);
            touch(path.join(realProject, 'src/app.ts'), 3000);
            fs.symlinkSync(realProject, link);
            fs.symlinkSync(path.join(realProject, 'build'), buildLink);
            expect(detectStaleBuild(link, path.join(link, 'build'))?.sourceFile).toBe(path.join('src', 'app.ts'));
            expect(detectStaleBuild(realProject, buildLink)?.sourceFile).toBe(path.join('src', 'app.ts'));
        } finally {
            fs.rmSync(realProject, { recursive: true, force: true });
        }
    });

    it('ignores test and story files', () => {
        touch(path.join(build, 'server/index.js'), 1000);
        touch(path.join(root, 'src/app.test.ts'), 5000);
        touch(path.join(root, 'src/button.stories.tsx'), 5000);
        expect(detectStaleBuild(root, build)).toBeUndefined();
    });

    it('treats equal mtimes as current', () => {
        touch(path.join(build, 'server/index.js'), 1000);
        touch(path.join(root, 'src/app.ts'), 1000);
        expect(detectStaleBuild(root, build)).toBeUndefined();
    });

    it('ignores node_modules inside src', () => {
        touch(path.join(build, 'server/index.js'), 1000);
        touch(path.join(root, 'src/node_modules/dep/index.js'), 5000);
        expect(detectStaleBuild(root, build)).toBeUndefined();
    });

    it('does not report when the build directory is empty or unreadable', () => {
        touch(path.join(root, 'src/app.ts'), 5000);
        fs.mkdirSync(build);
        expect(detectStaleBuild(root, build)).toBeUndefined();
        expect(detectStaleBuild(root, path.join(root, 'missing'))).toBeUndefined();
    });

    it('does not follow symlinks out of the project', () => {
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-build-outside-'));
        try {
            touch(path.join(outside, 'new.ts'), 9000);
            touch(path.join(build, 'server/index.js'), 1000);
            fs.mkdirSync(path.join(root, 'src'));
            fs.symlinkSync(outside, path.join(root, 'src/linked'));
            expect(detectStaleBuild(root, build)).toBeUndefined();
        } finally {
            fs.rmSync(outside, { recursive: true, force: true });
        }
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
        'ignores an unreadable directory instead of throwing',
        () => {
            touch(path.join(build, 'server/index.js'), 1000);
            const locked = path.join(root, 'src/locked');
            touch(path.join(locked, 'a.ts'), 9000);
            fs.chmodSync(locked, 0o000);
            try {
                expect(detectStaleBuild(root, build)).toBeUndefined();
            } finally {
                fs.chmodSync(locked, 0o755);
            }
        }
    );
});
