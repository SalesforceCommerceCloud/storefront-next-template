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
/** The options of the validation rules in this folder. */
import type { OperationDefinitionNode, ValidationContext } from 'graphql';

/**
 * A fixed limit, or a function that returns the limit of one operation of the document, `undefined` for none. The
 * result must be a non-negative integer, or `Infinity` or `undefined` for no limit, otherwise validation throws a
 * `RangeError`.
 *
 * Validation results are cached per document, so the function may only depend on the operation and the document. The
 * caller, the session and the variables are not available to a rule.
 */
export type Limit = number | ((operation: OperationDefinitionNode, context: ValidationContext) => number | undefined);

export interface LimitsOptions {
    /** Maximum field nesting depth of an operation, fragments included. */
    maxDepth?: Limit;
    /** Maximum number of aliased fields in an operation, fragments included. */
    maxAliasCount?: Limit;
    /** Maximum total number of selected fields in an operation. A fragment counts once per spread. */
    maxFieldCount?: Limit;
}

export interface MutationRulesOptions {
    /**
     * Mutation fields that must be the only root field of their operation, as `Mutation.<field>` coordinates. Use it
     * for fields that replace the session, so no sibling field runs against a session that is being replaced.
     */
    exclusive?: readonly string[];
    /** Allow `@defer` and `@stream` in mutations. Default `false`. Queries are never affected. */
    allowIncremental?: boolean;
}
