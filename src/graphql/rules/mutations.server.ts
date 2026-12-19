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
 * Validation rules for mutation operations. An exclusive mutation field must be the only root field of its operation,
 * and `@defer` / `@stream` are rejected in mutations unless allowed. Both decisions come from the query text alone, so
 * they are rules and reject the operation before any resolver runs. Pass the rules to
 * `createGraphqlEngine({ rules })`.
 */
import {
    GraphQLError,
    Kind,
    OperationTypeNode,
    type DirectiveNode,
    type FragmentDefinitionNode,
    type OperationDefinitionNode,
    type SelectionSetNode,
    type ValidationContext,
    type ValidationRule,
} from 'graphql';
import type { MutationRulesOptions } from './types';

const INCREMENTAL_DIRECTIVES: ReadonlySet<string> = new Set(['defer', 'stream']);

function fragmentsOf(context: ValidationContext): ReadonlyMap<string, FragmentDefinitionNode> {
    return new Map(
        context
            .getDocument()
            .definitions.flatMap((definition) =>
                definition.kind === Kind.FRAGMENT_DEFINITION ? [[definition.name.value, definition] as const] : []
            )
    );
}

/** Calls `visit` for every selection reachable from `set`, following inline fragments and spreads (each fragment once). */
function walk(
    set: SelectionSetNode,
    fragments: ReadonlyMap<string, FragmentDefinitionNode>,
    seen: Set<string>,
    descend: boolean,
    visit: (selection: SelectionSetNode['selections'][number]) => void
): void {
    for (const selection of set.selections) {
        visit(selection);
        if (selection.kind === Kind.FIELD) {
            if (descend && selection.selectionSet) walk(selection.selectionSet, fragments, seen, descend, visit);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
            walk(selection.selectionSet, fragments, seen, descend, visit);
        } else {
            const name = selection.name.value;
            const fragment = fragments.get(name);
            if (fragment && !seen.has(name)) {
                seen.add(name);
                walk(fragment.selectionSet, fragments, seen, descend, visit);
            }
        }
    }
}

function exclusiveRule(exclusive: ReadonlySet<string>): ValidationRule {
    return (context) => ({
        OperationDefinition(operation: OperationDefinitionNode) {
            if (operation.operation !== OperationTypeNode.MUTATION) return;
            const mutationType = context.getSchema().getMutationType()?.name;
            if (!mutationType) return;
            const rootFields: string[] = [];
            walk(operation.selectionSet, fragmentsOf(context), new Set(), false, (selection) => {
                if (selection.kind === Kind.FIELD) rootFields.push(selection.name.value);
            });
            if (rootFields.length < 2) return;
            for (const name of new Set(rootFields)) {
                if (exclusive.has(`${mutationType}.${name}`)) {
                    context.reportError(
                        new GraphQLError(`${name} must be the only root field in its operation`, {
                            nodes: operation,
                            extensions: { code: 'BAD_USER_INPUT' },
                        })
                    );
                }
            }
        },
    });
}

const incrementalRule: ValidationRule = (context) => ({
    OperationDefinition(operation: OperationDefinitionNode) {
        if (operation.operation !== OperationTypeNode.MUTATION) return;
        const reported = new Set<DirectiveNode>();
        walk(operation.selectionSet, fragmentsOf(context), new Set(), true, (selection) => {
            for (const directive of selection.directives ?? []) {
                if (!INCREMENTAL_DIRECTIVES.has(directive.name.value) || reported.has(directive)) continue;
                reported.add(directive);
                context.reportError(
                    new GraphQLError(`@${directive.name.value} is not allowed in a mutation`, {
                        nodes: directive,
                        extensions: { code: 'BAD_USER_INPUT' },
                    })
                );
            }
        });
    },
});

/**
 * Validation rules for mutations: `exclusive` fields must be the only root field of their operation, and `@defer` /
 * `@stream` in a mutation, fragments it spreads included, are rejected unless `allowIncremental` is set.
 */
export function createMutationRules({
    exclusive = [],
    allowIncremental = false,
}: MutationRulesOptions = {}): ValidationRule[] {
    return [
        ...(exclusive.length > 0 ? [exclusiveRule(new Set(exclusive))] : []),
        ...(allowIncremental ? [] : [incrementalRule]),
    ];
}
