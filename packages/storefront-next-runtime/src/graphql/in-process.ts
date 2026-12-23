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
 * The patch assembler tracks fields privately for overlapping selections, errors and nested streams.
 * The public executor projects this state into plain initial data and a separate tree of fragment promises.
 * Failures are thrown (initial part) or reject the affected promises (later parts) unless `errorPolicy` is `'return'`;
 * an error of a later part that no promise is left to take resolves in `completed`.
 * The page request's abort, or any other abort of the context's signal (for example a deadline), rejects the call while
 * the initial result is pending. Afterward, it rejects every pending `Deferred` and `Streamed.next` and ends the
 * delivery; `completed` still resolves, with the errors collected so far. Mutations are rejected when the page request
 * is a GET.
 */
import {
    BREAK,
    getOperationAST,
    GraphQLError,
    Kind,
    visit,
    type ArgumentNode,
    type DirectiveNode,
    type DocumentNode,
    type FieldNode,
    type FragmentDefinitionNode,
    type InlineFragmentNode,
    type FragmentSpreadNode,
    type SelectionSetNode,
    type SubsequentIncrementalExecutionResult,
} from 'graphql';
import type {
    Engine,
    ErrorPolicy,
    IncrementalResults,
    InProcessArgs,
    InProcessExecutor,
    InProcessExecutorOptions,
    InProcessOperation,
    InProcessResult,
} from './types';

type Path = ReadonlyArray<string | number>;
// The BFF can end incremental delivery with an operation-wide error (e.g. a deadline).
type Part = SubsequentIncrementalExecutionResult & { errors?: readonly GraphQLError[] };
type Obj = Record<string, unknown>;
type PendingEntry = { id: string; path: Path; label?: string };

interface Settlable<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason: unknown) => void;
    readonly settled: boolean;
}

interface PendingState {
    path: Path;
    label: string | undefined;
    armed: boolean;
    /** Placeholders for the fields a deferred fragment delivers. */
    fields: Field[];
    /** The open tail of a streamed list. */
    tail?: Settlable<Chunk | null>;
    /** Items delivered into the list so far, initial ones included. */
    size: number;
    /** The selection of a streamed list's items, known once the list is in the tree. */
    selection?: SelectionSetNode;
}

/** A fragment's selection and the response keys it delivers. */
interface DeferredFragment {
    readonly keys: readonly string[];
    /** The `@defer` fragments nested in this one at the same object level, at any depth, with their response keys. */
    readonly nested: ReadonlyArray<{ readonly label: string; readonly keys: readonly string[] }>;
    readonly selectionSet: SelectionSetNode;
}

interface Chunk {
    items: unknown[];
    next: Promise<Chunk | null>;
}

const noop = () => undefined;
/**
 * An object or list that the engine built from the selection: a plain object (the engine uses `Object.create(null)`,
 * the delivered copy `Object.prototype`) or an array. Any other object is a scalar's serialized value (`Date`,
 * `Buffer`, ...) and stays untouched; copying it would replace it with an empty object.
 */
const isRecord = (value: unknown): value is Obj => {
    if (typeof value !== 'object' || value === null) return false;
    if (Array.isArray(value)) return true;
    const prototype = Object.getPrototypeOf(value);
    return prototype === null || prototype === Object.prototype;
};
const toError = (reason: unknown) => (reason instanceof Error ? reason : new Error(String(reason), { cause: reason }));

function settlable<T>(): Settlable<T> {
    let settled = false;
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = (value) => {
            settled = true;
            res(value);
        };
        reject = (reason) => {
            settled = true;
            rej(reason);
        };
    });
    // A promise nobody reads must not surface as an unhandled rejection.
    promise.catch(noop);
    return {
        promise,
        resolve,
        reject,
        get settled() {
            return settled;
        },
    };
}

/** Response keys are client-chosen aliases: define them as own properties so `__proto__` stays a plain key. */
function setOwn(target: object, key: string | number, value: unknown) {
    if (key === '__proto__')
        Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
    else (target as Obj)[key] = value;
}

/** A deep copy of delivered data as plain objects and arrays: the engine builds its results from null-prototype objects (`Object.create(null)`), the copy has `Object.prototype`. */
function plainCopy(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(plainCopy);
    if (!isRecord(value)) return value;
    const copy: Obj = {};
    for (const key of Object.keys(value)) setOwn(copy, key, plainCopy(value[key]));
    return copy;
}

const isLabelArgument = (argument: ArgumentNode) => argument.name.value === 'label';
const labelValue = (directive: DirectiveNode) => directive.arguments?.find(isLabelArgument)?.value;

const isDeferDirective = (node: { directives?: ReadonlyArray<{ name: { value: string } }> }) =>
    node.directives?.some((directive) => directive.name.value === 'defer') ?? false;

/**
 * Gives every unlabeled `@defer` a label, so a pending delivery can be matched to its fragment. A generated label never
 * equals a label the document already uses on a `@defer` or `@stream`.
 */
