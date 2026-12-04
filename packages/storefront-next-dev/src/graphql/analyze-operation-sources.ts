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
 * Document analysis shared by type generation and the manifest: assembles each named operation with its transitive
 * fragments, validates it against the schema, and derives the identity of those that can run over HTTP.
 * It performs no I/O and executes no resolvers.
 */
import {
    type DefinitionNode,
    type DocumentNode,
    type FragmentDefinitionNode,
    GraphQLError,
    Kind,
    NoUnusedFragmentsRule,
    type OperationDefinitionNode,
    parse,
    type GraphQLSchema,
    Source,
    specifiedRules,
    validate,
    visit,
} from 'graphql';
import { compareText } from './compare-text';
import { identifyOperation } from './operations-manifest';
import { isPortableRelativePath } from './paths';

/** GraphQL text and its project-relative path, used in diagnostics. */
export interface OperationSource {
    /** Project-relative POSIX path of the `.graphql` / `.gql` file, or of the TypeScript file holding an inline call. */
    file: string;
    /** The file's contents, or the exact literal of an inline `gql('…')` call. */
    text: string;
    /** 1-based line on which the literal of an inline call opens. */
    line?: number;
    /** Whether the text comes from an inline `gql('…')` call; it then holds exactly one operation. */
    inline?: boolean;
    /** Import specifier of the `gql` module an inline call was imported from; it selects the output tree the call belongs to. */
    module?: string;
    /**
     * The document a Codegen document transform made of the text. It is analyzed in place of the text, which stays the
     * identity of the source. A diagnostic carries a position only when the document's nodes have locations.
     */
    document?: DocumentNode;
}

/**
 * How an inline operation relates to the `gql` modules of one output tree.
 * @param source - The operation's source.
 * @param modules - Import specifiers of the tree's `gql` modules.
 * @returns `owned`: the call was imported from one of the tree's modules, so a failure of the tree is the call's.
 * `member`: the operation is part of the tree's `gql.ts`, which also holds inline calls that have no module.
 */
export function inlineMembership(source: OperationSource, modules: readonly string[]) {
    const owned = Boolean(source.inline) && source.module !== undefined && modules.includes(source.module);
    return { owned, member: owned || (Boolean(source.inline) && source.module === undefined) };
}

/**
 * A definition twice: `node` carries no locations and is what generated modules embed; `located` carries them and is
 * what validation and diagnostics use (for a transformed document, the locations its nodes kept).
 */
interface Located<T> {
    node: T;
    located: T;
    source: OperationSource;
}

/** Names a source in diagnostics: the file, followed by the line for an inline call. */
const where = ({ file, line }: OperationSource) => (line ? `${file}:${line}` : file);

/** Raises a diagnostic prefixed with the source file (and the line of an inline call); `options.cause` keeps the error it wraps. */
export function failOperationSource(source: OperationSource, message: string, options?: ErrorOptions): never {
    throw new Error(`${where(source)}: ${message}`, options);
}

/** Maps each parsed text to the source it came from, so a validation error can name the file that holds its node. */
type Owners = Map<Source, OperationSource>;

interface Position {
    line: number;
    column: number;
}

/**
 * Formats a position as ` (line L, column C)`. `line` is the line of the file: for an inline call it is the line
 * on which the literal opens plus the line within the text, which is exact unless the literal holds an escape that
 * adds or removes a line break (`\n` in a quoted string, a backslash before a line break in a template). `column` is
 * the column within that line of the text. `owner` is named (` (in FILE, line L, column C)`) when the position lies in a source
 * other than `context`, which happens for errors in a fragment defined elsewhere.
 */
function describePosition(position: Position, owner: OperationSource, context: OperationSource): string {
    const line = owner.inline && owner.line ? owner.line + position.line - 1 : position.line;
    return ` (${owner === context ? '' : `in ${owner.file}, `}line ${line}, column ${position.column})`;
}

/**
 * The message of a syntax or validation error followed by its position. Errors stem from text parsed with locations, so
 * they have a first location (a transformed document has one only where its nodes kept theirs), except the notice graphql-js appends when validation stops at its error limit, which is
 * reported as its message alone. A validation error names the source of its first node when that differs from `context`.
 */
