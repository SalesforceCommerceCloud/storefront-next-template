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
 * Derives a static result-shape tree from a schema and document for `generate-in-process.ts`; `print-types.ts` turns
 * that tree into TypeScript. describeOperation models the private field assembler. deliveryShapes separates
 * the public initial data from promises grouped by fragment label and streams keyed by response field.
 * Literal conditions are evaluated statically. Unsupported or ambiguous shapes throw UnsupportedOperationError:
 * - selections on interface or union types,
 * - the same response key selected both conditionally and unconditionally,
 * - an object field that only exists in two or more `@defer` fragments (its shape depends on which fragment arrives
 *   first); a leaf field is a single `Deferred`,
 * - an object or list field (a field with a selection set) selected both outside and inside a `@defer` (the executor
 *   delivers it with the fields of the outside selection only); a leaf field may be selected in both,
 * - a leaf field selected only in `@defer` fragments that neither contain one another nor share their parent (a
 *   fragment nested below another one is announced only when that one completes, too late to take over the field
 *   of a fragment that failed),
 * - introspection fields other than `__typename`.
 */
import {
    getNamedType,
    visit,
    isEnumType,
    isListType,
    isNonNullType,
    isObjectType,
    isScalarType,
    Kind,
    type ArgumentNode,
    type DirectiveNode,
    type DocumentNode,
    type FieldNode,
    type FragmentDefinitionNode,
    type GraphQLObjectType,
    type GraphQLOutputType,
    type GraphQLSchema,
    type OperationDefinitionNode,
    type SelectionSetNode,
    type ValueNode,
} from 'graphql';

/** Signals a construct the static type model cannot represent; codegen adds operation/source context to this error. */
export class UnsupportedOperationError extends Error {
    /**
     * Creates the named analysis error without changing its diagnostic text.
     * @param message - Explanation preserved for the generator's source-prefixed diagnostic.
     */
    constructor(message: string) {
        super(message);
        this.name = 'UnsupportedOperationError';
    }
}

/**
 * A scalar the scalar map has no TypeScript type for. Unlike the other unsupported constructs this is a gap in the
 * project's configuration, not a limit of the model, so the generator fails on it instead of leaving the operation out.
 */
export class UnmappedScalarError extends UnsupportedOperationError {
    /** @param name - Name of the scalar without a mapping. */
    constructor(name: string) {
        super(`The scalar "${name}" has no TypeScript type; add it to the scalar map.`);
        this.name = 'UnmappedScalarError';
    }
}

/** Recursive result-type model, preserving nullability separately from deferred values and streamed list items. */
export type Shape =
    | { kind: 'scalar'; ts: string }
    | { kind: 'object'; fields: ShapeField[]; patches?: CollectedFields['patches'] }
    | { kind: 'list'; item: Shape }
    | { kind: 'streamed'; item: Shape; maybe?: boolean; alternate?: Shape }
    | { kind: 'deferred'; of: Shape; maybe?: boolean }
    | { kind: 'nullable'; of: Shape };

/** A response property, using its alias when present; optionality represents absence, not GraphQL nullability. */
export interface ShapeField {
    /** Response key emitted in the generated object type. */
    key: string;
    /** Value shape, including any nullable, deferred, or streamed wrappers. */
    shape: Shape;
    /** The field is selected only under a variable condition (`@skip` / `@include`), so it may be absent. */
    optional: boolean;
}

/** Scalar-name to TypeScript type-text map. The analysis uses the map it is given as is; `generateOperations` adds the defaults. */
export type ScalarTypes = Readonly<Record<string, string>>;

/** Default mappings for GraphQL built-ins and JSON; unknown custom scalars are rejected instead of becoming `any`. */
export const DEFAULT_SCALAR_TYPES: ScalarTypes = {
    String: 'string',
    ID: 'string',
    Int: 'number',
    Float: 'number',
    Boolean: 'boolean',
    JSON: 'unknown',
};

interface Contribution {
    node: FieldNode;
    conditional: boolean;
}

