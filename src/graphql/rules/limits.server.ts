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
 * Validation rule that bounds the size of an operation: field nesting depth, number of aliased fields and number of
 * selected fields. Every limit is optional and only the ones given are enforced. A limit is a number, or a function that
 * picks the number for each operation of the document. The inner selection of `__schema` and `__type` is exempt, so the
 * standard introspection query passes. Pass the rule to `createGraphqlServer({ rules })`.
 */
import {
    GraphQLError,
    Kind,
    type OperationDefinitionNode,
    type SelectionSetNode,
    type ValidationContext,
    type ValidationRule,
} from 'graphql';
import type { Limit, LimitsOptions } from './types';

/** Introspection entry points. The standard introspection query is deeper than any storefront limit. */
const INTROSPECTION_ROOTS: ReadonlySet<string> = new Set(['__schema', '__type']);

interface Measure {
    depth: number;
    aliases: number;
    fields: number;
}

/** `value` if it is `undefined`, `Infinity` or a non-negative integer, otherwise a `RangeError` that says `expected`. */
function checked(name: keyof LimitsOptions, value: number | undefined, expected: string): number | undefined {
    if (value !== undefined && value !== Infinity && !(Number.isInteger(value) && value >= 0)) {
        throw new RangeError(`createLimitsRule: ${name} must ${expected}`);
    }
    return value;
}

/** The limit that applies to `operation`. */
function limitOf(
    name: keyof LimitsOptions,
    limit: Limit | undefined,
    operation: OperationDefinitionNode,
    context: ValidationContext
): number | undefined {
    return typeof limit === 'function'
        ? checked(name, limit(operation, context), 'return a non-negative integer, Infinity or undefined')
        : limit;
}

/**
 * Rejects operations that exceed the given limits; fragments count where they are spread. Each operation of the document
 * is checked, whichever one the request selects.
 *
 * @throws {RangeError} when a fixed limit is not a non-negative integer or `Infinity`, so a mistyped limit such as `NaN` fails at
 * startup instead of allowing everything. Also while validating, when a limit function returns something other than a
 * non-negative integer or `undefined`: over HTTP the client sees a masked error, in-process `execute()` rejects with the
 * `RangeError`.
 */
export function createLimitsRule({ maxDepth, maxAliasCount, maxFieldCount }: LimitsOptions): ValidationRule {
    for (const [name, limit] of Object.entries({ maxDepth, maxAliasCount, maxFieldCount }) as [
        keyof LimitsOptions,
        Limit | undefined,
    ][]) {
        if (typeof limit !== 'function')
            checked(name, limit, 'be a non-negative integer, Infinity, a function or omitted');
    }
    return (context) => {
        const fragments = new Map(
            context
                .getDocument()
                .definitions.flatMap((definition) =>
                    definition.kind === Kind.FRAGMENT_DEFINITION ? [[definition.name.value, definition] as const] : []
                )
        );
        const measured = new Map<string, Measure>();
        const measure = (set: SelectionSetNode, spreading: ReadonlySet<string>): Measure => {
            let depth = 0;
            let aliases = 0;
            let fields = 0;
            for (const selection of set.selections) {
                if (selection.kind === Kind.FIELD && INTROSPECTION_ROOTS.has(selection.name.value)) {
                    // The schema bounds an introspection selection, so its depth and inner fields are not counted;
                    // the field itself and its alias still are.
                    aliases += selection.alias ? 1 : 0;
                    fields += 1;
                    depth = Math.max(depth, 1);
                } else if (selection.kind === Kind.FIELD) {
                    const inner = selection.selectionSet ? measure(selection.selectionSet, spreading) : undefined;
                    depth = Math.max(depth, 1 + (inner?.depth ?? 0));
                    aliases += (selection.alias ? 1 : 0) + (inner?.aliases ?? 0);
                    fields += 1 + (inner?.fields ?? 0);
                } else {
                    let inner: Measure | undefined;
                    if (selection.kind === Kind.INLINE_FRAGMENT) {
                        inner = measure(selection.selectionSet, spreading);
                    } else {
                        const name = selection.name.value;
                        const fragment = fragments.get(name);
                        if (fragment && !spreading.has(name)) {
                            inner = measured.get(name);
                            if (!inner) {
                                inner = measure(fragment.selectionSet, new Set(spreading).add(name));
                                measured.set(name, inner);
                            }
                        }
                    }
                    depth = Math.max(depth, inner?.depth ?? 0);
                    aliases += inner?.aliases ?? 0;
                    fields += inner?.fields ?? 0;
                }
            }
            return { depth, aliases, fields };
        };
        return {
            OperationDefinition(node) {
                const { depth, aliases, fields } = measure(node.selectionSet, new Set());
                const report = (message: string) => context.reportError(new GraphQLError(message, { nodes: node }));
                const limits = {
                    maxDepth: limitOf('maxDepth', maxDepth, node, context),
                    maxAliasCount: limitOf('maxAliasCount', maxAliasCount, node, context),
                    maxFieldCount: limitOf('maxFieldCount', maxFieldCount, node, context),
                };
                if (limits.maxDepth !== undefined && depth > limits.maxDepth)
                    report(`Operation depth ${depth} exceeds the limit of ${limits.maxDepth}.`);
                if (limits.maxAliasCount !== undefined && aliases > limits.maxAliasCount)
                    report(`Operation has ${aliases} aliases, the limit is ${limits.maxAliasCount}.`);
                if (limits.maxFieldCount !== undefined && fields > limits.maxFieldCount)
                    report(`Operation selects ${fields} fields, the limit is ${limits.maxFieldCount}.`);
            },
        };
    };
}