function labelDefers(document: DocumentNode): DocumentNode {
    const taken = new Set<string>();
    visit(document, {
        Directive(node) {
            const label = labelValue(node);
            if (label?.kind === Kind.STRING && ['defer', 'stream'].includes(node.name.value)) taken.add(label.value);
        },
    });
    let count = 0;
    const generate = () => {
        let label = `__defer_${count++}`;
        while (taken.has(label)) label = `__defer_${count++}`;
        return label;
    };
    return visit(document, {
        Directive(node) {
            // GraphQL treats `label: null` as no label.
            const labelled = node.arguments?.some(
                (argument) => isLabelArgument(argument) && argument.value.kind !== Kind.NULL
            );
            if (node.name.value !== 'defer' || labelled) return undefined;
            const label = { kind: Kind.STRING, value: generate() } as const;
            const argument = { kind: Kind.ARGUMENT, name: { kind: Kind.NAME, value: 'label' }, value: label } as const;
            return {
                ...node,
                arguments: [...(node.arguments ?? []).filter((other) => !isLabelArgument(other)), argument],
            };
        },
    });
}

/**
 * What is read from a document alone, never from variables or data: its fragment definitions, its `@defer` fragments,
 * and whether conditions can change the response keys of a fragment.
 */
interface DocumentIndex {
    fragments: ReadonlyMap<string, FragmentDefinitionNode>;
    /** `@defer` fragments with their labels, in document order. */
    defers: ReadonlyArray<{
        label: string;
        selectionSet: SelectionSetNode;
    }>;
    conditional: boolean;
    hasStreams: boolean;
    /** A plan contains only selection metadata. Never cache decisions from request variables. */
    plans: Map<string | undefined, DeliveryPlan>;
    /** Boolean variable defaults of an operation, by operation name. */
    defaults: Map<string | undefined, ReadonlyMap<string, unknown>>;
    /** The fragments of a document without conditional selections: the same for every call; filled on first use. */
    unconditional?: ReadonlyMap<string, DeferredFragment>;
}

/** Documents are module constants or cached per executor, so one index serves every call of a document. */
const indexes = new WeakMap<DocumentNode, DocumentIndex>();

const labelOf = (node: InlineFragmentNode | FragmentSpreadNode) => {
    const directive = node.directives?.find((candidate) => candidate.name.value === 'defer');
    const label = directive && labelValue(directive);
    return label?.kind === Kind.STRING ? label.value : undefined;
};

function indexOf(document: DocumentNode): DocumentIndex {
    const known = indexes.get(document);
    if (known) return known;
    const fragments = new Map<string, FragmentDefinitionNode>();
    for (const definition of document.definitions) {
        if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
    }
    const defers: DocumentIndex['defers'][number][] = [];
    let conditional = false;
    let hasStreams = false;
    const register = (node: InlineFragmentNode | FragmentSpreadNode) => {
        if (!isDeferDirective(node)) return;
        const label = labelOf(node);
        const fragment = node.kind === Kind.INLINE_FRAGMENT ? node : fragments.get(node.name.value);
        if (label !== undefined && fragment) defers.push({ label, selectionSet: fragment.selectionSet });
    };
    visit(document, {
        InlineFragment: register,
        FragmentSpread: register,
        Directive(node) {
            if (node.name.value === 'stream') hasStreams = true;
            if (
                node.name.value === 'skip' ||
                node.name.value === 'include' ||
                ((node.name.value === 'defer' || node.name.value === 'stream') &&
                    node.arguments?.some((arg) => arg.name.value === 'if'))
            )
                conditional = true;
        },
    });
    const index: DocumentIndex = { fragments, defers, conditional, hasStreams, plans: new Map(), defaults: new Map() };
    indexes.set(document, index);
    return index;
}

/** The boolean defaults of the variables of the operation `operationName` selects. */
function defaultsOf(document: DocumentNode, operationName: string | undefined): ReadonlyMap<string, unknown> {
    const index = indexOf(document);
    const known = index.defaults.get(operationName);
    if (known) return known;
    const defaults = new Map<string, unknown>();
    for (const variable of getOperationAST(document, operationName)?.variableDefinitions ?? []) {
        if (variable.defaultValue?.kind === Kind.BOOLEAN)
            defaults.set(variable.variable.name.value, variable.defaultValue.value);
    }
    index.defaults.set(operationName, defaults);
    return defaults;
}

/**
 * Selection and response keys of each labeled `@defer` fragment; nested `@defer` fragments are listed under their own
 * label. Selections a `@skip` / `@include` leaves out do not count: the response has no such key. A document without
 * `@skip` / `@include` yields the same fragments for every call, so they are built once and shared: the types are read-only.
 */