interface CollectedFields {
    /** Response key to the nodes selecting it outside any `@defer`. */
    eager: Map<string, Contribution[]>;
    /** Keys present whichever conditional selection supplied this object. */
    common?: Set<string>;
    /** One entry per `@defer` fragment found while collecting. */
    patches: Array<{
        label: string;
        conditional: boolean;
        scope: string;
        chain: string[];
        maybe: boolean;
        fields: Map<string, Contribution[]>;
    }>;
}

type Condition = 'always' | 'never' | 'variable';

/** Returns the first directive with the exact name, or undefined; duplicate-directive validation belongs upstream. */
function directiveOf(directives: ReadonlyArray<DirectiveNode> | undefined, name: string) {
    return directives?.find((directive) => directive.name.value === name);
}

/** Reads a named directive argument without evaluation or schema defaults; missing arguments return undefined. */
function argumentOf(directive: DirectiveNode, name: string): ArgumentNode | undefined {
    return directive.arguments?.find((argument) => argument.name.value === name);
}

/**
 * Classifies an `if` value without runtime variables: absence is `always`, booleans select always/never, and variables
 * remain unresolved. Other literal kinds throw `UnsupportedOperationError` with the supplied directive name `where`.
 */
function literalCondition(value: ValueNode | undefined, where: string): Condition {
    if (!value) return 'always';
    if (value.kind === Kind.BOOLEAN) return value.value ? 'always' : 'never';
    if (value.kind === Kind.VARIABLE) return 'variable';
    throw new UnsupportedOperationError(`${where}: the "if" argument must be a boolean or a variable.`);
}

/**
 * Combines a node's `@skip` and `@include` conditions: a definite exclusion wins over variable uncertainty, otherwise
 * variables produce `variable` and no exclusion produces `always`. Invalid `if` literals propagate analysis errors.
 */
function includeCondition(directives: ReadonlyArray<DirectiveNode> | undefined): Condition {
    const skip = directiveOf(directives, 'skip');
    const include = directiveOf(directives, 'include');
    const conditions: Condition[] = [];
    if (skip) {
        const c = literalCondition(argumentOf(skip, 'if')?.value, '@skip');
        conditions.push(c === 'always' ? 'never' : c === 'never' ? 'always' : 'variable');
    }
    if (include) conditions.push(literalCondition(argumentOf(include, 'if')?.value, '@include'));
    if (conditions.includes('never')) return 'never';
    return conditions.includes('variable') ? 'variable' : 'always';
}

/** Reads type text for the exact scalar name; missing mappings throw rather than silently introducing unsafe types. */
export function scalarTs(name: string, scalars: ScalarTypes): string {
    // Own properties only: `constructor` or `toString` must not resolve to what every object inherits.
    const ts = Object.hasOwn(scalars, name) ? scalars[name] : undefined;
    if (ts === undefined) {
        throw new UnmappedScalarError(name);
    }
    return ts;
}

/** Schema/document inputs shared with variable printing; validate the document before deriving a shape. */
export interface AnalysisOptions {
    /** Schema supplying the selected operation's root, field types, and enum values; no execution occurs. */
    schema: GraphQLSchema;
    /** Parsed operation and fragment definitions; callers supply a validated document without fragment cycles. */
    document: DocumentNode;
    /** Selects a named operation; omission analyzes the first operation in document order. */
    operationName?: string;
    /** Complete replacement scalar map; omission uses `DEFAULT_SCALAR_TYPES`. */
    scalars?: ScalarTypes;
}

/**
 * Finds the requested operation without validating the document or enforcing single-operation rules.
 * @param document - Definitions to search in their existing order; fragments are ignored.
 * @param operationName - Truthy name to match exactly; absent/empty names select the first operation.
 * @returns The existing operation AST node, without copying or modifying it.
 * @throws {UnsupportedOperationError} If the requested operation is missing or there are no operation definitions.
 */
export function findOperation(document: DocumentNode, operationName?: string): OperationDefinitionNode {
    const operations = document.definitions.filter(
        (definition): definition is OperationDefinitionNode => definition.kind === Kind.OPERATION_DEFINITION
    );
    const operation = operationName ? operations.find((op) => op.name?.value === operationName) : operations[0];
    if (!operation) throw new UnsupportedOperationError(`Unknown operation "${operationName ?? ''}".`);
    return operation;
}