function describeError(error: GraphQLError, context: OperationSource, owners: Owners): string {
    const position = error.locations?.[0];
    if (!position) return error.message;
    const owner = owners.get(error.nodes?.[0]?.loc?.source as Source) ?? context;
    return `${error.message}${describePosition(position, owner, context)}`;
}

/** A copy of a document without the locations of its nodes. */
const withoutLocations = (document: DocumentNode): DocumentNode =>
    JSON.parse(JSON.stringify(document, (key, value: unknown) => (key === 'loc' ? undefined : value))) as DocumentNode;

/**
 * Parses a source twice: without locations for emission, with them for diagnostics. A transformed document is its own
 * located variant, with whatever locations its nodes kept, and the source of those locations is registered as owned by
 * this source.
 */
function parseSource(source: OperationSource, owners: Owners) {
    if (source.document) {
        for (const definition of source.document.definitions)
            if (definition.loc) owners.set(definition.loc.source, source);
        return { plain: withoutLocations(source.document), located: source.document };
    }
    const text = new Source(source.text, source.file);
    owners.set(text, source);
    try {
        return { plain: parse(source.text, { noLocation: true }), located: parse(text) };
    } catch (error) {
        if (error instanceof GraphQLError) failOperationSource(source, describeError(error, source, owners));
        throw error;
    }
}

function fragmentSpreads(node: OperationDefinitionNode | FragmentDefinitionNode): string[] {
    const names: string[] = [];
    visit(node, {
        FragmentSpread(spread) {
            names.push(spread.name.value);
        },
    });
    return names;
}

/**
 * Assembles the root followed by exactly its transitive fragments, deduplicated and sorted by name. `variant` picks the
 * definitions without locations (for emission) or with them (for validation).
 */
function documentFor(
    root: Located<OperationDefinitionNode | FragmentDefinitionNode>,
    fragments: Map<string, Located<FragmentDefinitionNode>>,
    variant: 'node' | 'located'
): DocumentNode {
    const used = new Map<string, FragmentDefinitionNode>();
    const self = root.node.kind === Kind.FRAGMENT_DEFINITION ? root.node.name.value : undefined;
    const pending = fragmentSpreads(root.node);
    for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
        if (used.has(name) || name === self) continue;
        const fragment = fragments.get(name);
        if (!fragment) failOperationSource(root.source, `Unknown fragment "${name}".`);
        used.set(name, fragment[variant]);
        pending.push(...fragmentSpreads(fragment.node));
    }
    const sorted = [...used.keys()].sort().map((name) => used.get(name) as FragmentDefinitionNode);
    return { kind: Kind.DOCUMENT, definitions: [root[variant], ...sorted] };
}

/** Standard validation without the rule that rejects a fragment no operation uses, which is the case under test. */
const FRAGMENT_RULES = specifiedRules.filter((rule) => rule !== NoUnusedFragmentsRule);

/** Names a definition that is neither an operation nor a fragment, e.g. `ObjectTypeDefinition "X"`. */
function describeDefinition(definition: DefinitionNode): string {
    return 'name' in definition && definition.name ? `${definition.kind} "${definition.name.value}"` : definition.kind;
}

/** Module names generated next to the per-operation modules. */
const RESERVED_NAMES = new Set(['index', 'gql']);

/**
 * Analyzes every operation in the sources. Fragments are shared across files.
 * Every fragment is validated: those an operation uses with that operation, the others on their own together with the
 * fragments they spread.
 *
 * Diagnostics from syntax and validation errors end in ` (line L, column C)`, the position of the error within the
 * file (for a source with a `document`, only where its nodes kept their locations); for an inline call the line is the line on which the literal opens plus the line within the text, except
 * for a literal with a line-break escape (`\n` in a quoted string, a backslash before a line break in a template). An error located in a source
 * other than the one reported reads ` (in FILE, line L, column C)`.
 * @param options.schema - Schema the assembled documents are validated against.
 * @param options.sources - Operation and fragment documents, from files or inline calls; analysis sorts a copy by
 * file and line.
 * @returns Named operations with their assembled document (without locations) and identity (a SHA-256 of the printed
 * document), including operations that use `@defer` or `@stream`.
 * @throws {Error} For syntax or schema errors, definitions other than operations and fragments (type system
 * definitions and extensions), anonymous, duplicate (across files and inline calls), reserved or case-clashing
 * operation names, inline texts without exactly one operation, or duplicate or missing fragments.
 */
