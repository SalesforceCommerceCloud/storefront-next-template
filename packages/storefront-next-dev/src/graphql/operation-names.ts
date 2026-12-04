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
 * The export names of a generated operation. Both output trees use the names of GraphQL Code Generator
 * (`typescript-operations` and `typed-document-node` with their defaults), so a module of one tree can be swapped for
 * its counterpart in the other by changing the import path alone.
 */
import { convertFactory } from '@graphql-codegen/visitor-plugin-common';
import type { OperationTypeNode } from 'graphql';

const convertName = convertFactory({});

/** Export names of one operation; `result` and `variables` carry the operation type, as in Codegen. */
export interface OperationExportNames {
    /** The result type: `<Name>Query`, `<Name>Mutation` or `<Name>Subscription`. */
    result: string;
    /** The variables type: `<Name>QueryVariables`, and so on. */
    variables: string;
    /** The typed document constant: `<Name>Document`. */
    document: string;
    /** HTTP tree only: the `{ query }` request-body fragment, `<Name>Fetch`. */
    fetch: string;
    /** HTTP tree only: the persisted-operation ID, `<Name>Id`. */
    id: string;
    /** HTTP tree only: the `extensions.persistedQuery` request-body fragment, `<Name>Persisted`. */
    persisted: string;
}

/**
 * @param name - Operation name as written in the document.
 * @returns The name of its typed document constant, `<Name>Document`; it does not depend on the operation type.
 */
export const documentExportName = (name: string): string => convertName(name, { suffix: 'Document' });

/**
 * @param name - Operation name as written in the document.
 * @param kind - Operation type of the document.
 * @returns The names Codegen gives that operation: the whole name is pascal-cased with the suffix appended, split on `_`.
 */
export function operationExportNames(name: string, kind: OperationTypeNode): OperationExportNames {
    const type = kind.charAt(0).toUpperCase() + kind.slice(1);
    return {
        result: convertName(name, { suffix: type }),
        variables: convertName(name, { suffix: `${type}Variables` }),
        document: documentExportName(name),
        fetch: convertName(name, { suffix: 'Fetch' }),
        id: convertName(name, { suffix: 'Id' }),
        persisted: convertName(name, { suffix: 'Persisted' }),
    };
}