function collectDeferredFragments(
    document: DocumentNode,
    included: (node: { directives?: ReadonlyArray<DirectiveNode> }) => boolean,
    active: (node: InlineFragmentNode | FragmentSpreadNode) => boolean
): ReadonlyMap<string, DeferredFragment> {
    const index = indexOf(document);
    if (index.unconditional) return index.unconditional;
    const { fragments } = index;
    /** Collects the fields of the object level of `set` into `keys`, and the labels of its `@defer` fragments into `children`. */
    const collect = (set: SelectionSetNode, keys: Set<string>, children: string[]) => {
        for (const selection of set.selections) {
            if (!included(selection)) continue;
            if (selection.kind === Kind.FIELD) keys.add(selection.alias?.value ?? selection.name.value);
            else if (isDeferDirective(selection) && active(selection)) {
                const child = labelOf(selection);
                if (child !== undefined) children.push(child);
            } else {
                const inner = selection.kind === Kind.INLINE_FRAGMENT ? selection : fragments.get(selection.name.value);
                if (inner) collect(inner.selectionSet, keys, children);
            }
        }
    };
    const registered = new Map<string, { keys: string[]; children: string[]; selectionSet: SelectionSetNode }>();
    for (const { label, selectionSet } of index.defers) {
        const keys = new Set<string>();
        const children: string[] = [];
        collect(selectionSet, keys, children);
        registered.set(label, { keys: [...keys], children, selectionSet });
    }
    /** Every fragment nested below `children` at any depth, once each. */
    const descendants = (children: string[], seen: Set<string>): Array<DeferredFragment['nested'][number]> =>
        children.flatMap((child) => {
            const entry = registered.get(child);
            if (!entry || seen.has(child)) return [];
            seen.add(child);
            return [{ label: child, keys: entry.keys }, ...descendants(entry.children, seen)];
        });
    const result = new Map<string, DeferredFragment>();
    for (const [label, { keys, children, selectionSet }] of registered) {
        result.set(label, { keys, nested: descendants(children, new Set()), selectionSet });
    }
    if (!index.conditional) index.unconditional = result;
    return result;
}

/** Whether the `if` argument of a `@stream` / `@skip` / `@include` directive is true: a variable is read from the variables, then its default; a missing value counts as true. */
const conditionHolds = (
    directive: DirectiveNode,
    variables: Obj | undefined,
    defaults: ReadonlyMap<string, unknown>
): boolean => {
    const value = directive.arguments?.find((argument) => argument.name.value === 'if')?.value;
    if (!value) return true;
    if (value.kind === Kind.BOOLEAN) return value.value;
    if (value.kind === Kind.VARIABLE) {
        const name = value.name.value;
        return (variables && Object.hasOwn(variables, name) ? variables[name] : (defaults.get(name) ?? true)) !== false;
    }
    return true;
};

/** Reads and writes the child of a node while the walk runs; the tree redirects fields that are still staged. */
interface NodeAccess {
    read: (node: Obj, key: string | number) => unknown;
    write: (node: Obj, key: string | number, value: unknown) => void;
}

const plainAccess: NodeAccess = { read: (node, key) => node[key as string], write: setOwn };

type OnStream = (parent: Obj, key: string | number, field: FieldNode) => void;

/**
 * Walks `set` over delivered data and calls `onStream` for every list at a field selected with an enabled `@stream`,
 * after the items of that list were walked. Selections are followed by response key, through fragments of any kind.
 */
function createStreamWalker(document: DocumentNode, operationName: string | undefined, variables: Obj | undefined) {
    const operation = getOperationAST(document, operationName);
    const { fragments, hasStreams } = indexOf(document);
    const defaults = defaultsOf(document, operationName);
    const walk = (set: SelectionSetNode, node: Obj, onStream: OnStream, access: NodeAccess = plainAccess) => {
        for (const selection of set.selections) {
            if (selection.kind !== Kind.FIELD) {
                const inner = selection.kind === Kind.INLINE_FRAGMENT ? selection : fragments.get(selection.name.value);
                if (inner) walk(inner.selectionSet, node, onStream, access);
                continue;
            }
            const key = selection.alias?.value ?? selection.name.value;
            const value = access.read(node, key);
            const into = selection.selectionSet;
            if (Array.isArray(value)) {
                if (into) {
                    value.forEach((item) => isRecord(item) && walk(into, item, onStream, access));
                }
                if (isStreamField(selection, variables, defaults)) onStream(node, key, selection);
            } else if (into && isRecord(value)) walk(into, value, onStream, access);
        }
    };
    return {
        hasStreams,
        active: (node: InlineFragmentNode | FragmentSpreadNode) =>
            Boolean(node.directives?.some((d) => d.name.value === 'defer' && conditionHolds(d, variables, defaults))),
        /** Whether the `@skip` / `@include` of a selection keep it in the response. */
        included: (node: { directives?: ReadonlyArray<DirectiveNode> }) =>
            (node.directives ?? []).every(
                (directive) =>
                    (directive.name.value !== 'include' || conditionHolds(directive, variables, defaults)) &&
                    (directive.name.value !== 'skip' || !conditionHolds(directive, variables, defaults))
            ),
        /** Walks the whole operation over the initial data. */
        root: (data: Obj, onStream: OnStream) => {
            if (operation) walk(operation.selectionSet, data, onStream);
        },
        walk,
    };
}

type StreamWalker = ReturnType<typeof createStreamWalker>;

const isStreamField = (field: FieldNode, variables: Obj | undefined, defaults: ReadonlyMap<string, unknown>) => {
    const directive = field.directives?.find((candidate) => candidate.name.value === 'stream');
    return !!directive && conditionHolds(directive, variables, defaults);
};

/** The settlable behind a field a `@defer` fragment delivers, with the response key of the field. */
interface Field extends Settlable<unknown> {
    key: string;
}

/** A promise standing in for a field a `@defer` fragment delivers. */
interface Placeholder {
    settlable: Field;
    /** The delivered value once it is in the tree; later parts merge into it. */
    value?: object;
    /** The delivered value while the part is still being shaped; it settles the promise afterwards. */
    staged?: unknown;
}

