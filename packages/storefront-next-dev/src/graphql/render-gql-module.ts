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
 * The `gql.ts` module of an output tree: the `gql` placeholder (and its alias `graphql`) with one overload per inline
 * operation, keyed by the exact literal text. The build replaces each call with the import of the generated document,
 * so the typed overload and the replacement agree.
 */
import { compareText } from './compare-text';

/** One inline operation of a tree. */
export interface InlineOverload {
    /** Name of the operation's module file, without extension. */
    file: string;
    /** Name of the document constant exported by that module. */
    document: string;
    /** Exact literal text of the call. */
    text: string;
}

/**
 * @param header - The generated-file header.
 * @param inline - The inline operations of the tree; rendered in order of module file.
 * @returns The module text.
 */
export function renderGqlModule(header: string, inline: readonly InlineOverload[]): string {
    const sorted = [...inline].sort((a, b) => compareText(a.file, b.file));
    return `${header}${sorted
        .map((o) => `import type { ${o.document} } from ${JSON.stringify(`./${o.file}`)};\n`)
        .join('')}${sorted.length ? '\n' : ''}${sorted
        .map((o) => `export function gql(source: ${JSON.stringify(o.text)}): typeof ${o.document};\n`)
        .join('')}/**
 * Typed entry point for inline operations. The build replaces each call with the generated document, so this body only
 * runs when a file was not processed. A text that matches no overload does not type-check.
 */
export function gql(source: string): unknown {
    throw new Error(\`gql() was not replaced at build time: \${source.slice(0, 60)}\`);
}

/** Alias of {@link gql}; keeps its overloads. */
export const graphql: typeof gql = gql;
`;
}
