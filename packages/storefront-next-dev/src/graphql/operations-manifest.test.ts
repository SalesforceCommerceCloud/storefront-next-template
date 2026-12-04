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
import { parse } from 'graphql';
import { describe, expect, it } from 'vitest';
import { identifyOperation, operationId, renderManifest } from './operations-manifest';

describe('operations manifest', () => {
    it('hashes the exact text', () => {
        expect(operationId('query A { a }')).toBe(createHash('sha256').update('query A { a }').digest('hex'));
        expect(operationId('query A { a }')).not.toBe(operationId('query A {a}'));
    });

    it('identifies an operation by the printed document', () => {
        const entry = identifyOperation('A', parse('query A   { a }'));
        expect(entry.document).toBe('query A {\n  a\n}');
        expect(entry.id).toBe(operationId(entry.document));
        expect(entry.name).toBe('A');
    });

    it('renders an ID-sorted JSON array with a trailing newline', () => {
        const text = renderManifest([
            { id: 'b', name: 'B', document: 'query B { b }' },
            { id: 'a', name: 'A', document: 'query A { a }' },
        ]);
        expect(text.endsWith('\n')).toBe(true);
        expect(JSON.parse(text)).toEqual([
            { id: 'a', document: 'query A { a }', name: 'A' },
            { id: 'b', document: 'query B { b }', name: 'B' },
        ]);
    });

    it('renders an empty array without operations', () => {
        expect(renderManifest([])).toBe('[]\n');
    });
});
