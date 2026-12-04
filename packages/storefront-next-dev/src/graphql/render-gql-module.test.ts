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
import { describe, expect, it } from 'vitest';
import { generatedHeader } from './generated-header';
import { renderGqlModule } from './render-gql-module';

const header = generatedHeader(2026);

describe('renderGqlModule', () => {
    it('is a throwing placeholder without inline operations', () => {
        const module = renderGqlModule(header, []);
        expect(module).toContain('Generated from the GraphQL operation documents');
        expect(module).not.toContain('import type');
        expect(module).not.toMatch(/export function gql\(source: "/);
        expect(module).toContain('export function gql(source: string): unknown {');
        expect(module).toContain('throw new Error(`gql() was not replaced at build time: ${source.slice(0, 60)}`);');
        expect(module).toContain('export const graphql: typeof gql = gql;');
    });

    it('declares one exact-text overload per operation, ordered by module file, importing only those documents', () => {
        const module = renderGqlModule(header, [
            { file: 'zed', document: 'ZedDocument', text: 'query Zed {\n  products(ids: []) { id }\n}' },
            { file: 'alpha', document: 'AlphaDocument', text: 'query alpha { product(id: "1") { id name } }' },
        ]);
        expect(module).toContain(
            'import type { AlphaDocument } from "./alpha";\nimport type { ZedDocument } from "./zed";\n\n'
        );
        expect(module).toContain(
            'export function gql(source: "query alpha { product(id: \\"1\\") { id name } }"): typeof AlphaDocument;\n' +
                'export function gql(source: "query Zed {\\n  products(ids: []) { id }\\n}"): typeof ZedDocument;\n'
        );
        expect(module.indexOf('typeof ZedDocument')).toBeLessThan(
            module.indexOf('export function gql(source: string)')
        );
    });

    it('orders module files by code unit, not by locale: an upper-case name comes before a lower-case one', () => {
        const module = renderGqlModule(header, [
            { file: 'a', document: 'ADocument', text: 'query a { id }' },
            { file: 'B', document: 'BDocument', text: 'query B { id }' },
        ]);
        expect(module).toContain('import type { BDocument } from "./B";\nimport type { ADocument } from "./a";');
    });
});
