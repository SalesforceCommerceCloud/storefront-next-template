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
 * Codegen document loader for inline operations. Codegen's own extraction reads only template literals, so it skips
 * `gql('…')` with a plain string; this loader finds those calls with the same analysis the Vite transform uses, so the
 * operations Codegen generates are the calls the build replaces. Use it as a pointer loader in the Codegen `documents`
 * option, next to the globs for `.graphql` files: `inlineOperations({ graphqlModule })` builds that entry typed, a string
 * specifier of this module as `loader` works in configs that are not TypeScript.
 *
 * The pointer is the key of that entry. Codegen's watch mode reruns only for files that match a `documents` key, so the
 * key is a glob of the files to scan (`src/**\/*.{ts,tsx}`); the loader scans the directory in front of its first glob
 * character. A plain directory works as a pointer too, but then watch mode does not see changes to inline calls.
 *
 * Options (set beside `loader` on the pointer):
 * - `graphqlModule` (required): import specifier of the generated `gql` module as written in source, or a
 *   `./`-prefixed project-relative address; a list names every spelling in use; see `GraphqlOperationsOptions`.
 * - `exclude` (optional): globs, relative to the project root, of files and directories that are not scanned.
 * - `cwd` (set by Codegen): project root; defaults to the process working directory.
 */
import type { Types } from '@graphql-codegen/plugin-helpers';
import { parse, type DocumentNode } from 'graphql';
import { relative, resolve } from 'node:path';
import { moduleAddresses, type ModuleAddresses } from './analyze-calls';
import { createExcludeMatcher, discoverSources } from './discover-sources';

/** A document in the shape Codegen's loaders return. */
export interface GraphqlInlineOperationSource {
    /** Absolute path and the 1-based line the literal opens on, as `file:line`; Codegen's own file documents are absolute too. */
    location: string;
    /** The literal's text. */
    rawSDL: string;
    /** The parsed text, without source locations. */
    document: DocumentNode;
}

/** The directory in front of the first path segment with a glob character (`*?[]{}`); `.` when there is none. */
function staticPrefix(pointer: string): string {
    const segments = pointer.split('/');
    const globAt = segments.findIndex((segment) => /[*?[\]{}]/.test(segment));
    return globAt === -1 ? pointer : segments.slice(0, globAt).join('/') || '.';
}

/**
 * Reads the inline `gql('…')` / `graphql('…')` operations below a directory.
 * @param pointer - Directory to scan, or a glob whose leading directory is scanned, relative to the project root or
 * absolute; a missing directory yields nothing.
 * @param options.graphqlModule - Import specifier(s) of the generated `gql` module; required.
 * @param options.exclude - Globs of files and directories to skip.
 * @param options.cwd - Project root; defaults to the process working directory.
 * @returns One source per call, in file order.
 * @throws {Error} When `graphqlModule` is missing, a file does not parse, or a call is not one static string. The
 * message starts with `file:line:col`.
 */
export function loadInlineOperations(
    pointer: string,
    options: { graphqlModule?: ModuleAddresses; exclude?: readonly string[]; cwd?: string }
): GraphqlInlineOperationSource[] {
    const { graphqlModule, exclude } = options;
    if (moduleAddresses(graphqlModule).length === 0)
        throw new Error('The inline operation loader needs the graphqlModule option');
    const root = resolve(options.cwd ?? process.cwd());
    return discoverSources(root, {
        sourceDirectory: relative(root, resolve(root, staticPrefix(pointer))),
        isExcluded: createExcludeMatcher(root, exclude),
        graphqlModule,
    })
        .filter((source) => source.inline)
        .map((source) => ({
            location: `${resolve(root, source.file)}:${source.line}`,
            rawSDL: source.text,
            document: parse(source.text, { noLocation: true }),
        }));
}

/**
 * The `documents` entry that loads the inline operations below a directory. The entry's key is the glob
 * `<directory>/**\/*.{ts,tsx}`, which is what lets Codegen's watch mode rerun when an inline call changes. Codegen's type
 * for a loader entry admits neither a function nor the loader's own options, so this builds the entry once, typed.
 * @param options.graphqlModule - Import specifier(s) of the generated `gql` module; required.
 * @param options.exclude - Globs of files and directories to skip.
 * @param options.directory - Directory to scan, relative to the project root; default `src`.
 * @returns An entry for the Codegen `documents` array.
 */
export function inlineOperations(options: {
    graphqlModule: ModuleAddresses;
    exclude?: readonly string[];
    directory?: string;
}): Types.OperationDocument {
    const { directory = 'src', ...loaderOptions } = options;
    return {
        [`${directory}/**/*.{ts,tsx}`]: { loader: loadInlineOperations, ...loaderOptions },
    } as unknown as Types.OperationDocument;
}

export default loadInlineOperations;