/**
 * Returns the selected operation's materialized `data` shape, merging fragments and fields by response key. Performs
 * shape analysis only: callers must validate GraphQL syntax/schema rules separately, as the generator does. Rejects
 * unsupported structures rather than approximating types that could disagree with the runtime incremental tree.
 * @param options - Analysis inputs documented individually in `AnalysisOptions`; no variables or results are read.
 * @param options.schema - Schema for root/field/enum types; no resolvers are executed.
 * @param options.document - Previously validated document, including its transitive fragments and no fragment cycles.
 * @param options.operationName - Exact name to select; omission or an empty name selects the first operation.
 * @param options.scalars - Complete replacement scalar map; omission uses `DEFAULT_SCALAR_TYPES`.
 * @returns A new object-rooted shape tree with aliases, optional properties, nullability, and delivery wrappers.
 * @throws {UnsupportedOperationError} For missing operations/roots/fields/fragments/scalar mappings; abstract types;
 * introspection other than `__typename`; conflicting response keys/conditions; variable delivery directives; or
 * deferred selections whose ownership/nesting is ambiguous. No GraphQL validation pass is performed here.
 */
export function describeOperation({
    schema,
    document,
    operationName,
    scalars = DEFAULT_SCALAR_TYPES,
}: AnalysisOptions) {
    const operation = findOperation(document, operationName);
    const fragments: Record<string, FragmentDefinitionNode> = Object.create(null);
    for (const definition of document.definitions) {
        if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments[definition.name.value] = definition;
    }
    const root = schema.getRootType(operation.operation);
    if (!root) throw new UnsupportedOperationError(`The schema has no ${operation.operation} type.`);

    // Match labelDefers in the runtime, including labels reserved by later directives.
    const taken = new Set<string>();
    const labels = new Map<DirectiveNode, string>();
    visit(document, {
        Directive(node) {
            const label = argumentOf(node, 'label')?.value;
            if ((node.name.value === 'defer' || node.name.value === 'stream') && label?.kind === Kind.STRING) {
                taken.add(label.value);
                labels.set(node, label.value);
            }
        },
    });
    let counter = 0;
    visit(document, {
        Directive(node) {
            if (node.name.value !== 'defer' || labels.has(node)) return;
            let label;
            do {
                label = `__defer_${counter++}`;
            } while (taken.has(label));
            labels.set(node, label);
        },
    });
    let scopeCounter = 0;

    /**
     * Flattens selections into eager fields and separately scoped deferred patches. Inherited variable conditions
     * mark ordinary fields optional; deferred patch boundaries require an unconditional, unambiguous owner.
     * @param type - Concrete object type whose fields are selected at this level.
     * @param selectionSets - Field/fragment selections to flatten; child objects are analyzed later.
     * @param collected - Mutable accumulator for eager contributions and per-fragment patch groups.
     * @param into - Current patch's field map, or undefined to append to `collected.eager`.
     * @param conditional - Whether enclosing selections already depend on variable skip/include conditions.
     * @param chain - The scopes of the `@defer` fragments enclosing these selections, outermost first.
     * @returns Nothing; appends contributions and assigns operation-local patch scopes using `scopeCounter`.
     * @throws {UnsupportedOperationError} For unknown/mismatched fragments or invalid directive conditions.
     */
    function collect(
        type: GraphQLObjectType,
        selectionSets: ReadonlyArray<SelectionSetNode>,
        collected: CollectedFields,
        into: Map<string, Contribution[]> | undefined,
        conditional: boolean,
        chain: string[]
    ) {
        const alternatives = conditional && selectionSets.length > 1;
        const selected = alternatives ? new Set<string>() : undefined;
        // A directive reached through multiple spreads runs unconditionally if any path always selects it.
        const pending = new Map<DirectiveNode, { body: SelectionSetNode; conditional: boolean; maybe: boolean }>();
        function scan(selectionSet: SelectionSetNode, inherited: boolean) {
            for (const selection of selectionSet.selections) {
                const condition = includeCondition(selection.directives);
                if (condition === 'never') continue;
                const isConditional = inherited || condition === 'variable';
                if (selection.kind === Kind.FIELD) {
                    const key = selection.alias?.value ?? selection.name.value;
                    if (!isConditional) selected?.add(key);
                    const target = into ?? collected.eager;
                    const list = target.get(key) ?? [];
                    list.push({ node: selection, conditional: alternatives || isConditional });
                    target.set(key, list);
                    continue;
                }
                let body: SelectionSetNode;
                let typeCondition: string | undefined;
                if (selection.kind === Kind.INLINE_FRAGMENT) {
                    body = selection.selectionSet;
                    typeCondition = selection.typeCondition?.name.value;
                } else {
                    const fragment = fragments[selection.name.value];
                    if (!fragment) throw new UnsupportedOperationError(`Unknown fragment "${selection.name.value}".`);
                    body = fragment.selectionSet;
                    typeCondition = fragment.typeCondition.name.value;
                }
                if (typeCondition !== undefined && typeCondition !== type.name) {
                    throw new UnsupportedOperationError(
                        `A fragment on "${typeCondition}" inside "${type.name}": selections on abstract types are not supported.`
                    );
                }
                const defer = directiveOf(selection.directives, 'defer');
                const deferCondition = defer ? literalCondition(argumentOf(defer, 'if')?.value, '@defer') : 'never';
                if (defer && deferCondition !== 'never') {
                    if (!isConditional || !pending.has(defer))
                        pending.set(defer, { body, conditional: isConditional, maybe: deferCondition === 'variable' });
                } else scan(body, isConditional);
            }
        }
        for (const set of selectionSets) {
            selected?.clear();
            scan(set, conditional && !alternatives);
            if (selected) {
                if (!collected.common) collected.common = new Set(selected);
                else for (const key of collected.common) if (!selected.has(key)) collected.common.delete(key);
            }
        }
        for (const [defer, entry] of pending) {
            const fields = new Map<string, Contribution[]>();
            const scope = `defer${scopeCounter++}`;
            const enclosing = [...chain, scope];
            collected.patches.push({
                label: labels.get(defer) as string,
                conditional: entry.conditional,
                scope,
                chain: enclosing,
                maybe: entry.maybe,
                fields,
            });
            collect(type, [entry.body], collected, fields, entry.conditional, enclosing);
        }
    }

    /** A field without a selection set or `@stream`: every fragment delivering it delivers the same value. */
    const isLeaf = ({ contributions }: { contributions: Contribution[] }) =>
        contributions.every(({ node }) => !node.selectionSet && !directiveOf(node.directives, 'stream'));

    /**
     * A single selection supplies all its children whenever the parent exists. With multiple conditional
     * selections, another branch can supply the parent without those children. Mixed conditional and
     * unconditional contributions are rejected in objectShape before descending into the child.
     * Returns the new accumulator, while patch scope allocation remains shared across this operation analysis.
     */
    function collectNodes(type: GraphQLObjectType, nodes: Contribution[]): CollectedFields {
        const collected: CollectedFields = { eager: new Map(), patches: [] };
        collect(
            type,
            nodes.flatMap(({ node }) => (node.selectionSet ? [node.selectionSet] : [])),
            collected,
            undefined,
            nodes.length > 1 && nodes.every(({ conditional }) => conditional),
            []
        );
        // A label can disappear with its parent selection, even though its payload is
        // required once the fragment actually runs. This also applies to nested labels.
        if (collected.common) for (const patch of collected.patches) patch.conditional = true;
        return collected;
    }

    /**
     * Classifies the `@stream` of a key's contributing field nodes: `always` when any node streams unconditionally,
     * otherwise `variable` when any node's `if` is a variable, otherwise `never`.
     */
    function streamMode(nodes: Contribution[]): Condition {
        const modes = nodes.map(({ node }) => {
            const stream = directiveOf(node.directives, 'stream');
            return stream ? literalCondition(argumentOf(stream, 'if')?.value, '@stream') : 'never';
        });
        if (modes.includes('always')) return 'always';
        return modes.includes('variable') ? 'variable' : 'never';
    }

    /**
     * Preserves this output type's nullability around its recursively derived value shape.
     * @param type - Schema output type, optionally non-null; non-null wrappers are removed before base analysis.
     * @param nodes - The field nodes selecting this same value.
     * @param nested - Whether this is a list inside another list; streaming applies only to the outermost list.
     * @returns A base shape for non-null types, otherwise a nullable wrapper around that shape.
     * @throws {UnsupportedOperationError} For unsupported selections/types/directives encountered in base analysis.
     */
    function outputShape(type: GraphQLOutputType, nodes: Contribution[], nested = false): Shape {
        if (isNonNullType(type)) return baseShape(type.ofType, nodes, nested);
        return { kind: 'nullable', of: baseShape(type, nodes, nested) };
    }

    /**
     * Derives the value portion after `outputShape` handles nullability. Lists recurse into item nullability;
     * only non-nested lists can become streamed. Scalars use the configured map, enums become literal unions, and
     * concrete objects recurse into `objectShape`. Abstract types and unknown scalar mappings are rejected.
     */
    function baseShape(type: GraphQLOutputType, nodes: Contribution[], nested: boolean): Shape {
        if (isListType(type)) {
            const item = outputShape(type.ofType as GraphQLOutputType, nodes, true);
            const stream = nested ? 'never' : streamMode(nodes);
            if (stream !== 'never') return { kind: 'streamed', item, maybe: stream === 'variable' };
            return { kind: 'list', item };
        }
        const named = getNamedType(type);
        if (isScalarType(named)) return { kind: 'scalar', ts: scalarTs(named.name, scalars) };
        if (isEnumType(named)) {
            return {
                kind: 'scalar',
                ts:
                    named
                        .getValues()
                        .map((value) => JSON.stringify(value.name))
                        .join(' | ') || 'never',
            };
        }
        if (isObjectType(named)) return objectShape(named, nodes);
        throw new UnsupportedOperationError(
            `"${named.name}" is an abstract type: selections on interfaces and unions are not supported.`
        );
    }

    /**
     * Looks up the schema type by the field's original name, not its response alias. Throws for absent fields or `__`
     * introspection names; `objectShape` handles `__typename` separately as the concrete type-name literal.
     */
    function fieldType(type: GraphQLObjectType, node: FieldNode): GraphQLOutputType {
        const name = node.name.value;
        if (name.startsWith('__')) {
            throw new UnsupportedOperationError(`The introspection field "${name}" is not supported.`);
        }
        const field = type.getFields()[name];
        if (!field) throw new UnsupportedOperationError(`"${type.name}" has no field "${name}".`);
        return field.type;
    }

    /**
     * Whether the `@defer` fragments delivering one leaf each either contain one another or share their parent. A
     * fragment nested below an unfinished one that the others are not in is announced only when that one completes, so
     * the executor cannot hand it the field of a fragment that failed before.
     */
    const hasCommonParents = (owners: Array<{ chain: string[] }>) =>
        owners.every(({ chain: first }) =>
            owners.every(({ chain: second }) => {
                const shared = first.findIndex((scope, index) => scope !== second[index]);
                const common = shared === -1 ? first.length : shared;
                const rest = [first.length - common, second.length - common];
                return Math.min(...rest) === 0 || Math.max(...rest) === 1;
            })
        );

    /**
     * Merges eager and deferred contributions at one object level. An eager property stays plain while deferred-only
     * descendants retain their wrappers; a deferred-only property must belong to exactly one patch to be soundly typed.
     * `__typename` is special-cased as the concrete-name literal, wrapped like any other leaf when only `@defer`
     * fragments select it.
     * @param type - Concrete object schema type used for field lookup and `__typename` literals.
     * @param nodes - The field nodes selecting this object.
     * @returns A new object shape whose properties preserve first-seen response-key order; inputs are not mutated.
     * @throws {UnsupportedOperationError} For mixed conditional/unconditional keys, aliases of different fields under
     * one key, an object or list field selected outside and inside a `@defer`, a leaf field selected by `@defer`
     * fragments that neither contain one another nor share their parent, multiple deferred-only owners, or any
     * unsupported recursive collection/field/type analysis.
     */
    function objectShape(type: GraphQLObjectType, nodes: Contribution[]): Shape {
        // Per response key: contributions outside any @defer, and per fragment those inside one.
        const eager = new Map<string, Contribution[]>();
        const deferred = new Map<string, Array<{ chain: string[]; maybe: boolean; contributions: Contribution[] }>>();
        /** Appends each source map's eager contributions without overwriting earlier selections of the same key. */
        const addEager = (fields: Map<string, Contribution[]>) => {
            for (const [key, contributions] of fields) eager.set(key, [...(eager.get(key) ?? []), ...contributions]);
        };
        /** Retains each fragment's `@defer` chain alongside its contributions so ownership can be compared later. */
        const addDeferred = (chain: string[], maybe: boolean, fields: Map<string, Contribution[]>) => {
            for (const [key, contributions] of fields) {
                deferred.set(key, [...(deferred.get(key) ?? []), { chain, maybe, contributions }]);
            }
        };
        const own = collectNodes(type, nodes);
        addEager(own.eager);
        for (const patch of own.patches) addDeferred(patch.chain, patch.maybe, patch.fields);

        const fields: ShapeField[] = [];
        for (const key of new Set([...eager.keys(), ...deferred.keys()])) {
            const eagerContributions = eager.get(key) ?? [];
            const deferredContributions = deferred.get(key) ?? [];
            const all = [...eagerContributions, ...deferredContributions.flatMap((d) => d.contributions)];
            // With alternative parents, only eager keys selected in every branch are guaranteed.
            // A fragment can require a field in its payload while its entire path is absent.
            const conditional = own.common ? !own.common.has(key) : all.every((c) => c.conditional);
            if (!own.common && !conditional && all.some((c) => c.conditional)) {
                throw new UnsupportedOperationError(
                    `"${key}" is selected both with and without a @skip / @include condition.`
                );
            }
            const names = new Set(all.map((c) => c.node.name.value));
            if (names.size > 1)
                throw new UnsupportedOperationError(`"${key}" selects different fields under one response key.`);
            const sample = all[0]?.node as FieldNode;
            // A field selected eagerly and in a @defer, all under variable conditions, may have its eager selection
            // skipped while the deferred one is not: it then arrives as a Promise instead of plain.
            const eitherWay = conditional && deferredContributions.length > 0;
            // Only an unconditional eager selection guarantees the value arrives plain whichever fragments deliver it.
            const guaranteedEager = eagerContributions.length > 0 && !conditional;
            if (!guaranteedEager && !sample.selectionSet && !hasCommonParents(deferredContributions)) {
                throw new UnsupportedOperationError(
                    `"${key}" is selected in @defer fragments that neither contain each other nor have the same parent. Select it in one fragment, or in fragments with the same parent.`
                );
            }
            const arrival = (value: Shape): Shape => (eitherWay ? { kind: 'deferred', of: value, maybe: true } : value);
            if (sample.name.value === '__typename') {
                const typename: Shape = { kind: 'scalar', ts: JSON.stringify(type.name) };
                fields.push({
                    key,
                    optional: conditional,
                    shape: eagerContributions.length
                        ? arrival(typename)
                        : { kind: 'deferred', of: typename, maybe: deferredContributions.some((d) => d.maybe) },
                });
                continue;
            }
            if (eagerContributions.length && deferredContributions.length && sample.selectionSet) {
                throw new UnsupportedOperationError(
                    `"${key}" is selected outside and inside a @defer. Select all its fields outside the @defer, or move the whole selection into it.`
                );
            }
            const output = fieldType(type, sample);
            if (eagerContributions.length) {
                fields.push({
                    key,
                    optional: conditional,
                    shape: arrival(outputShape(output, eagerContributions)),
                });
            } else if (deferredContributions.length === 1 || deferredContributions.every(isLeaf)) {
                // Several fragments deliver one leaf value once; it may also arrive plain when any fragment may be inlined.
                const value = outputShape(
                    output,
                    deferredContributions.flatMap((d) => d.contributions)
                );
                fields.push({
                    key,
                    optional: conditional,
                    shape: { kind: 'deferred', of: value, maybe: deferredContributions.some((d) => d.maybe) },
                });
            } else {
                throw new UnsupportedOperationError(
                    `"${key}" only exists in several @defer fragments, so its shape depends on which arrives first.`
                );
            }
        }
        return { kind: 'object', fields, patches: own.patches };
    }

    // The operation's selection set stands in as the selection of a synthetic field on the root type.
    const rootField: FieldNode = {
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: '_root' },
        selectionSet: operation.selectionSet,
    };
    return objectShape(root, [{ node: rootField, conditional: false }]);
}

