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
 * Finds the inline operation placeholders (`gql('…')` and its alias `graphql('…')`) in a TypeScript or TSX module.
 * Named imports from the configured module identify the placeholders; the argument must be one static string. Source
 * discovery and the Vite transform share this analysis, so the operations registered at generation time are exactly
 * the calls replaced at build time. No project code is executed or rewritten here.
 */
import { parse, type ParserPlugin } from '@babel/parser';
import traverseModule, { type Binding, type NodePath } from '@babel/traverse';
import type { CallExpression, ImportDeclaration, ImportSpecifier, Node } from '@babel/types';
import { posix } from 'node:path';

/** Exported names of the generated module that act as the inline placeholder. */
const PLACEHOLDERS: ReadonlySet<string> = new Set(['gql', 'graphql']);

/** The `gql` module of an output tree as written in configuration: one address, or several spellings of it. */
export type ModuleAddresses = string | readonly string[];

/** The addresses as a list: none when omitted. */
export const moduleAddresses = (declared: ModuleAddresses | undefined): string[] =>
    declared === undefined ? [] : [declared].flat();

/** `from` followed by a quoted module specifier; comments may separate them and strings never span lines. */
const FROM_SPECIFIER = /\bfrom(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$))*(?:'([^'\n]*)'|"([^"\n]*)")/g;

const traverse = (traverseModule as unknown as { default: typeof traverseModule }).default || traverseModule;

const portable = (path: string) => path.replace(/\\/g, '/');
const withoutExtension = (path: string) => path.replace(/\.[cm]?[jt]s$/, '');

/**
 * The identity of a configured module address under {@link matchesModule}: two addresses with the same key match the
 * same imports. A `./` address is normalized and loses a trailing JS/TS extension; any other address is its own key.
 */
export const addressKey = (declared: string): string =>
    declared.startsWith('./') ? `./${withoutExtension(posix.normalize(declared))}` : declared;

/**
 * Matches an import specifier against the configured module address, lexically: no package, alias or tsconfig
 * resolution and no file system access.
 * @param specifier - Specifier of an import declaration.
 * @param file - Project-relative POSIX path of the importing file; resolves relative specifiers.
 * @param declared - Either an exact specifier (matched verbatim) or a `./`-prefixed project-relative address, which
 * matches relative imports that resolve to it once a trailing JS/TS extension is ignored.
 */
export function matchesModule(specifier: string, file: string, declared: string): boolean {
    if (!declared.startsWith('./')) return specifier === declared;
    if (!specifier.startsWith('.')) return false;
    const target = posix.join(posix.dirname(portable(file)), portable(specifier));
    return `./${withoutExtension(target)}` === addressKey(declared);
}

/**
 * Cheap lexical pre-filter for {@link analyzeCalls}: a placeholder is reached through an import of the configured
 * module, so a file without such an import is never parsed. Strings and comments that merely resemble an import only
 * add candidates; a specifier with a backslash escape is kept because its cooked value is hidden from raw text.
 * @returns False only when {@link analyzeCalls} is guaranteed to find no placeholders.
 */
export function mayUsePlaceholders(code: string, file: string, declared: string): boolean {
    for (const match of code.matchAll(FROM_SPECIFIER)) {
        const specifier = (match[1] ?? match[2]) as string;
        if (specifier.includes('\\') || matchesModule(specifier, portable(file), declared)) return true;
    }
    return false;
}

/** A placeholder call and the literal text of its argument. */
export interface PlaceholderCall {
    /** The whole `gql('…')` call expression, including its source range. */
    node: CallExpression;
    /** Exact value of the string literal. */
    text: string;
    /** 1-based line on which the literal opens, which differs from the call's line when the argument wraps. */
    textLine: number;
    /** Exported name the call was imported under: `gql` or `graphql`, whatever the local name. */
    name: string;
    /** Import binding of the placeholder, used to drop the import once nothing references it. */
    binding: Binding;
}

/** Steps through parentheses, `as`, `satisfies`, `<T>` assertions and `!` to the inner expression. */
function unwrap(path: NodePath): NodePath {
    while (
        path.isTSAsExpression() ||
        path.isTSTypeAssertion() ||
        path.isTSNonNullExpression() ||
        path.isTSSatisfiesExpression() ||
        path.isParenthesizedExpression()
    )
        path = path.get('expression') as NodePath;
    return path;
}

/** The exported name of a named import, whether written as an identifier or a string literal. */
const importedName = (node: ImportSpecifier) =>
    node.imported.type === 'Identifier' ? node.imported.name : node.imported.value;

/**
 * Parses one module and returns its placeholder calls in traversal order.
 * Recognized: value imports named `gql` or `graphql` (renames and string-literal import names included) from the
 * configured module. Type-only and namespace imports, local aliases and shadowed names are not.
 * @param code - Complete module source; `.tsx` files enable JSX.
 * @param file - Project-relative POSIX path, used for resolving relative imports and in diagnostics.
 * @param declared - Module address; see {@link matchesModule}.
 * @throws {SyntaxError} When the module does not parse.
 * @throws {Error} Prefixed with `file:line:col` when a placeholder import is reassigned or a call does not have
 * exactly one plain string literal (or expression-free template literal) argument.
 */
export function analyzeCalls(code: string, file: string, declared: string): PlaceholderCall[] {
    file = portable(file);
    const plugins: ParserPlugin[] = ['typescript', 'decorators-legacy'];
    if (file.endsWith('.tsx')) plugins.push('jsx');
    const ast = parse(code, { sourceType: 'module', plugins });
    const calls: PlaceholderCall[] = [];
    const fail = (node: CallExpression, message: string): never => {
        const { line, column } = (node.loc as NonNullable<CallExpression['loc']>).start;
        throw new Error(`${file}:${line}:${column + 1}: ${message}`);
    };
    traverse(ast, {
        CallExpression(path) {
            const callee = unwrap(path.get('callee'));
            if (!callee.isIdentifier()) return;
            const binding = callee.scope.getBinding(callee.node.name);
            if (!binding?.path.isImportSpecifier()) return;
            const specifier = binding.path;
            if (specifier.node.importKind === 'type') return;
            const declaration = specifier.parentPath.node as ImportDeclaration;
            const name = importedName(specifier.node);
            if (
                declaration.importKind === 'type' ||
                !PLACEHOLDERS.has(name) ||
                !matchesModule(declaration.source.value, file, declared)
            )
                return;
            // `binding.constant` is false for every import binding (live bindings); recorded reassignments are the signal.
            if (binding.constantViolations.length > 0)
                fail(path.node, `${name} import is reassigned; its operation cannot be analyzed`);
            const args = path.get('arguments');
            const argument = args.length === 1 ? unwrap(args[0] as NodePath).node : undefined;
            const text =
                argument?.type === 'StringLiteral'
                    ? argument.value
                    : argument?.type === 'TemplateLiteral' && argument.expressions.length === 0
                      ? (argument.quasis[0] as (typeof argument.quasis)[number]).value.cooked
                      : undefined;
            if (typeof text !== 'string')
                fail(path.node, `${name}() needs exactly one string literal; template expressions are not supported`);
            const textLine = ((argument as Node).loc as NonNullable<Node['loc']>).start.line;
            calls.push({ node: path.node, text: text as string, textLine, name, binding });
        },
    });
    return calls;
}
