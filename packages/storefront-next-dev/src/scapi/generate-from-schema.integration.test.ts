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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { generateFromSchema } from './generate-types';

it('generates CCT authorization metadata from a customer schema', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfnext-scapi-schema-'));
    try {
        const schema = join(dir, 'products.yaml');
        writeFileSync(
            schema,
            `openapi: 3.0.3
info:
  title: Products
  version: 1.0.0
paths:
  /products:
    get:
      operationId: getProducts
      security:
        - ShopperToken: []
        - ShopperClientContextToken: []
      responses:
        '200':
          description: Products
components:
  securitySchemes:
    ShopperToken:
      type: http
      scheme: bearer
    ShopperClientContextToken:
      type: http
      scheme: bearer
`
        );
        const { operationsFile } = await generateFromSchema(schema, dir, 'products');
        expect(readFileSync(operationsFile, 'utf8')).toContain('a: [["ShopperToken"],["ShopperClientContextToken"]]');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