/** Project the assembler's field shapes onto the two public result trees. */
export function deliveryShapes(shape: Shape): { data: Shape; deferred?: Shape } {
    if (shape.kind === 'nullable' || shape.kind === 'list') {
        const child = deliveryShapes(shape.kind === 'list' ? shape.item : shape.of);
        const wrap = (value: Shape): Shape =>
            shape.kind === 'list' ? { kind: 'list', item: value } : { kind: 'nullable', of: value };
        return { data: wrap(child.data), deferred: child.deferred && wrap(child.deferred) };
    }
    if (shape.kind === 'streamed') {
        const item = deliveryShapes(shape.item);
        let output = item.data;
        if (item.deferred) {
            const pair: Shape = {
                kind: 'object',
                fields: [
                    { key: 'data', optional: false, shape: item.data },
                    { key: 'deferred', optional: false, shape: item.deferred },
                ],
            };
            output = shape.item.kind === 'nullable' ? { kind: 'nullable', of: pair } : pair;
        }
        // A disabled stream can still have deferred selections on the ordinary list items.
        return {
            data: { kind: 'list', item: item.data },
            deferred: { kind: 'streamed', item: output, alternate: shape.maybe ? item.deferred : undefined },
        };
    }
    if (shape.kind !== 'object') return { data: shape };
    const initial: ShapeField[] = [];
    const branches: ShapeField[] = [];
    const values = new Map<string, Shape>();
    const conditionalLists = new Set<string>();
    for (const field of shape.fields) {
        const { key, optional } = field;
        const delayed = field.shape.kind === 'deferred' ? field.shape : undefined;
        const value = delayed?.of ?? field.shape;
        const bare = value.kind === 'nullable' ? value.of : value;
        const conditionalStream = bare.kind === 'streamed' && bare.maybe;
        const { data, deferred } = deliveryShapes(value);
        if (bare.kind !== 'streamed' || conditionalStream) {
            if (conditionalStream) conditionalLists.add(key);
            values.set(key, data);
            if (!delayed || delayed.maybe)
                initial.push({ key, optional: optional || !!delayed || !!conditionalStream, shape: data });
        }
        if (deferred) {
            branches.push({
                key,
                optional: optional || !!conditionalStream,
                shape: delayed ? { kind: 'deferred', of: deferred, maybe: delayed.maybe } : deferred,
            });
        }
    }
    // Disabled defers inline into the nearest active ancestor, even across several levels.
    const { patches = [] } = shape;
    const children = new Map<string, CollectedFields['patches']>();
    for (const patch of patches) {
        const parent = patch.chain.at(-2);
        if (!parent || !patch.maybe) continue;
        const siblings = children.get(parent);
        if (siblings) siblings.push(patch);
        else children.set(parent, [patch]);
    }
    for (const patch of patches) {
        if (branches.some((branch) => branch.key === patch.label)) {
            throw new UnsupportedOperationError(
                `The @defer label "${patch.label}" conflicts with a deferred response path.`
            );
        }
        const fields: ShapeField[] = [];
        const selected = new Map(patch.fields);
        function inherit(scope: string) {
            for (const nested of children.get(scope) ?? []) {
                for (const [key, items] of nested.fields) if (!selected.has(key)) selected.set(key, items);
                inherit(nested.scope);
            }
        }
        inherit(patch.scope);
        for (const [key, contributions] of selected) {
            const value = values.get(key);
            if (value)
                fields.push({
                    key,
                    optional:
                        conditionalLists.has(key) ||
                        contributions.every((c) => c.conditional) ||
                        !patch.fields.has(key),
                    shape: value,
                });
        }
        branches.push({
            key: patch.label,
            optional: patch.maybe || patch.conditional,
            shape: { kind: 'deferred', of: { kind: 'object', fields } },
        });
    }
    return {
        data: { kind: 'object', fields: initial },
        deferred: branches.length ? { kind: 'object', fields: branches } : undefined,
    };
}
