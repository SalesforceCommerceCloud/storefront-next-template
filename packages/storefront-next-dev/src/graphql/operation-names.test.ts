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
import { operationExportNames } from './operation-names';

describe('operationExportNames', () => {
    it('names a query like GraphQL Code Generator does', () => {
        expect(operationExportNames('ProductPage', 'query')).toEqual({
            result: 'ProductPageQuery',
            variables: 'ProductPageQueryVariables',
            document: 'ProductPageDocument',
            fetch: 'ProductPageFetch',
            id: 'ProductPageId',
            persisted: 'ProductPagePersisted',
        });
    });

    it('names a mutation and a subscription with their operation type', () => {
        expect(operationExportNames('AddItem', 'mutation').result).toBe('AddItemMutation');
        expect(operationExportNames('AddItem', 'mutation').variables).toBe('AddItemMutationVariables');
        expect(operationExportNames('Changed', 'subscription').result).toBe('ChangedSubscription');
    });

    it('pascal-cases the whole name, so a lowercase operation name still exports PascalCase', () => {
        expect(operationExportNames('productPage', 'query')).toEqual({
            result: 'ProductPageQuery',
            variables: 'ProductPageQueryVariables',
            document: 'ProductPageDocument',
            fetch: 'ProductPageFetch',
            id: 'ProductPageId',
            persisted: 'ProductPagePersisted',
        });
    });

    it('keeps the underscore as a word boundary the way Codegen does', () => {
        expect(operationExportNames('get_product_v2', 'query').document).toBe('Get_Product_V2Document');
    });
});
