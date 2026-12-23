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
 * The effect types file: `GraphqlEffects`, the interface of effect names and payloads, generated from the object of
 * effect handlers. A handler is the code that applies an effect (a changed basket, new tokens) to the request, so the
 * handlers lead and the contract follows: the payload type of a handler is the type of its second parameter, written
 * out in the handler. The file is read syntactically, without type checking, so generating takes milliseconds
 * whatever the handlers import.
 *
 * Reads the handlers module and the modules it takes handlers from; writes nothing (the caller writes the text).
 */
import { existsSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import {
    Node,
    Project,
    ts,
    type ArrowFunction,
    type ExportSpecifier,
    type FunctionDeclaration,
    type FunctionExpression,
    type Identifier,
    type ImportSpecifier,
    type MethodDeclaration,
    type ParameterDeclaration,
    type SourceFile,
    type VariableDeclaration,
} from 'ts-morph';

/** The effect types output. */
export interface GraphqlEffectTypesOptions {
    /** The file the types are written to, relative to the project root. Owned by the generator. */
    file: string;
    /**
     * The object of effect handlers the types are read from: the module (relative to the project root) and the name of
     * the exported object, for example `{ module: 'src/graphql/execute/effects.server.ts', export: 'effectHandlers' }`.
     * Every entry is `name: (context, payload: Type) => …`, written inline or as a function declared in or imported
     * from another module; the object may be wrapped in `satisfies`, `as` or parentheses. The payload type needs an
     * annotation; a handler without a second parameter has the payload type `void`.
     */
    handlers: { module: string; export: string };
    /**
     * A tsconfig (relative to the project root) whose `paths` and `baseUrl` resolve the module specifiers of handlers
     * that are imported from another module. Not needed when the handlers are written inline or imported by relative
     * path.
     */
    tsconfig?: string;
}

/** What `readEffectTypes` needs: the options, the project root and the generated-file header. */
export interface EffectTypesInput extends GraphqlEffectTypesOptions {
    root: string;
    header: string;
}

/** The name of the generated interface. */
const INTERFACE_NAME = 'GraphqlEffects';

/** The name under which a module exports its default. */
const DEFAULT_EXPORT = 'default';

/** The name an import or export specifier binds in its own module: the alias when there is one. */
const localName = (specifier: ImportSpecifier | ExportSpecifier): string =>
    specifier.getAliasNode()?.getText() ?? specifier.getName();

type FunctionLike = ArrowFunction | FunctionExpression | FunctionDeclaration | MethodDeclaration;

/** A declaration a name leads to, in the module that holds it. */
interface Declaration {
    file: SourceFile;
    node: VariableDeclaration | FunctionLike;
}

interface ImportBinding {
    kind: 'named' | 'default' | 'namespace';
    /** The name the module exports; the local name for `default` and `namespace`. */
    imported: string;
    /** The specifier, as written in the generated file. */
    module: string;
}

interface LocalDeclaration {
    file: SourceFile;
    position: number;
    text: string;
}

const posix = (path: string) => path.split(sep).join('/');

/** Strips the wrappers that do not change what an expression is. */
function unwrap(node: Node): Node {
    let current = node;
    while (
        Node.isParenthesizedExpression(current) ||
        Node.isAsExpression(current) ||
        Node.isSatisfiesExpression(current) ||
        Node.isTypeAssertion(current) ||
        Node.isNonNullExpression(current)
    )
        current = current.getExpression();
    return current;
}

const isFunctionLike = (node: Node | undefined): node is FunctionLike =>
    node !== undefined &&
    (Node.isArrowFunction(node) ||
        Node.isFunctionExpression(node) ||
        Node.isFunctionDeclaration(node) ||
        Node.isMethodDeclaration(node));

/** The names `infer` declares in a type. */
function inferredNames(node: ts.Node, names = new Set<string>()): Set<string> {
    if (ts.isInferTypeNode(node)) names.add(node.typeParameter.name.text);
    ts.forEachChild(node, (child) => inferredNames(child, names));
    return names;
}

/** Whether `node` declares a type parameter called `name` that is in scope inside it. */
function declaresTypeParameter(node: ts.Node, name: string): boolean {
    const { typeParameters } = node as ts.Node & { typeParameters?: ts.NodeArray<ts.TypeParameterDeclaration> };
    if (typeParameters?.some((parameter) => parameter.name.text === name)) return true;
    if (ts.isMappedTypeNode(node)) return node.typeParameter.name.text === name;
    return ts.isConditionalTypeNode(node) && inferredNames(node.extendsType).has(name);
}

/**
 * Tells how a name used in a type refers to something the module declares: a type name (`Basket`,
 * `shapes.Basket`) or the operand of `typeof`. Names inside `import('…').A.B` and property names are no references.
 */
function referenceKind(identifier: Identifier): 'type' | 'typeof' | undefined {
    let top: Node = identifier;
    let parent = top.getParent();
    while (
        (Node.isQualifiedName(parent) && parent.getLeft() === top) ||
        (Node.isPropertyAccessExpression(parent) && parent.getExpression() === top)
    ) {
        top = parent;
        parent = top.getParent();
    }
    if (Node.isTypeReference(parent) && parent.getTypeName() === top) return 'type';
    if (Node.isExpressionWithTypeArguments(parent) && parent.getExpression() === top) return 'type';
    if (Node.isTypeQuery(parent) && parent.getExprName() === top) return 'typeof';
    return undefined;
}

class EffectTypeReader {
    private readonly project: Project;
    private readonly options: ts.CompilerOptions;
    private readonly outputDirectory: string;
    /** What each name in the generated file stands for. */
    private readonly names = new Map<string, { source: string; binding?: ImportBinding }>();
    private readonly locals: LocalDeclaration[] = [];
    private readonly fileOrder: SourceFile[] = [];
    /** The effect being read, named in every error. */
    private effect: string | undefined;

    constructor(
        private readonly root: string,
        file: string,
        tsconfig: string | undefined
    ) {
        this.outputDirectory = dirname(resolve(root, file));
        this.options = this.readCompilerOptions(tsconfig);
        this.project = new Project({
            skipAddingFilesFromTsConfig: true,
            skipFileDependencyResolution: true,
            compilerOptions: this.options,
        });
    }

    private readCompilerOptions(tsconfig: string | undefined): ts.CompilerOptions {
        if (!tsconfig) return {};
        const path = resolve(this.root, tsconfig);
        if (!existsSync(path)) throw new Error(`tsconfig ${tsconfig} does not exist`);
        const config = ts.readConfigFile(path, (file) => ts.sys.readFile(file));
        // The files the tsconfig includes are not needed, and listing them is the slow part.
        const host = { ...ts.sys, readDirectory: () => [] };
        return ts.parseJsonConfigFileContent(config.config, host, dirname(path)).options;
    }

    private fail(message: string): never {
        throw new Error(this.effect === undefined ? message : `Effect "${this.effect}": ${message}`);
    }

    private display(file: SourceFile): string {
        return posix(relative(this.root, file.getFilePath()));
    }

    private open(path: string): SourceFile {
        return this.project.getSourceFile(path) ?? this.project.addSourceFileAtPath(path);
    }

    private resolveModule(specifier: string, from: SourceFile): SourceFile {
        const resolved = ts.resolveModuleName(specifier, from.getFilePath(), this.options, ts.sys).resolvedModule;
        if (!resolved) this.fail(`cannot resolve "${specifier}" from ${this.display(from)}`);
        return this.open(resolved.resolvedFileName);
    }

    /** A specifier as the generated file has to write it: relative ones are made relative to its directory. */
    private rewriteSpecifier(specifier: string, from: SourceFile): string {
        if (!specifier.startsWith('.')) return specifier;
        const target = resolve(dirname(from.getFilePath()), specifier);
        const path = posix(relative(this.outputDirectory, target));
        return path.startsWith('.') ? path : `./${path}`;
    }

    /**
     * Finds the declaration a name stands for in a module: a top-level variable or function, or what an import or a
     * re-export of the module leads to.
     */
    private findDeclaration(file: SourceFile, name: string, visited = new Set<string>()): Declaration | undefined {
        const key = `${file.getFilePath()}#${name}`;
        if (visited.has(key)) return undefined;
        visited.add(key);
        const node = file.getVariableDeclaration(name) ?? file.getFunction(name);
        if (node) return { file, node };
        if (name === DEFAULT_EXPORT) {
            const direct = this.findDefaultExport(file, visited);
            if (direct) return direct;
        }
        for (const declaration of file.getImportDeclarations()) {
            if (declaration.getDefaultImport()?.getText() === name)
                return this.findDeclaration(
                    this.resolveModule(declaration.getModuleSpecifierValue(), file),
                    DEFAULT_EXPORT,
                    visited
                );
            const specifier = declaration.getNamedImports().find((entry) => localName(entry) === name);
            if (specifier)
                return this.findDeclaration(
                    this.resolveModule(declaration.getModuleSpecifierValue(), file),
                    specifier.getName(),
                    visited
                );
        }
        for (const declaration of file.getExportDeclarations()) {
            const from = declaration.getModuleSpecifierValue();
            const named = declaration.getNamedExports();
            if (!from) {
                const local = named.find((candidate) => localName(candidate) === name);
                if (local) return this.findDeclaration(file, local.getName(), visited);
                continue;
            }
            if (named.length) {
                const entry = named.find((candidate) => localName(candidate) === name);
                if (entry) return this.findDeclaration(this.resolveModule(from, file), entry.getName(), visited);
            } else if (!declaration.getNamespaceExport() && name !== DEFAULT_EXPORT) {
                // `export *` never re-exports the default.
                const found = this.findDeclaration(this.resolveModule(from, file), name, visited);
                if (found) return found;
            }
        }
        return undefined;
    }

    /** What `export default` leads to in a module: a function declaration, a function expression or a named declaration. */
    private findDefaultExport(file: SourceFile, visited: Set<string>): Declaration | undefined {
        const declared = file.getFunctions().find((candidate) => candidate.isDefaultExport());
        if (declared) return { file, node: declared };
        const assignment = file.getExportAssignment((candidate) => !candidate.isExportEquals());
        const value = assignment && unwrap(assignment.getExpression());
        if (isFunctionLike(value)) return { file, node: value };
        if (value && Node.isIdentifier(value)) return this.findDeclaration(file, value.getText(), visited);
        return undefined;
    }

    /** The function a handler stands for: written in place, or named and declared in or imported into the module. */
    private toFunction(file: SourceFile, node: Node | undefined): { file: SourceFile; fn: FunctionLike } | undefined {
        const value = node && unwrap(node);
        if (isFunctionLike(value)) return { file, fn: value };
        if (!value || !Node.isIdentifier(value)) return undefined;
        const found = this.findDeclaration(file, value.getText());
        if (!found) return undefined;
        const declared = Node.isVariableDeclaration(found.node)
            ? (() => {
                  const initializer = found.node.getInitializer();
                  return initializer && unwrap(initializer);
              })()
            : found.node;
        return isFunctionLike(declared) ? { file: found.file, fn: declared } : undefined;
    }

    /** The object literal of the handlers declaration. */
    private handlersObject(module: string, exportName: string) {
        const path = resolve(this.root, module);
        if (!existsSync(path)) throw new Error(`${module} does not exist`);
        const file = this.open(path);
        const found = this.findDeclaration(file, exportName);
        if (!found) throw new Error(`${exportName} is not declared in ${module}`);
        const initializer = Node.isVariableDeclaration(found.node) ? found.node.getInitializer() : undefined;
        const object = initializer && unwrap(initializer);
        if (!object || !Node.isObjectLiteralExpression(object))
            throw new Error(`${exportName} must be an object literal`);
        return { file: found.file, object };
    }

    /**
     * Writes a type out the way the generated file needs it, and records what it refers to: the imports it needs and
     * the type declarations of the same module it uses, which are copied.
     */
    private collect(file: SourceFile, node: Node): string {
        const start = node.getStart();
        const edits: { start: number; end: number; text: string }[] = [];
        const visit = (child: Node) => {
            if (Node.isImportTypeNode(child)) {
                // The argument of an import type is always a string literal.
                const literal = child.getArgument();
                const text = literal.getText();
                const quote = text[0];
                edits.push({
                    start: literal.getStart() - start,
                    end: literal.getEnd() - start,
                    text: `${quote}${this.rewriteSpecifier(text.slice(1, -1), file)}${quote}`,
                });
            }
            if (Node.isIdentifier(child)) {
                const kind = referenceKind(child);
                if (kind) this.reference(file, node, child, kind);
            }
            child.forEachChild(visit);
        };
        visit(node);
        let text = node.getText();
        for (const edit of edits.sort((a, b) => b.start - a.start))
            text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
        return text;
    }

    /** Whether a type parameter of the declaration the name is used in, or of the handler, is the name's meaning. */
    private isTypeParameter(root: Node, identifier: Identifier): boolean {
        const name = identifier.getText();
        let inside = true;
        for (let ancestor: Node | undefined = identifier.getParent(); ancestor; ancestor = ancestor.getParent()) {
            if (declaresTypeParameter(ancestor.compilerNode, name)) {
                if (!inside)
                    this.fail(
                        `the payload uses the type parameter ${name} of its handler, which a generated type cannot have`
                    );
                return true;
            }
            if (ancestor === root) inside = false;
        }
        return false;
    }

    private reference(file: SourceFile, root: Node, identifier: Identifier, kind: 'type' | 'typeof') {
        const name = identifier.getText();
        if (this.isTypeParameter(root, identifier)) return;
        if (name === INTERFACE_NAME)
            this.fail(`${INTERFACE_NAME} is the type this file generates; a payload cannot refer to it`);
        const importBinding = this.importBinding(file, name);
        if (importBinding)
            return this.claim(name, importBinding.module, importBinding, `import from "${importBinding.module}"`);
        if (kind === 'typeof') {
            if (
                file.getVariableDeclaration(name) ||
                file.getFunction(name) ||
                file.getClass(name) ||
                file.getEnum(name)
            )
                this.fail(
                    `typeof ${name} refers to a value declared in ${this.display(file)}; import it from a module`
                );
            return;
        }
        const declarations = [...file.getTypeAliases(), ...file.getInterfaces()].filter(
            (entry) => entry.getName() === name
        );
        if (file.getEnum(name))
            this.fail(
                `${name} is an enum, which is a value and cannot be copied; declare it in a module the payload imports`
            );
        if (file.getClass(name))
            this.fail(
                `${name} is a class, which is a value and cannot be copied; declare it in a module the payload imports`
            );
        if (!declarations.length) return;
        const source = `declared in ${this.display(file)}`;
        if (this.claim(name, source, undefined, source) === 'known') return;
        if (!this.fileOrder.includes(file)) this.fileOrder.push(file);
        for (const declaration of declarations) {
            const docs = declaration.getJsDocs().map((doc) => doc.getText());
            this.locals.push({
                file,
                position: declaration.getStart(),
                text: [...docs, this.collect(file, declaration)].join('\n'),
            });
        }
    }

    /** Records that `name` stands for something in the generated file; two different things under one name fail. */
    private claim(
        name: string,
        source: string,
        binding: ImportBinding | undefined,
        description: string
    ): 'new' | 'known' {
        const known = this.names.get(name);
        if (!known) {
            this.names.set(name, { source, binding });
            return 'new';
        }
        if (known.source !== source || JSON.stringify(known.binding) !== JSON.stringify(binding))
            this.fail(`${name} is used for two different types: ${known.source} and ${description}`);
        return 'known';
    }

    private importBinding(file: SourceFile, name: string): ImportBinding | undefined {
        for (const declaration of file.getImportDeclarations()) {
            const module = this.rewriteSpecifier(declaration.getModuleSpecifierValue(), file);
            if (declaration.getDefaultImport()?.getText() === name) return { kind: 'default', imported: name, module };
            if (declaration.getNamespaceImport()?.getText() === name)
                return { kind: 'namespace', imported: name, module };
            const named = declaration.getNamedImports().find((entry) => localName(entry) === name);
            if (named) return { kind: 'named', imported: named.getName(), module };
        }
        return undefined;
    }

    private payloadType(file: SourceFile, parameter: ParameterDeclaration | undefined): string {
        if (!parameter) return 'void';
        if (parameter.isRestParameter()) this.fail('the payload must not be a rest parameter');
        const typeNode = parameter.getTypeNode();
        if (!typeNode) this.fail('the payload parameter needs a type annotation');
        const text = this.collect(file, typeNode);
        if (!parameter.hasQuestionToken() && !parameter.hasInitializer()) return text;
        const needsParentheses =
            Node.isFunctionTypeNode(typeNode) ||
            Node.isConstructorTypeNode(typeNode) ||
            Node.isConditionalTypeNode(typeNode);
        return `${needsParentheses ? `(${text})` : text} | undefined`;
    }

    /** The doc comments in front of a handler, indented as members of the interface. */
    private docOf(property: Node): string[] {
        return property
            .getLeadingCommentRanges()
            .map((range) => range.getText())
            .filter((comment) => comment.startsWith('/**'))
            .flatMap((comment) =>
                comment.split('\n').map((line, index) => `    ${index === 0 ? '' : ' '}${line.trim()}`)
            );
    }

    /** The absolute paths of the files opened so far, in the separators of the host (ts-morph always uses `/`). */
    filesRead(): string[] {
        return this.project.getSourceFiles().map((file) => resolve(file.getFilePath()));
    }

    read({ handlers, header }: Pick<EffectTypesInput, 'handlers' | 'header'>): string {
        const { file, object } = this.handlersObject(handlers.module, handlers.export);
        const members: string[] = [];
        for (const property of object.getProperties()) {
            if (Node.isSpreadAssignment(property))
                throw new Error(
                    `spread entries cannot be read; list every handler in the ${handlers.export} object itself`
                );
            const nameNode = property.getNameNode();
            if (Node.isComputedPropertyName(nameNode))
                throw new Error(`computed names cannot be read: ${nameNode.getText()}`);
            this.effect = nameNode.getText();
            const target = Node.isPropertyAssignment(property)
                ? this.toFunction(file, property.getInitializer())
                : Node.isMethodDeclaration(property)
                  ? { file, fn: property }
                  : Node.isShorthandPropertyAssignment(property)
                    ? this.toFunction(file, property.getNameNode())
                    : undefined;
            if (!target) this.fail('the handler is not a function');
            const type = this.payloadType(target.file, target.fn.getParameters()[1]);
            members.push(...this.docOf(property), `    ${this.effect}: ${type};`);
            this.effect = undefined;
        }
        return this.render(header, members);
    }

    private render(header: string, members: string[]): string {
        const modules = new Map<string, { lines: string[]; named: string[] }>();
        for (const [local, { binding }] of this.names) {
            if (!binding) continue;
            const entry = modules.get(binding.module) ?? { lines: [], named: [] };
            modules.set(binding.module, entry);
            if (binding.kind === 'default') entry.lines.push(`import type ${local} from '${binding.module}';`);
            else if (binding.kind === 'namespace')
                entry.lines.push(`import type * as ${local} from '${binding.module}';`);
            else entry.named.push(binding.imported === local ? local : `${binding.imported} as ${local}`);
        }
        const imports = [...modules]
            .sort(([a], [b]) => Number(a > b) - Number(a < b))
            .flatMap(([module, { lines, named }]) => [
                ...lines.sort(),
                ...(named.length ? [`import type { ${named.sort().join(', ')} } from '${module}';`] : []),
            ]);
        const order = (file: SourceFile) => this.fileOrder.indexOf(file);
        const locals = [...this.locals]
            .sort((a, b) => order(a.file) - order(b.file) || a.position - b.position)
            .map((entry) => entry.text);
        const blocks = [
            imports.join('\n'),
            ...locals,
            `export interface ${INTERFACE_NAME} {\n${members.map((line) => `${line}\n`).join('')}}`,
        ];
        return `${header}\n${blocks.filter(Boolean).join('\n\n')}\n`;
    }
}

/**
 * Reads the effect types file from the handlers, and tells which files it was read from, so a watcher knows when to
 * generate again.
 * @param input - The project root, the handlers, the file the text is written to (its directory decides how relative
 * module specifiers are written) and the header.
 * @returns The text, and the absolute paths of the handlers module and of every module the reader opened.
 * @throws {Error} When the handlers module or declaration is missing or not an object literal, a handler cannot be
 * read, or a payload type refers to something that cannot be written to the generated file.
 */
export function readEffectTypes(input: EffectTypesInput): Promise<{ text: string; files: string[] }> {
    return Promise.resolve().then(() => {
        const reader = new EffectTypeReader(input.root, input.file, input.tsconfig);
        return { text: reader.read(input), files: reader.filesRead() };
    });
}