/**
 * Builds the loader data from the parts of one delivery. Every object and list of the data is registered under its
 * response path, so a later part finds its target by path even when it sits behind a promise. Data a later part
 * delivers is shaped the same way as the initial data: `@stream` lists, also inside `@defer` fragments and streamed
 * items, become `Streamed` values before the promises that hold them settle.
 */
function createTree(
    deferred: ReadonlyMap<string, DeferredFragment>,
    walker: StreamWalker,
    policy: 'throw' | 'return',
    toThrown: (e: GraphQLError[]) => Error
) {
    const nodes = new Map<string, object>();
    const pendings = new Map<string, PendingState>();
    type Rejectable = Pick<Settlable<unknown>, 'reject' | 'settled'>;
    const settlables: Rejectable[] = [];
    const placeholders = new WeakMap<Promise<unknown>, Placeholder>();
    const errors: GraphQLError[] = [];
    /** Response keys are GraphQL names, so they never contain a dot and never start with a digit: the join is unambiguous. */
    const pathKey = (path: Path) => path.join('.');
    /**
     * Placeholders created ahead of their pending delivery, for the fields of `@defer` fragments nested in an announced
     * one at the same object level. Keyed by object path and label; the nested delivery adopts them when it is announced.
     */
    const reserved = new Map<string, Field[]>();
    const reservedKey = (path: Path, label: string) => `${pathKey(path)}|${label}`;
    const fragmentOf = (state: PendingState) => deferred.get(state.label ?? '');

    const open = <T>(): Settlable<T> => {
        const created = settlable<T>();
        settlables.push(created);
        return created;
    };

    /**
     * Applies the errors of a part: under `'throw'` they reject through `reject`, which returns whether a promise was left
     * to take them, and the errors no promise took are collected for `completed`. Under `'return'` they are collected.
     * Returns whether a promise was rejected.
     */
    const report = (list: ReadonlyArray<GraphQLError> | undefined, reject: (reason: Error) => boolean) => {
        if (!list?.length) return false;
        if (policy === 'return') {
            errors.push(...list);
            return false;
        }
        const rejected = reject(toThrown([...list]));
        if (!rejected) errors.push(...list);
        return rejected;
    };

    /** Rejects the promises of `fields` that are still open; returns whether there was one. */
    const rejectOpen = (fields: ReadonlyArray<Rejectable>, reason: Error) => {
        const pending = fields.filter((field) => !field.settled);
        pending.forEach((field) => field.reject(reason));
        return pending.length > 0;
    };

    // A part can announce child deliveries before its patches introduce their parents. Index only
    // these missing paths, so N patches never require N scans of all pending deliveries.
    const waiting = new Map<string, string[]>();
    const ready: string[] = [];
    // Match initial and staged lists by identity while the walker visits their item selections.
    const stagedStreams = new WeakMap<object, string>();
    function register(path: Path, node: object) {
        const key = pathKey(path);
        nodes.set(key, node);
        const ids = waiting.get(key);
        if (ids) {
            waiting.delete(key);
            if (Array.isArray(node)) stagedStreams.set(node, ids[0]);
            for (const id of ids) ready.push(id);
        }
    }

    /** Scalars need no path or registry entry. */
    function shapeChild(value: unknown, parent: Path, key: string | number): unknown {
        return typeof value === 'object' && value !== null ? shape(value, [...parent, key]) : value;
    }

    function shape(value: unknown, path: Path): unknown {
        if (Array.isArray(value)) {
            const list = value.map((item, index) => shapeChild(item, path, index));
            register(path, list);
            return list;
        }
        if (!isRecord(value)) return value;
        const copy: Obj = {};
        for (const key of Object.keys(value)) {
            const item = value[key];
            setOwn(copy, key, shapeChild(item, path, key));
        }
        register(path, copy);
        return copy;
    }

    /** The placeholder behind a field whose delivered value is still being shaped. */
    const stagedAt = (node: Obj, key: string | number) => {
        const existing = node[key as string];
        const placeholder = existing instanceof Promise ? placeholders.get(existing) : undefined;
        return placeholder?.staged === undefined ? undefined : placeholder;
    };
    const stagedAccess: NodeAccess = {
        read: (node, key) => {
            const placeholder = stagedAt(node, key);
            return placeholder ? placeholder.staged : node[key as string];
        },
        write: (node, key, value) => {
            const placeholder = stagedAt(node, key);
            if (placeholder) placeholder.staged = value;
            else setOwn(node, key, value);
        },
    };

    /**
     * Merges delivered data into the object or list already in the tree. A promise that receives its value is not
     * settled yet: it is collected in `staged` and settles once the value has its final shape.
     */
    function merge(target: Obj, incoming: Obj, path: Path, staged: Placeholder[]) {
        for (const [key, value] of Object.entries(incoming)) {
            // A response key can be `__proto__`: only an own property is a child of `target`.
            const existing = Object.hasOwn(target, key) ? target[key] : undefined;
            const placeholder = existing instanceof Promise ? placeholders.get(existing) : undefined;
            if (placeholder) {
                if (placeholder.value === undefined && placeholder.staged === undefined) {
                    const shaped = shapeChild(value, path, key);
                    if (isRecord(shaped)) placeholder.value = shaped;
                    placeholder.staged = shaped;
                    staged.push(placeholder);
                } else if (isRecord(value) && placeholder.value)
                    merge(placeholder.value as Obj, value, [...path, key], staged);
            } else if (existing === undefined) setOwn(target, key, shapeChild(value, path, key));
            else if (isRecord(existing) && isRecord(value) && Array.isArray(existing) === Array.isArray(value))
                merge(existing, value, [...path, key], staged);
        }
    }

    /** Turns the list at `key` of `parent` into the open stream of `state`. */
    function openStream(state: PendingState, parent: Obj, key: string | number, write: NodeAccess['write']) {
        const list = parent[key as string];
        if (!Array.isArray(list)) return;
        state.armed = true;
        state.tail = open();
        state.size = list.length;
        write(parent, key, { items: list, next: state.tail.promise });
    }

    /** Prepares a pending delivery as soon as the object it targets is in the tree. */
    function arm(state: PendingState) {
        const node = nodes.get(pathKey(state.path));
        if (!node) return;
        if (Array.isArray(node)) {
            const parent = nodes.get(pathKey(state.path.slice(0, -1))) as Obj;
            openStream(state, parent, state.path.at(-1) as string | number, setOwn);
            return;
        }
        state.armed = true;
        const placeholder = (key: string) => {
            const field: Field = Object.assign(open<unknown>(), { key });
            placeholders.set(field.promise, { settlable: field });
            setOwn(node, key, field.promise);
            return field;
        };
        const own = reservedKey(state.path, state.label ?? '');
        state.fields.push(...(reserved.get(own) ?? []));
        reserved.delete(own);
        const fragment = fragmentOf(state);
        for (const key of fragment?.keys ?? []) {
            if (!Object.hasOwn(node, key)) state.fields.push(placeholder(key));
        }
        // Nested fragments deliver later, but their fields belong to the object now.
        for (const { label, keys } of fragment?.nested ?? []) {
            const list = keys.filter((key) => !Object.hasOwn(node, key)).map(placeholder);
            if (list.length) reserved.set(reservedKey(state.path, label), list);
        }
    }

    /** Removes and returns the placeholders of the fragments nested in a pending delivery's fragment that no delivery adopted. */
    const takeUnadopted = (state: PendingState) =>
        (fragmentOf(state)?.nested ?? []).flatMap(({ label }) => {
            const key = reservedKey(state.path, label);
            const fields = reserved.get(key) ?? [];
            reserved.delete(key);
            return fields;
        });

    // Index only on failure. Each row then searches just its own fragments in announcement order.
    let byPath: Map<string, Set<PendingState>> | undefined;
    function indexPending(index: Map<string, Set<PendingState>>, state: PendingState) {
        const key = pathKey(state.path);
        const siblings = index.get(key);
        if (siblings) siblings.add(state);
        else index.set(key, new Set([state]));
    }

    /** Passes a failed field to the first pending fragment still delivering it at the same object. */
    function handOver(field: Field, failed: PendingState) {
        if (!byPath) {
            byPath = new Map();
            for (const state of pendings.values()) indexPending(byPath, state);
        }
        for (const other of byPath.get(pathKey(failed.path)) ?? []) {
            if (fragmentOf(other)?.keys.includes(field.key)) {
                other.fields.push(field);
                return true;
            }
        }
        return false;
    }

    function announce(pending: ReadonlyArray<PendingEntry> | undefined, walkInitial = false) {
        for (const { id, path, label } of pending ?? []) {
            const state: PendingState = { path, label, armed: false, fields: [], size: 0 };
            pendings.set(id, state);
            if (byPath) indexPending(byPath, state);
            // Keep initial lists intact until the walker has visited nested streams and recorded
            // the item selection needed to shape subsequent chunks.
            if (walkInitial) {
                const node = nodes.get(pathKey(path));
                if (Array.isArray(node)) {
                    stagedStreams.set(node, id);
                    continue;
                }
            }
            arm(state);
            if (!state.armed) {
                const key = pathKey(path);
                const ids = waiting.get(key);
                if (ids) ids.push(id);
                else waiting.set(key, [id]);
            }
        }
    }

    /**
     * Gives the lists that `@stream` selects their final shape: the open stream of the pending delivery that targets
     * them, or a finished one when the list fits into `initialCount`. Records the item selection of open streams.
     */
    const shapeStream =
        (access: NodeAccess): OnStream =>
        (parent, key, field) => {
            const list = access.read(parent, key) as unknown[];
            const id = stagedStreams.get(list);
            const state = id === undefined ? undefined : pendings.get(id);
            if (!state) {
                access.write(parent, key, { items: list, next: Promise.resolve(null) });
                return;
            }
            state.selection = field.selectionSet;
            // A staged list is reached through the access, so open the stream on a view of the parent.
            const view: Obj = { [key]: list };
            openStream(state, view, key, setOwn);
            access.write(parent, key, view[key as string]);
        };

    function apply(part: Part) {
        announce(part.pending);
        report(part.errors, (reason) => rejectOpen(settlables, reason));
        for (const entry of part.incremental ?? []) {
            const state = pendings.get(entry.id);
            if (!state) continue;
            if ('items' in entry) {
                const { tail } = state;
                if (!tail) {
                    // The stream failed at an earlier chunk: later chunks are dropped, their errors are not.
                    errors.push(...(entry.errors ?? []));
                    continue;
                }
                if (
                    report(entry.errors, (reason) => {
                        tail.reject(reason);
                        return true;
                    })
                ) {
                    // The stream fails at this chunk: its `next` rejected, and the chunks that follow are dropped.
                    state.tail = undefined;
                    continue;
                }
                const items = entry.items.map((item, index) => shapeChild(item, state.path, state.size + index));
                if (state.selection) {
                    const selection = state.selection;
                    items.forEach((item) => {
                        if (isRecord(item)) walker.walk(selection, item, shapeStream(plainAccess));
                    });
                }
                state.size += items.length;
                const next = open<Chunk | null>();
                tail.resolve({ items, next: next.promise });
                state.tail = next;
            } else {
                const path = entry.subPath ? [...state.path, ...entry.subPath] : state.path;
                const target = nodes.get(pathKey(path));
                report(entry.errors, (reason) => rejectOpen(state.fields, reason));
                if (isRecord(target)) {
                    const staged: Placeholder[] = [];
                    merge(target, entry.data, path, staged);
                    const selectionSet = fragmentOf(state)?.selectionSet;
                    if (walker.hasStreams && selectionSet)
                        walker.walk(selectionSet, target, shapeStream(stagedAccess), stagedAccess);
                    for (const placeholder of staged) {
                        placeholder.settlable.resolve(placeholder.staged);
                        placeholder.staged = undefined;
                    }
                }
            }
            // The whole patch must be visible before opening child streams. The walker may
            // already have opened a stream on a staged list while merging this patch.
            for (const id of ready) {
                const child = pendings.get(id);
                if (child && !child.armed) arm(child);
            }
            ready.length = 0;
        }
        for (const { id, errors: failed } of part.completed ?? []) {
            const state = pendings.get(id);
            if (!state) continue;
            pendings.delete(id);
            if (byPath) {
                const key = pathKey(state.path);
                const siblings = byPath.get(key);
                if (siblings?.delete(state) && !siblings.size) byPath.delete(key);
            }
            // A failed fragment never announces the fragments nested in it, so their fields settle with it. A field
            // another fragment still delivers goes to that fragment and is not failed.
            const fields = failed?.length ? [...state.fields, ...takeUnadopted(state)] : state.fields;
            const own = failed?.length ? fields.filter((field) => !handOver(field, state)) : fields;
            report(failed, (reason) => {
                const rejected = rejectOpen(own, reason);
                state.tail?.reject(reason);
                return rejected || !!state.tail;
            });
            for (const field of own) if (!field.settled) field.resolve(undefined);
            state.tail?.resolve(null);
        }
    }

    return {
        errors,
        start(data: Obj | null | undefined, pending: ReadonlyArray<PendingEntry>) {
            const shaped = data ? (shape(data, []) as Obj) : null;
            announce(pending, walker.hasStreams);
            if (walker.hasStreams && shaped) walker.root(shaped, shapeStream(plainAccess));
            return shaped;
        },
        apply,
        /** The delivery ended: whatever was announced and never delivered settles empty. */
        finish() {
            for (const state of pendings.values()) {
                state.fields.forEach((field) => field.resolve(undefined));
                state.tail?.resolve(null);
            }
            for (const fields of reserved.values()) fields.forEach((field) => field.resolve(undefined));
            reserved.clear();
        },
        /** Rejects everything still open. */
        fail(reason: Error) {
            for (const created of settlables) created.reject(reason);
        },
    };
}