export function analyzeOperationSources({
    schema,
    sources,
}: {
    schema: GraphQLSchema;
    sources: ReadonlyArray<OperationSource>;
}) {
    const ordered = [...sources].sort((a, b) => compareText(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0));
    const owners: Owners = new Map();
    const operations: Array<Located<OperationDefinitionNode> & { name: string }> = [];
    const fragments = new Map<string, Located<FragmentDefinitionNode>>();
    for (const source of ordered) {
        const { plain, located } = parseSource(source, owners);
        const { definitions } = plain;
        if (source.inline) {
            const found = definitions.filter((definition) => definition.kind === Kind.OPERATION_DEFINITION).length;
            if (found !== 1)
                failOperationSource(
                    source,
                    `An inline GraphQL text must contain exactly one operation, found ${found}.`
                );
        }
        definitions.forEach((definition, index) => {
            const counterpart = located.definitions[index] as DefinitionNode;
            if (definition.kind === Kind.FRAGMENT_DEFINITION) {
                const existing = fragments.get(definition.name.value);
                if (existing)
                    throw new Error(
                        `The fragment "${definition.name.value}" is defined in ${where(existing.source)} and ${where(source)}.`
                    );
                fragments.set(definition.name.value, {
                    node: definition,
                    located: counterpart as FragmentDefinitionNode,
                    source,
                });
            } else if (definition.kind === Kind.OPERATION_DEFINITION) {
                if (!definition.name)
                    failOperationSource(source, 'Every operation needs a name; the name is the generated module.');
                operations.push({
                    node: definition,
                    located: counterpart as OperationDefinitionNode,
                    source,
                    name: definition.name.value,
                });
            } else {
                const start = counterpart.loc?.startToken;
                failOperationSource(
                    source,
                    `Only operations and fragments can be defined, found ${describeDefinition(definition)}.${start ? describePosition(start, source, source) : ''}`
                );
            }
        });
    }
    const byFile = new Map<string, Located<OperationDefinitionNode> & { name: string }>();
    for (const operation of operations) {
        const key = operation.name.toLowerCase();
        if (RESERVED_NAMES.has(key))
            failOperationSource(operation.source, `The operation name "${operation.name}" is reserved.`);
        if (!isPortableRelativePath(`${operation.name}.ts`))
            failOperationSource(
                operation.source,
                `The operation name "${operation.name}" cannot form a portable module filename.`
            );
        const existing = byFile.get(key);
        if (existing)
            throw new Error(
                existing.name === operation.name
                    ? `The operation "${operation.name}" is defined in ${where(existing.source)} and ${where(operation.source)}.`
                    : `The operations "${existing.name}" (${where(existing.source)}) and "${operation.name}" (${where(operation.source)}) differ only in case and would share a file.`
            );
        byFile.set(key, operation);
    }
    const reached = new Set<string>();
    const analyzed = operations.map((operation) => {
        const document = documentFor(operation, fragments, 'node');
        for (const definition of document.definitions)
            if (definition.kind === Kind.FRAGMENT_DEFINITION) reached.add(definition.name.value);
        const errors = validate(schema, documentFor(operation, fragments, 'located'));
        if (errors.length)
            failOperationSource(
                operation.source,
                `${operation.name}: ${errors.map((error) => describeError(error, operation.source, owners)).join('; ')}`
            );
        return {
            node: operation.node,
            source: operation.source,
            name: operation.name,
            document,
            identity: identifyOperation(operation.name, document),
        };
    });
    for (const [name, fragment] of fragments) {
        if (reached.has(name)) continue;
        const errors = validate(schema, documentFor(fragment, fragments, 'located'), FRAGMENT_RULES);
        if (errors.length)
            failOperationSource(
                fragment.source,
                `Fragment "${name}": ${errors.map((error) => describeError(error, fragment.source, owners)).join('; ')}`
            );
    }
    return analyzed;
}

/** An operation with its assembled document and identity, as {@link analyzeOperationSources} returns it. */
export type AnalyzedOperation = ReturnType<typeof analyzeOperationSources>[number];
