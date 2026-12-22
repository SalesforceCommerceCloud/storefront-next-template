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
import path from 'node:path';

/** Directories never scanned at any depth: dependencies and test fixtures/snapshots. */
const IGNORED_DIRECTORIES = new Set(['node_modules', '__tests__', '__mocks__', '__snapshots__']);

/**
 * Directories skipped only at the project root. Deeper, a folder with one of these names can be real
 * application code (e.g. `src/routes/docs/`, `src/features/coverage/`).
 */
const IGNORED_ROOT_DIRECTORIES = new Set([
    'docs',
    'e2e',
    'coverage',
    'storybook-static',
    'test-results',
    'playwright-report',
]);

/** Files that never affect the bundle at any depth: tests, stories, snapshots, tool by-products. */
const NON_BUNDLED_FILE =
    /\.(test|spec|stories)\.[cm]?[jt]sx?$|\.snap$|\.tsbuildinfo$|\.log$|^vite\.config\..+\.timestamp-/;

/**
 * Files skipped only at the project root: Markdown, test-runner configs and licenses. Under `src/`
 * Markdown can be bundled (`?raw` or MDX imports), so it still counts there.
 */
const NON_BUNDLED_ROOT_FILE = /\.(md|mdx|mdc)$|^vitest\..+|^lighthouserc\..+|^LICENSE(\.[A-Za-z]+)?$/;

/** Dot-files that are build inputs (`.env`, `.env.production`, ...); other dot-entries are skipped. */
const DOTFILE_INPUT = /^\.env(\..+)?$/;

export interface StaleBuildResult {
    /** Source file modified after the build output was produced. */
    sourceFile: string;
    sourceModified: Date;
    buildModified: Date;
}

interface NewestFile {
    file: string;
    mtimeMs: number;
}

/** Whether a directory entry is scanned as a possible build input. */
function isScanned(child: fs.Dirent, atRoot: boolean): boolean {
    if (child.isSymbolicLink()) return false;
    if (child.name.startsWith('.')) {
        return child.isFile() && DOTFILE_INPUT.test(child.name);
    }
    if (child.isDirectory()) {
        return !IGNORED_DIRECTORIES.has(child.name) && !(atRoot && IGNORED_ROOT_DIRECTORIES.has(child.name));
    }
    if (!child.isFile()) return false;
    return !NON_BUNDLED_FILE.test(child.name) && !(atRoot && NON_BUNDLED_ROOT_FILE.test(child.name));
}

function mtimeOf(file: string): NewestFile | undefined {
    try {
        return { file, mtimeMs: fs.lstatSync(file).mtimeMs };
    } catch {
        return undefined;
    }
}

/**
 * Newest file under directory `dir` by mtime; `undefined` when nothing is readable.
 * `atRoot` marks the project root, where the root-only skip lists apply. Unreadable or vanished
 * entries are ignored rather than failing the push.
 */
function newestFile(dir: string, atRoot = false, filter = true): NewestFile | undefined {
    let children: fs.Dirent[];
    try {
        children = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return undefined;
    }
    let newest: NewestFile | undefined;
    for (const child of children) {
        if (filter ? !isScanned(child, atRoot) : child.isSymbolicLink()) continue;
        const childPath = path.join(dir, child.name);
        const candidate = child.isDirectory() ? newestFile(childPath, false, filter) : mtimeOf(childPath);
        if (candidate && (!newest || candidate.mtimeMs > newest.mtimeMs)) {
            newest = candidate;
        }
    }
    return newest;
}

/** Resolve symlinks in a root path so a symlinked project or build directory is still scanned. */
function realRoot(dir: string): string {
    try {
        return fs.realpathSync(dir);
    } catch {
        return path.resolve(dir);
    }
}

/**
 * Detect a build directory that is older than the project source it was built from.
 *
 * Scans the whole project directory, so any file the build can read counts (`src/`, `public/`,
 * root configs, `.env*`, local Vite plugins, folders a project adds). Skipped: dot-files and
 * dot-directories (except `.env*`), `node_modules`, `__tests__`/`__mocks__`/`__snapshots__` folders, files that never reach the bundle (tests, stories,
 * snapshots, `*.tsbuildinfo`, logs), and at the project root only `docs`, `e2e`, test and report
 * output folders, Markdown, and Vitest/Lighthouse configs. The build directory is not special-cased:
 * its files can never be newer than itself. Editing another non-input file after building can still
 * report a stale build; it is a warning unless `--strict`.
 *
 * `sfnext push` uploads whatever is already in the build directory and never builds, so a stale
 * build silently ships old code.
 *
 * Deleted files and files reached through symlinks are not detected; running a tool that rewrites
 * project files after the build (e.g. typecheck or codegen) also reads as stale. Symlinks inside the
 * tree are not followed (the project and build roots themselves are resolved).
 * mtimes change on `git checkout` and are not preserved by some CI artifact/cache restores, so a
 * stale or fresh result is a heuristic, not proof.
 *
 * @returns The newest offending source file, or `undefined` when the build is current (or when
 *   either side cannot be read, so the check never blocks a push on its own failure).
 */
export function detectStaleBuild(projectDirectory: string, buildDirectory: string): StaleBuildResult | undefined {
    const build = newestFile(realRoot(buildDirectory), false, false);
    if (!build) return undefined;

    const root = realRoot(projectDirectory);
    const newestSource = newestFile(root, true);
    if (!newestSource || newestSource.mtimeMs <= build.mtimeMs) return undefined;

    return {
        sourceFile: path.relative(root, newestSource.file),
        sourceModified: new Date(newestSource.mtimeMs),
        buildModified: new Date(build.mtimeMs),
    };
}
