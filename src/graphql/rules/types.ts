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

/**
 * A budget for the schema introspection of an operation: the selections below `__schema` and `__type`, fragments
 * included. A limit left out is not enforced.
 */
export interface IntrospectionLimitsOptions {
    /** Maximum nesting depth of an introspection selection, counted from and including its `__schema` or `__type` field. */
    maxDepth?: Limit;
    /** Maximum total number of fields selected by the introspection of an operation, the `__schema` and `__type` fields included. */
    maxFieldCount?: Limit;
    /** Maximum number of `__schema` and `__type` selections in an operation, aliased copies included. */
    maxRootCount?: Limit;
}

/** Limits on the size of an operation. A limit left out is not enforced. */
export interface OperationLimitsOptions {
    /** Maximum @defer uses, counted per spread even when conditional. */
    maxDeferCount?: Limit;
    /** Maximum @stream uses, counted per spread even when conditional. */
    maxStreamCount?: Limit;
    /** Maximum field nesting depth of an operation, fragments included. */
    maxDepth?: Limit;
    /** Maximum number of aliased fields in an operation, fragments included. */
    maxAliasCount?: Limit;
    /** Maximum total number of selected fields in an operation. A fragment counts once per spread. */
    maxFieldCount?: Limit;
}

export interface LimitsOptions {
    /** Limits on every operation. Without `introspection`, they apply to `__schema` and `__type` selections too. */
    operation?: OperationLimitsOptions;
    /**
     * A budget of their own for `__schema` and `__type`. Nested fields and depth count only against this
     * budget. Each root still counts as one field, one level and, when aliased, one alias under `operation`.
     * The operation's @defer and @stream limits include directives inside these roots.
     */
    introspection?: IntrospectionLimitsOptions;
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
