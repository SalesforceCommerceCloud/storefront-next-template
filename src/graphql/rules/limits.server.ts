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
 * Bounds operation depth, aliases, fields and uses of `@defer` and `@stream`. An optional introspection budget
 * separately limits depth, fields and the number of `__schema` and `__type` roots. Without it, introspection fields
 * count like any other selection. Directive counts always span the entire operation.
 * Each limit is optional and accepts a number or a function that selects a limit for each operation.
 * Pass the rule to `createGraphqlEngine({ rules })`.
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

/** Introspection entry points. */
const INTROSPECTION_ROOTS: ReadonlySet<string> = new Set(['__schema', '__type']);

interface Measure {
    defer: number;
    stream: number;
    depth: number;
    aliases: number;
    fields: number;
    /** Depth of the deepest introspection selection, from and including its root. Zero without a budget. */
    introspectionDepth: number;
    /** Fields selected by introspection, roots included. */
    introspectionFields: number;
    introspectionRoots: number;
}

const empty = (): Measure => ({
    defer: 0,
    stream: 0,
    depth: 0,
    aliases: 0,
    fields: 0,
    introspectionDepth: 0,
    introspectionFields: 0,
    introspectionRoots: 0,
});

function addDirectives(total: Measure, inner: Measure | undefined): void {
    total.defer += inner?.defer ?? 0;
    total.stream += inner?.stream ?? 0;
}

/** Adds `inner` to `total`; `levels`, `aliases` and `fields` are what the selection that holds `inner` adds itself. */
function add(total: Measure, inner: Measure | undefined, levels = 0, aliases = 0, fields = 0): void {
    addDirectives(total, inner);
    total.depth = Math.max(total.depth, levels + (inner?.depth ?? 0));
    total.aliases += aliases + (inner?.aliases ?? 0);
    total.fields += fields + (inner?.fields ?? 0);
    total.introspectionDepth = Math.max(total.introspectionDepth, inner?.introspectionDepth ?? 0);
    total.introspectionFields += inner?.introspectionFields ?? 0;
    total.introspectionRoots += inner?.introspectionRoots ?? 0;
}

const OPERATION_LIMITS = ['maxDepth', 'maxAliasCount', 'maxFieldCount', 'maxDeferCount', 'maxStreamCount'] as const;
const INTROSPECTION_LIMITS = ['maxDepth', 'maxFieldCount', 'maxRootCount'] as const;

/** The name of a limit as the errors give it: `operation.maxDepth`, `introspection.maxRootCount`, ... */
type LimitName =
    | `operation.${(typeof OPERATION_LIMITS)[number]}`
    | `introspection.${(typeof INTROSPECTION_LIMITS)[number]}`;

/** `value` if it is `undefined`, `Infinity` or a non-negative integer, otherwise a `RangeError` that says `expected`. */
function checked(name: LimitName, value: number | undefined, expected: string): number | undefined {
    if (value !== undefined && value !== Infinity && !(Number.isInteger(value) && value >= 0)) {
        throw new RangeError(`createLimitsRule: ${name} must ${expected}`);
    }
    return value;
}

