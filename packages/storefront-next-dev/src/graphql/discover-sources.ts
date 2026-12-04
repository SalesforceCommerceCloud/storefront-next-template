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
import { readdirSync, readFileSync, type Dirent } from 'node:fs';
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { analyzeCalls, mayUsePlaceholders, moduleAddresses, type ModuleAddresses } from './analyze-calls';
import { compareText } from './compare-text';
import type { OperationSource } from './analyze-operation-sources';

/** File extensions that hold operation documents. */
export const OPERATION_DOCUMENT_EXTENSIONS = ['.graphql', '.gql'] as const;

/** Whether the file name is an operation document. */
export const isOperationDocument = (file: string): boolean =>
    OPERATION_DOCUMENT_EXTENSIONS.some((extension) => file.endsWith(extension));

/** Whether the file name is a TypeScript module that can hold inline operations (declaration files cannot). */
export const isInlineCandidate = (file: string): boolean => /\.tsx?$/.test(file) && !file.endsWith('.d.ts');

/** True when `file` is `directory` itself or lies inside it. */
export function isInside(directory: string, file: string): boolean {
    const path = relative(directory, file);
    return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
}

/**
 * Builds the predicate for the `exclude` option: a file is excluded when the project-relative POSIX path of the file
 * or of one of its parent directories matches a glob (`*`, `**`, `?`, `{a,b}`; a plain path matches itself).
 */
export function createExcludeMatcher(
    projectDirectory: string,
    patterns: readonly string[] = []
): (file: string) => boolean {
    const root = resolve(projectDirectory);
    return (file) => {
        if (!patterns.length) return false;
        const parts = relative(root, resolve(file)).split(sep);
        return parts.some((_part, index) => {
            const path = parts.slice(0, index + 1).join('/');
            return patterns.some((pattern) => posix.matchesGlob(path, pattern.replace(/^\.\//, '')));
        });
    };
}

/**
 * Reads the operation sources below a source directory: the `.graphql` / `.gql` files and, when `graphqlModule` is
 * given, the inline `gql('…')` calls in `.ts` / `.tsx` files. Each inline source carries the `graphqlModule` it was
 * imported from, which selects the output tree it belongs to. Skips `node_modules`, declaration files and the excluded
 * paths (the schema and the generated output). A schema definition file elsewhere in the tree is read as an operation
 * document and rejected by the analysis, so keep it in an excluded path. A TypeScript file is parsed only if it
 * imports one of the `graphqlModule`s.
 * @param projectDirectory - Project root.
 * @param options.sourceDirectory - Directory to scan, relative to the root; a missing directory yields no sources.
 * @param options.excluded - Absolute files or directories to skip.
 * @param options.isExcluded - Further paths to skip, for example from `createExcludeMatcher`.
 * @param options.graphqlModule - Import specifier (or `./`-prefixed project-relative address) of a generated `gql`
 * module, or several; omitted, inline operations are not discovered. A call whose import several of them match is
 * reported once, with the first.
 * @returns Sources ordered by project-relative POSIX path (the calls of one file in source order); inline sources
 * carry the 1-based `line` on which the literal opens and the `module` they were imported from.
 * @throws {Error} Prefixed with `file:line:col` when a TypeScript file does not parse or a placeholder call is invalid.
 */
export function discoverSources(
    projectDirectory: string,
    options: {
        sourceDirectory: string;
        excluded?: readonly string[];
        isExcluded?: (file: string) => boolean;
        graphqlModule?: ModuleAddresses;
    }
): OperationSource[] {
    const root = resolve(projectDirectory, options.sourceDirectory);
    const excluded = (options.excluded ?? []).map((path) => resolve(path));
    const modules = moduleAddresses(options.graphqlModule);
    let entries: Dirent[];
    try {
        entries = readdirSync(root, { recursive: true, withFileTypes: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
    }
    return entries
        .filter(
            (entry) =>
                entry.isFile() &&
                (isOperationDocument(entry.name) || (modules.length > 0 && isInlineCandidate(entry.name)))
        )
        .map((entry) => join(entry.parentPath, entry.name))
        .filter((file) => !relative(root, file).split(sep).includes('node_modules'))
        .filter((file) => !excluded.some((path) => file === path || isInside(path, file)))
        .filter((file) => !options.isExcluded?.(file))
        .flatMap((file): OperationSource[] => {
            const project = relative(resolve(projectDirectory), file).split(sep).join('/');
            const text = readFileSync(file, 'utf8');
            if (isOperationDocument(file)) return [{ file: project, text }];
            return modules
                .filter((module) => mayUsePlaceholders(text, project, module))
                .flatMap((module) =>
                    analyzeCalls(text, project, module).map((call) => ({
                        position: call.node.start as number,
                        source: { file: project, text: call.text, line: call.textLine, inline: true, module },
                    }))
                )
                .filter(({ position }, index, all) => all.findIndex((call) => call.position === position) === index)
                .sort((a, b) => a.position - b.position)
                .map(({ source }) => source);
        })
        .sort((a, b) => compareText(a.file, b.file));
}
