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
 * The exceptions file: a JSON list of breaking schema changes the build found, which a person approves one by one.
 * The file exists only between the build that finds the changes and the build that accepts them.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { SchemaException } from './schema-diff';
import { writeFileIfChanged } from './write-if-changed';

function isException(value: unknown): value is SchemaException {
    if (typeof value !== 'object' || value === null) return false;
    const entry = value as Record<string, unknown>;
    return (
        typeof entry.type === 'string' &&
        typeof entry.path === 'string' &&
        typeof entry.message === 'string' &&
        typeof entry.approved === 'boolean' &&
        (entry.reason === undefined || typeof entry.reason === 'string')
    );
}

/**
 * Reads the exceptions file.
 * @param file - Absolute path of the file.
 * @returns The exceptions; empty when the file does not exist.
 * @throws {Error} When the file is not valid JSON or not a list of exceptions. The message starts with the path.
 */
export function readExceptions(file: string): SchemaException[] {
    if (!existsSync(file)) return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        throw new Error(`${file}: not valid JSON`);
    }
    if (!Array.isArray(parsed) || !parsed.every(isException))
        throw new Error(`${file}: expected a list of { type, path, message, approved }`);
    return parsed;
}

/**
 * Writes the exceptions file unless it already has this content, or removes it when the list is empty so nothing is left behind.
 * @param file - Absolute path of the file.
 * @param exceptions - The exceptions to keep.
 */
export function writeExceptions(file: string, exceptions: readonly SchemaException[]): void {
    if (exceptions.length === 0) {
        rmSync(file, { force: true });
        return;
    }
    writeFileIfChanged(file, `${JSON.stringify(exceptions, null, 2)}\n`);
}

/**
 * Marks exceptions as approved.
 * @param exceptions - The exceptions read from the file.
 * @param options.all - Approve every exception.
 * @param options.paths - Approve the exceptions on these schema coordinates, for example `Query.legacy`.
 * @param options.reason - Recorded on each approved exception; an earlier reason stays when none is given.
 * @returns A new list; the input is not changed.
 * @throws {Error} When nothing is selected or a path matches no exception.
 */
export function approveExceptions(
    exceptions: readonly SchemaException[],
    options: { all?: boolean; paths?: readonly string[]; reason?: string }
): SchemaException[] {
    const { all = false, paths = [], reason } = options;
    if (!all && paths.length === 0) throw new Error('Select the changes to approve: all, or one or more paths.');
    const unknown = paths.find((path) => !exceptions.some((exception) => exception.path === path));
    if (unknown !== undefined) throw new Error(`No pending breaking change on ${unknown}`);
    return exceptions.map((exception) => {
        if (!all && !paths.includes(exception.path)) return exception;
        const approved: SchemaException = { ...exception, approved: true };
        if (reason !== undefined) approved.reason = reason;
        return approved;
    });
}