/** The limit that applies to `operation`. */
function limitOf(
    name: LimitName,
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
 * @throws {RangeError} when an option is not one of the limits below `operation` and `introspection`, so a limit in the wrong
 * place fails at startup instead of being ignored. Also when a fixed limit is not a non-negative integer or `Infinity`, so a mistyped limit such as `NaN` fails at
 * startup instead of allowing everything. Also while validating, when a limit function returns something other than a
 * non-negative integer, `Infinity` or `undefined`: over HTTP the client sees a masked error, in-process `execute()` rejects with the
 * `RangeError`.
 */
export function createLimitsRule(options: LimitsOptions): ValidationRule {
    const { operation = {}, introspection } = options;
    const unknown = [
        ...Object.keys(options).filter((key) => key !== 'operation' && key !== 'introspection'),
        ...Object.keys(operation)
            .filter((key) => !(OPERATION_LIMITS as readonly string[]).includes(key))
            .map((key) => `operation.${key}`),
        ...Object.keys(introspection ?? {})
            .filter((key) => !(INTROSPECTION_LIMITS as readonly string[]).includes(key))
            .map((key) => `introspection.${key}`),
    ][0];
    if (unknown) {
        throw new RangeError(
            `createLimitsRule: unknown option ${unknown}; limits go in operation: { ${OPERATION_LIMITS.join(', ')} } or introspection: { ${INTROSPECTION_LIMITS.join(', ')} }`
        );
    }
    const { maxDepth, maxAliasCount, maxFieldCount } = operation;
    const limits: [LimitName, Limit | undefined][] = [
        ...OPERATION_LIMITS.map((key): [LimitName, Limit | undefined] => [`operation.${key}`, operation[key]]),
        ...INTROSPECTION_LIMITS.map((key): [LimitName, Limit | undefined] => [
            `introspection.${key}`,
            introspection?.[key],
        ]),
    ];
    for (const [name, limit] of limits) {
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
            const total = empty();
            for (const selection of set.selections) {
                for (const directive of selection.directives ?? []) {
                    const name = directive.name.value;
                    if (name === 'defer' || name === 'stream') total[name]++;
                }
                if (selection.kind === Kind.FIELD) {
                    const inner = selection.selectionSet ? measure(selection.selectionSet, spreading) : undefined;
                    const aliases = selection.alias ? 1 : 0;
                    if (introspection && INTROSPECTION_ROOTS.has(selection.name.value)) {
                        // Charge nested directives to the operation, but keep nested fields and depth in the
                        // introspection budget. The root still contributes one field, one level and any alias.
                        addDirectives(total, inner);
                        add(total, undefined, 1, aliases, 1);
                        total.introspectionDepth = Math.max(total.introspectionDepth, 1 + (inner?.depth ?? 0));
                        total.introspectionFields += 1 + (inner?.fields ?? 0);
                        total.introspectionRoots += 1;
                    } else {
                        add(total, inner, 1, aliases, 1);
                    }
                } else if (selection.kind === Kind.INLINE_FRAGMENT) {
                    add(total, measure(selection.selectionSet, spreading));
                } else {
                    const name = selection.name.value;
                    const fragment = fragments.get(name);
                    if (fragment && !spreading.has(name)) {
                        let inner = measured.get(name);
                        if (!inner) {
                            inner = measure(fragment.selectionSet, new Set(spreading).add(name));
                            measured.set(name, inner);
                        }
                        add(total, inner);
                    }
                }
            }
            return total;
        };
        return {
            OperationDefinition(node) {
                const size = measure(node.selectionSet, new Set());
                const check = (
                    name: LimitName,
                    limit: Limit | undefined,
                    value: number,
                    message: (max: number) => string
                ) => {
                    const max = limitOf(name, limit, node, context);
                    if (max !== undefined && value > max)
                        context.reportError(new GraphQLError(message(max), { nodes: node }));
                };
                check(
                    'operation.maxDepth',
                    maxDepth,
                    size.depth,
                    (max) => `Operation depth ${size.depth} exceeds the limit of ${max}.`
                );
                check(
                    'operation.maxAliasCount',
                    maxAliasCount,
                    size.aliases,
                    (max) => `Operation has ${size.aliases} aliases, the limit is ${max}.`
                );
                check(
                    'operation.maxFieldCount',
                    maxFieldCount,
                    size.fields,
                    (max) => `Operation selects ${size.fields} fields, the limit is ${max}.`
                );
                const checkDirectives = (key: 'maxDeferCount' | 'maxStreamCount', label: string, count: number) =>
                    check(
                        `operation.${key}`,
                        operation[key],
                        count,
                        (max) => `${label} count is ${count}, the limit is ${max}.`
                    );
                checkDirectives('maxDeferCount', '@defer', size.defer);
                checkDirectives('maxStreamCount', '@stream', size.stream);
                if (introspection) {
                    check(
                        'introspection.maxDepth',
                        introspection.maxDepth,
                        size.introspectionDepth,
                        (max) => `Introspection depth ${size.introspectionDepth} exceeds the limit of ${max}.`
                    );
                    check(
                        'introspection.maxFieldCount',
                        introspection.maxFieldCount,
                        size.introspectionFields,
                        (max) => `Introspection selects ${size.introspectionFields} fields, the limit is ${max}.`
                    );
                    check(
                        'introspection.maxRootCount',
                        introspection.maxRootCount,
                        size.introspectionRoots,
                        (max) => `Operation has ${size.introspectionRoots} introspection roots, the limit is ${max}.`
                    );
                }
            },
        };
    };
}
