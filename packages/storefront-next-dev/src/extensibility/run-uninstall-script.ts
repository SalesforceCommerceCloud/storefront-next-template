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

/**
 * Runs the deterministic uninstall script of a disabled extension. An extension names it in
 * `uninstallationInstructions`; a `.mjs` or `.js` file is run here, any other file (`.mdc`) is left to an agent.
 * The contract of the script is documented in `extension-config.d.ts`.
 */
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { logger } from '../logger';

type UninstallResult = { modified?: unknown; warnings?: unknown };

/** Whether `uninstallationInstructions` names a script this module runs, as opposed to agent instructions. */
export function isUninstallScript(instructionsPath: string | undefined): instructionsPath is string {
    return instructionsPath !== undefined && /\.(mjs|js)$/.test(instructionsPath);
}

/**
 * Resolve the script path from the registry and refuse anything that leaves the project root, lexically or
 * through a symlink: the registry is data shipped in a template, and its script is executed.
 */
function resolveScript(projectDirectory: string, scriptPath: string): string {
    const root = fs.realpathSync(projectDirectory);
    const resolved = path.resolve(root, scriptPath);
    if (path.isAbsolute(scriptPath) || !resolved.startsWith(root + path.sep)) {
        throw new Error(`Uninstall script "${scriptPath}" is outside the project directory`);
    }
    if (!fs.existsSync(resolved)) {
        throw new Error(`Uninstall script "${scriptPath}" does not exist in ${projectDirectory}`);
    }
    const real = fs.realpathSync(resolved);
    if (!real.startsWith(root + path.sep)) {
        throw new Error(`Uninstall script "${scriptPath}" resolves outside the project directory`);
    }
    return real;
}

/**
 * Run an extension's uninstall script against a project (contract: `extension-config.d.ts`). Warnings are logged.
 *
 * @param projectDirectory - Project root; the script path is resolved inside it
 * @param scriptPath - `uninstallationInstructions` of the registry entry, relative to the project root
 * @param strict - Passed to the script: fail instead of warn when one of its rules matches nothing
 * @returns The files the script edited, as paths below `projectDirectory` as given (a script may report them
 *   below the real path of a symlinked directory), so the caller can format them
 * @throws When the script is missing, outside the project, malformed, or throws
 */
export async function runUninstallScript(
    projectDirectory: string,
    scriptPath: string,
    strict: boolean
): Promise<string[]> {
    const file = resolveScript(projectDirectory, scriptPath);
    const mod = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as {
        default?: (options: {
            projectDirectory: string;
            strict: boolean;
        }) => UninstallResult | Promise<UninstallResult>;
    };
    if (typeof mod.default !== 'function') {
        throw new Error(`Uninstall script "${scriptPath}" must export a default function`);
    }
    const result = await mod.default({ projectDirectory, strict });
    const { modified, warnings } = result ?? {};
    if (!Array.isArray(modified) || !Array.isArray(warnings)) {
        throw new Error(`Uninstall script "${scriptPath}" must return { modified: string[], warnings: string[] }`);
    }
    for (const warning of warnings) {
        logger.warn(`${scriptPath}: ${String(warning)}`);
    }
    // A script resolves the project to its real path, so what it reports may not sit below `projectDirectory` as
    // given (e.g. /tmp is a symlink on macOS). Callers pass these paths on relative to `projectDirectory`.
    const realRoot = fs.realpathSync(projectDirectory);
    return modified.map(String).map((filePath) => {
        const relative = path.relative(realRoot, filePath);
        return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
            ? filePath
            : path.join(projectDirectory, relative);
    });
}