/**
 * Settles with `work`, or rejects as soon as `signal` aborts (a resolver may ignore the signal). A value `work` produces
 * after the abort is handed to `discard`, so its resources can be released.
 */
function untilAborted<T>(signal: AbortSignal, work: Promise<T>, discard: (late: T) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        let aborted = false;
        const onAbort = () => {
            aborted = true;
            reject(toError(signal.reason));
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
        work.then((value) => (aborted ? discard(value) : resolve(value)), reject).finally(() =>
            signal.removeEventListener('abort', onAbort)
        );
    });
}

const closeStream = (results: IncrementalResults['subsequentResults']) => {
    void Promise.resolve(results.return?.()).catch(noop);
};

interface DeliveryPlan {
    incremental: boolean;
    groups: Array<[string, string[]]>;
    children: Map<string, DeliveryPlan>;
    streams: Set<string>;
}

/** Only the assembler sees per-field promises. Group the selected fields by their active directive
 * at each response path. Never attach a late patch to the object returned as initial data. */
function projectDelivery(
    document: DocumentNode,
    operationName: string | undefined,
    variables: Obj | undefined,
    walker: StreamWalker,
    source: unknown
): { data: unknown; deferred: unknown } {
    const { fragments, conditional, plans } = indexOf(document);
    const defaults = defaultsOf(document, operationName);
    const operation = getOperationAST(document, operationName);
    if (!operation || !isRecord(source)) return { data: source, deferred: null };

    // Register a handler immediately, even for a branch a loader never reads.
    function observe<T>(promise: Promise<T>) {
        promise.catch(noop);
        return promise;
    }
    type Branch = { set: SelectionSetNode; enabled: boolean };
    function plan(sets: Branch[]): DeliveryPlan {
        const groups = new Map<string, Set<string>>();
        const streams = new Set<string>();
        const children = new Map<string, DeliveryPlan>();
        const fields = new Map<string, Branch[]>();
        let incremental = false;
        function collect(set: SelectionSetNode, owner?: Set<string>, enabled = true) {
            for (const selection of set.selections) {
                // Literal exclusions are also absent from generated types. Variable exclusions
                // still need the same streamed item shape across executions.
                if (
                    selection.directives?.some((directive) => {
                        const name = directive.name.value;
                        if (name !== 'skip' && name !== 'include') return false;
                        const condition = directive.arguments?.find((arg) => arg.name.value === 'if')?.value;
                        return condition?.kind === Kind.BOOLEAN && condition.value === (name === 'skip');
                    })
                )
                    continue;
                const included = enabled && walker.included(selection);
                // Keep the response path even when every label below it is switched off.
                if (
                    selection.directives?.some((d) => {
                        if (d.name.value !== 'defer' && d.name.value !== 'stream') return false;
                        const condition = d.arguments?.find((arg) => arg.name.value === 'if')?.value;
                        return condition?.kind !== Kind.BOOLEAN || condition.value;
                    })
                )
                    incremental = true;
                if (selection.kind === Kind.FIELD) {
                    const key = selection.alias?.value ?? selection.name.value;
                    if (included) owner?.add(key);
                    if (included && isStreamField(selection, variables, defaults)) streams.add(key);
                    if (selection.selectionSet) {
                        const branches = fields.get(key) ?? [];
                        branches.push({ set: selection.selectionSet, enabled: included });
                        fields.set(key, branches);
                    }
                    continue;
                }
                const body = selection.kind === Kind.INLINE_FRAGMENT ? selection : fragments.get(selection.name.value);
                if (!body) continue;

                const label = labelOf(selection);
                if (included && label !== undefined && walker.active(selection)) {
                    const keys = groups.get(label) ?? new Set<string>();
                    groups.set(label, keys);
                    collect(body.selectionSet, keys);
                } else collect(body.selectionSet, owner, included);
            }
        }
        for (const { set, enabled } of sets) collect(set, undefined, enabled);
        for (const [key, nested] of fields) {
            const child = plan(nested);
            if (child.incremental) children.set(key, child);
        }
        return {
            incremental: incremental || children.size > 0,
            groups: Array.from(groups, ([label, keys]) => [label, Array.from(keys)]),
            children,
            streams,
        };
    }

    interface View {
        data: unknown;
        deferred: unknown;
    }
    function split(value: unknown, selection: DeliveryPlan): View {
        if (Array.isArray(value)) {
            const items = value.map((item) => split(item, selection));
            return { data: items.map((item) => item.data), deferred: items.map((item) => item.deferred) };
        }
        if (!isRecord(value)) return { data: value, deferred: null };
        const data: Obj = {};
        const deferred: Obj = {};
        // Leaf fragments can read the original placeholders directly. Only a deferred object
        // with nested selections needs a separate promise for its projected data.
        let projected: Map<string, Promise<unknown>> | undefined;
        for (const key of Object.keys(value)) {
            const field = value[key];
            const child = selection.children.get(key);
            if (selection.streams.has(key)) {
                // A stream inside a deferred fragment becomes available when its parent field arrives.
                const project = (chunk: unknown): unknown => {
                    if (!child || !isRecord(chunk) || !Array.isArray(chunk.items)) return chunk;
                    return {
                        items: chunk.items.map((item) => (item === null ? null : split(item, child))),
                        next: observe(Promise.resolve(chunk.next).then(project)),
                    };
                };
                if (field instanceof Promise) {
                    setOwn(deferred, key, observe(field.then(project)));
                } else setOwn(deferred, key, project(field));
            } else if (field instanceof Promise) {
                if (child) {
                    const view = field.then((result) => split(result, child));
                    setOwn(deferred, key, observe(view.then((result) => result.deferred)));
                    (projected ??= new Map()).set(key, observe(view.then((result) => result.data)));
                }
            } else if (child) {
                const view = split(field, child);
                setOwn(data, key, view.data);
                setOwn(deferred, key, view.deferred);
            } else setOwn(data, key, field);
        }
        for (const [label, keys] of selection.groups) {
            if (Object.hasOwn(deferred, label))
                throw new Error(`The @defer label "${label}" conflicts with a deferred response path.`);
            const fields = keys.map((key) => {
                if (Object.hasOwn(data, key)) return data[key];
                return projected?.get(key) ?? (Object.hasOwn(value, key) ? value[key] : undefined);
            });
            // No async mapper per field. Wait for the stream handle too, but keep it out of the payload.
            const payload = Promise.all(fields).then((resolved) => {
                const result: Obj = {};
                keys.forEach((key, i) => {
                    if (!selection.streams.has(key)) setOwn(result, key, resolved[i]);
                });
                return result;
            });
            setOwn(deferred, label, observe(payload));
        }
        return { data, deferred };
    }
    let selection = plans.get(operationName);
    if (!selection) {
        selection = plan([{ set: operation.selectionSet, enabled: true }]);
        if (!conditional) plans.set(operationName, selection);
    }
    return split(source, selection);
}

