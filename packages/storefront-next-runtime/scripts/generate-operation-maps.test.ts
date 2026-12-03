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

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

describe('generate-operation-maps authorization policy', () => {
    const tempDirs: string[] = [];

    afterEach(() => {
        tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
    });

    const writeSpec = (contents: string): string => {
        const dir = mkdtempSync(join(tmpdir(), 'sfnext-operation-policy-'));
        const specPath = join(dir, 'spec.yaml');
        tempDirs.push(dir);
        writeFileSync(specPath, contents, 'utf8');
        return specPath;
    };

    it('preserves declared, inherited, missing, and anonymous security alternatives', async () => {
        const generator = await import('./generate-operation-maps');
        const extractOperationSecurityPolicies = Reflect.get(generator, 'extractOperationSecurityPolicies');

        expect(extractOperationSecurityPolicies).toBeTypeOf('function');

        const declaredSpec = writeSpec(`
openapi: 3.0.3
info:
  title: Security fixture
  version: 1.0.0
security:
  - ShopperToken: []
paths:
  /inherited:
    get:
      operationId: inheritedOperation
      responses: {}
  /page:
    get:
      operationId: getPage
      security:
        - ShopperToken: []
        - ShopperClientContextToken: []
      responses: {}
  /customer:
    get:
      operationId: getCustomer
      security:
        - RegisteredShopperToken: []
      responses: {}
  /anonymous:
    get:
      operationId: explicitAnonymous
      security: []
      responses: {}
  /optional:
    get:
      operationId: optionalAuthentication
      security:
        - {}
        - ShopperToken: []
      responses: {}
`);

        expect(extractOperationSecurityPolicies(declaredSpec)).toEqual({
            inheritedOperation: [['ShopperToken']],
            getPage: [['ShopperToken'], ['ShopperClientContextToken']],
            getCustomer: [['RegisteredShopperToken']],
            explicitAnonymous: [],
            optionalAuthentication: [[], ['ShopperToken']],
        });

        const missingSpec = writeSpec(`
openapi: 3.0.3
info:
  title: Missing security fixture
  version: 1.0.0
paths:
  /missing:
    get:
      operationId: missingSecurity
      responses: {}
`);

        expect(extractOperationSecurityPolicies(missingSpec)).toEqual({
            missingSecurity: null,
        });
    });

    it('rejects a parsed OpenAPI document that is not an object', async () => {
        const { extractOperationSecurityPolicies } = await import('./generate-operation-maps');
        const invalidSpec = writeSpec(`
- not
- an-openapi-document
`);

        expect(() => extractOperationSecurityPolicies(invalidSpec)).toThrow('OpenAPI document must be an object');
    });

    it('rejects a parsed Redocly config whose apis value is not an object', async () => {
        const { readSpecPathsByGeneratedFile } = await import('./generate-operation-maps');
        const invalidConfig = writeSpec(`
apis: []
`);

        expect(() => readSpecPathsByGeneratedFile(invalidConfig, dirname(invalidConfig))).toThrow(
            'Redocly config apis must be an object'
        );
    });

    it('rejects a parsed Redocly API entry that is not an object', async () => {
        const { readSpecPathsByGeneratedFile } = await import('./generate-operation-maps');
        const invalidConfig = writeSpec(`
apis:
  invalid: not-an-api-entry
`);

        expect(() => readSpecPathsByGeneratedFile(invalidConfig, dirname(invalidConfig))).toThrow(
            'Redocly API entry invalid must be an object'
        );
    });
});
