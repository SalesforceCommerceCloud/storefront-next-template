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
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isGeneratedModule } from './generated-header';

/** Whether two paths are one file, which is how a case-insensitive file system treats `getCart.ts` and `GetCart.ts`. */
function isSameFile(a: string, b: string): boolean {
    const left = statSync(a, { bigint: true });
    const right = statSync(b, { bigint: true });
    return left.dev === right.dev && left.ino === right.ino;
}

/**
 * Deletes the generated modules in a directory that no longer have a producing operation. Only `.ts` files that start
 * with the generated-file header are candidates, so hand-written files next to them stay.
 *
 * A candidate that is the same file as a current module under a name that differs only in case is no stale module:
 * the generator just wrote it under the new name and a case-insensitive file system kept the old spelling. It is
 * renamed to the current spelling.
 * @param directory - Absolute output directory; must exist unless `dryRun` is set (a missing directory holds nothing).
 * @param current - File names (`<Name>.ts`, `index.ts`, `gql.ts`) the generator produces now.
 * @param options.dryRun - Only report the files that would be deleted; nothing is deleted or renamed.
 * @returns The absolute paths deleted (or, with `dryRun`, that would be).
 */
export function pruneGeneratedModules(
    directory: string,
    current: ReadonlySet<string>,
    options: { dryRun?: boolean } = {}
): string[] {
    const removed: string[] = [];
    if (options.dryRun && !existsSync(directory)) return removed;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const file = join(directory, entry.name);
        if (
            !entry.isFile() ||
            current.has(entry.name) ||
            !entry.name.endsWith('.ts') ||
            !isGeneratedModule(readFileSync(file, 'utf8'))
        ) {
            continue;
        }
        const spelling = [...current].find(
            (name) =>
                name.toLowerCase() === entry.name.toLowerCase() &&
                statSync(join(directory, name), { throwIfNoEntry: false }) !== undefined &&
                isSameFile(file, join(directory, name))
        );
        if (spelling) {
            if (options.dryRun) continue;
            // Through a temporary name, because a rename onto a name that is the same file does nothing.
            const temporary = `${file}.${process.pid}.tmp`;
            renameSync(file, temporary);
            renameSync(temporary, join(directory, spelling));
            rmSync(temporary, { force: true });
            continue;
        }
        if (!options.dryRun) rmSync(file);
        removed.push(file);
    }
    return removed;
}
