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
import { createHash } from 'node:crypto';
import { print, type DocumentNode } from 'graphql';

/** A client operation as listed in the manifest. */
export interface ManifestEntry {
    id: string;
    name: string;
    document: string;
}

/**
 * Hashes the exact UTF-8 bytes of the text, without parsing or normalization.
 * @returns Lowercase hexadecimal SHA-256 digest; whitespace differences change the ID.
 */
export const operationId = (text: string): string => createHash('sha256').update(text).digest('hex');

/**
 * Prints an assembled document and hashes that exact text.
 * @param name - Operation name carried into the result.
 * @param document - Operation AST including the fragments it needs.
 * @returns The ID, the name and the printed document the ID was derived from.
 */
export function identifyOperation(name: string, document: DocumentNode): ManifestEntry {
    const text = print(document);
    return { id: operationId(text), name, document: text };
}

/** Renders the manifest as an ID-sorted JSON array with a trailing newline. */
export function renderManifest(entries: readonly ManifestEntry[]): string {
    const sorted = [...entries].sort((a, b) => a.id.localeCompare(b.id));
    return `${JSON.stringify(
        sorted.map(({ id, name, document }) => ({ id, document, name })),
        null,
        4
    )}\n`;
}
