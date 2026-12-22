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
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** A directory `vercel deploy --prebuilt` can run in, plus its cleanup. */
export interface StagedDeploy {
    directory: string;
    cleanup: () => void;
}

function gitRoot(directory: string): string | undefined {
    const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: directory, encoding: 'utf8' });
    return result.status === 0 ? fs.realpathSync.native(result.stdout.trim()) : undefined;
}

/** Repository-root-relative files referenced by the `filePathMap` of every function in the build output. */
function functionFiles(outputDirectory: string): string[] {
    const functionsDirectory = path.join(outputDirectory, 'functions');
    if (!fs.existsSync(functionsDirectory)) {
        return [];
    }
    const files = new Set<string>();
    for (const entry of fs.readdirSync(functionsDirectory, { recursive: true, encoding: 'utf8' })) {
        if (path.basename(entry) !== '.vc-config.json') {
            continue;
        }
        const config = JSON.parse(fs.readFileSync(path.join(functionsDirectory, entry), 'utf8'));
        for (const file of Object.values<string>(config.filePathMap ?? {})) {
            files.add(file);
        }
    }
    return [...files];
}

/**
 * When the project is a subdirectory of a git repository (a monorepo checkout), Vercel records function
 * files relative to the repository root, and `vercel deploy --prebuilt` cannot find them from the project
 * directory. Copy exactly those files, the build output and the project link into a temporary directory
 * outside any repository so the deploy can run there.
 *
 * @returns The staged directory, or `undefined` when the project is its own repository root (no staging needed)
 * @throws When a file referenced by the build output does not exist
 */
export function stageMonorepoDeploy(projectDirectory: string): StagedDeploy | undefined {
    // `.native` expands Windows 8.3 aliases (`RUNNER~1`) so the path compares equal to the long form git reports.
    const project = fs.realpathSync.native(projectDirectory);
    const root = gitRoot(project);
    if (!root || root === project) {
        return undefined;
    }

    const outputDirectory = path.join(project, '.vercel', 'output');
    const files = functionFiles(outputDirectory);
    if (files.length === 0) {
        return undefined;
    }

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sfnext-vercel-'));
    const cleanup = () => fs.rmSync(directory, { recursive: true, force: true });
    try {
        for (const file of files) {
            const source = path.join(root, file);
            if (!fs.existsSync(source) && !fs.lstatSync(source, { throwIfNoEntry: false })) {
                throw new Error(`The build output references ${file}, which does not exist. Run the build again.`);
            }
            fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
            // pnpm entries can be symlinks to directories: keep them as symlinks, as the deploy expects.
            fs.cpSync(source, path.join(directory, file), { recursive: true, verbatimSymlinks: true });
        }
        fs.cpSync(outputDirectory, path.join(directory, '.vercel', 'output'), {
            recursive: true,
            verbatimSymlinks: true,
        });
        fs.copyFileSync(path.join(project, '.vercel', 'project.json'), path.join(directory, '.vercel', 'project.json'));
    } catch (error) {
        cleanup();
        throw error;
    }
    return { directory, cleanup };
}
