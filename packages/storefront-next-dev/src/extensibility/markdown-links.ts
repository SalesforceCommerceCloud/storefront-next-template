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
 * Keeps relative markdown links valid when files move: `sfnext` moves an extension's files out of its folder (see
 * `extension-files.ts`), and the links in them, and the links to them, are written for the place the files have before
 * the move.
 *
 * Handled: inline links and images `[text](target "title")` and reference definitions `[ref]: target`, outside fenced
 * code blocks; a footnote definition `[^1]:` is not one. A target with a scheme, an absolute path, a fragment only, a
 * `%` escape or a parenthesis is left alone.
 */
import fs from 'fs';
import path from 'path';

const INLINE_LINK = /(\]\()(<?)([^()\s<>]+)(?=[\s>)])/g;
const REFERENCE_DEFINITION = /^(\s{0,3}\[(?!\^)[^\]]+\]:\s*<?)([^\s<>]+)/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git']);
const MARKDOWN_FILE = /\.(md|mdc)$/;

/** Identifies a path regardless of the case Windows ignores. */
export const pathKey = (target: string): string =>
    process.platform === 'win32' ? path.resolve(target).toLowerCase() : path.resolve(target);

/** `moved` maps `pathKey(old absolute path)` to the new absolute path. */
export type MovedFiles = Map<string, string>;

function relocateTarget(target: string, fromDirectory: string, toDirectory: string, moved: MovedFiles): string {
    const suffixAt = target.search(/[#?]/);
    const pathPart = suffixAt === -1 ? target : target.slice(0, suffixAt);
    const suffix = suffixAt === -1 ? '' : target.slice(suffixAt);
    if (pathPart === '' || /^(?:[a-z][a-z0-9+.-]*:|\/|\\)/i.test(pathPart) || pathPart.includes('%')) return target;

    const resolved = path.resolve(fromDirectory, pathPart);
    const movedTo = moved.get(pathKey(resolved));
    // A file that stays where it is keeps every link that does not lead to a moved file exactly as written.
    if (movedTo === undefined && path.resolve(fromDirectory) === path.resolve(toDirectory)) return target;
    const destination = movedTo ?? resolved;
    const relative = path.relative(toDirectory, destination).split(path.sep).join('/');
    if (relative === path.posix.normalize(pathPart)) return target;
    // The directory the file is read from now: `./`, whatever the link said before.
    if (relative === '') return /^\.\/?$/.test(pathPart) ? target : `./${suffix}`;
    return `${/^\.\.(\/|$)/.test(relative) ? '' : './'}${relative}${suffix}`;
}

/**
 * Rewrite the relative links of `content`, which is read from `fromDirectory` and will be read from `toDirectory`, so
 * they still reach the same files, a file in `moved` at its new place. With the same directory twice, only the links to
 * a moved file change.
 */
export function relocateLinks(content: string, fromDirectory: string, toDirectory: string, moved: MovedFiles): string {
    let fence: string | undefined;
    return content
        .split('\n')
        .map((line) => {
            const marker = FENCE.exec(line)?.[1];
            if (fence === undefined && marker) {
                fence = marker;
                return line;
            }
            if (fence !== undefined) {
                if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
                return line;
            }
            const relocate = (target: string) => relocateTarget(target, fromDirectory, toDirectory, moved);
            const definition = REFERENCE_DEFINITION.exec(line);
            if (definition) return line.replace(REFERENCE_DEFINITION, (_, head, target) => head + relocate(target));
            return line.replace(INLINE_LINK, (_, head, bracket, target) => head + bracket + relocate(target));
        })
        .join('\n');
}

/** The markdown files below `directory`, symlinks and `node_modules` left out. */
export function findMarkdownFiles(directory: string): string[] {
    const found: string[] = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            if (!SKIPPED_DIRECTORIES.has(entry.name)) found.push(...findMarkdownFiles(full));
        } else if (entry.isFile() && MARKDOWN_FILE.test(entry.name)) {
            found.push(full);
        }
    }
    return found;
}

/** Rewrite the file in place and report whether it changed. */
export function relocateLinksInFile(
    file: string,
    fromDirectory: string,
    toDirectory: string,
    moved: MovedFiles
): boolean {
    const content = fs.readFileSync(file, 'utf8');
    const rewritten = relocateLinks(content, fromDirectory, toDirectory, moved);
    if (rewritten === content) return false;
    fs.writeFileSync(file, rewritten);
    return true;
}