/** Creates the executor loaders and actions call: `execute({ request, context }, { query, variables })`. */
export function createInProcessExecutor<THost, TServices>(
    engine: Engine<TServices>,
    options: InProcessExecutorOptions<THost, TServices>
) {
    return createFieldExecutor(engine, options, projectDelivery);
}

/** Internal assembler entry point for exercising patch ownership independently of the public projection. */
export function createFieldExecutor<THost, TServices>(
    engine: Engine<TServices>,
    { createContext, toThrown = (errors) => errors[0] as GraphQLError }: InProcessExecutorOptions<THost, TServices>,
    project?: typeof projectDelivery
): InProcessExecutor<THost> {
    // A document is validated and labelled once per executor: generated documents are module constants, so the entries stay valid.
    const validated = new WeakMap<DocumentNode, ReadonlyArray<GraphQLError>>();
    const labelled = new WeakMap<DocumentNode, DocumentNode>();
    const incremental = new WeakSet<DocumentNode>();
    const labelOnce = (document: DocumentNode) => {
        const known = labelled.get(document);
        if (known) return known;
        const result = labelDefers(document);
        labelled.set(document, result);
        visit(result, {
            Directive(node) {
                if (node.name.value !== 'defer' && node.name.value !== 'stream') return undefined;
                incremental.add(result);
                return BREAK;
            },
        });
        return result;
    };
    const validateOnce = (document: DocumentNode) => {
        const known = validated.get(document);
        if (known) return known;
        const errors = engine.validate(document);
        validated.set(document, errors);
        return errors;
    };

    return async function executeInProcess<
        TData,
        TVariables,
        TPolicy extends ErrorPolicy = 'throw',
        TDeferred = Record<string, never>,
    >(
        args: InProcessArgs<THost>,
        operation: InProcessOperation<TData, TVariables, TPolicy, TDeferred>
    ): Promise<InProcessResult<TData, TPolicy, TDeferred>> {
        const policy = operation.errorPolicy ?? 'throw';
        const { request } = args;
        const contextValue = createContext(args);
        const { signal } = contextValue;
        signal.throwIfAborted();
        const failed = (errors: ReadonlyArray<GraphQLError>) => {
            if (policy === 'throw') throw toThrown(errors);
            return { data: null as TData, deferred: null as TDeferred, errors, completed: Promise.resolve(errors) };
        };

        const { query, variables, operationName } = operation;
        const invalid = validateOnce(query);
        if (invalid.length) return failed(invalid);
        const definition = getOperationAST(query, operationName);
        if (definition?.operation === 'mutation' && ['GET', 'HEAD'].includes(request.method)) {
            return failed([new GraphQLError(`Mutations are not allowed in ${request.method} requests.`)]);
        }

        const document = labelOnce(query);
        const result = await untilAborted(
            signal,
            engine.executeIncrementally({
                schema: engine.schema,
                document,
                variableValues: variables as Obj | undefined,
                operationName,
                contextValue,
            }),
            (late) => {
                if ('initialResult' in late) closeStream(late.subsequentResults);
            }
        );
        const initial = 'initialResult' in result ? result.initialResult : result;
        const subsequent = 'initialResult' in result ? result.subsequentResults : undefined;
        if (initial.errors?.length && policy === 'throw') {
            if (subsequent) closeStream(subsequent);
            throw toThrown(initial.errors);
        }

        // A document without `@defer` / `@stream` and a result without later parts need no tree: the data is final.
        if (!subsequent && !incremental.has(document)) {
            const data = (initial.data ? plainCopy(initial.data) : null) as TData;
            return {
                data,
                deferred: (data === null ? null : {}) as TDeferred,
                ...(initial.errors && { errors: initial.errors }),
                completed: Promise.resolve(initial.errors ?? []),
            };
        }
        const walker = createStreamWalker(document, operationName, variables as Obj | undefined);
        const tree = createTree(
            collectDeferredFragments(document, walker.included, walker.active),
            walker,
            policy,
            toThrown
        );
        const data = tree.start(
            initial.data,
            (initial as { pending?: ReadonlyArray<PendingEntry> }).pending ?? []
        ) as TData;
        let view;
        try {
            view = project?.(document, operationName, variables as Obj | undefined, walker, data);
        } catch (error) {
            if (subsequent) closeStream(subsequent);
            tree.fail(toError(error));
            throw error;
        }
        const base = {
            data: (view ? view.data : data) as TData,
            deferred: (view ? view.deferred : {}) as TDeferred,
            ...(initial.errors && { errors: initial.errors }),
        };
        if (!subsequent) return { ...base, completed: Promise.resolve(initial.errors ?? []) };

        const completed = (async () => {
            let stop!: () => void;
            const stopped = new Promise<null>((resolve) => {
                stop = () => resolve(null);
            });
            const onAbort = () => {
                tree.fail(toError(signal.reason));
                closeStream(subsequent);
                stop();
            };
            if (signal.aborted) onAbort();
            else signal.addEventListener('abort', onAbort, { once: true });
            try {
                for (
                    let next = await Promise.race([subsequent.next(), stopped]);
                    next && !next.done;
                    next = await Promise.race([subsequent.next(), stopped])
                ) {
                    tree.apply(next.value);
                }
                tree.finish();
            } catch (error) {
                closeStream(subsequent);
                tree.fail(toError(error));
            } finally {
                signal.removeEventListener('abort', onAbort);
            }
            return [...(initial.errors ?? []), ...tree.errors];
        })();
        return { ...base, completed };
    };
}
