import { dirname, relative, resolve, sep } from "node:path";
import { existsSync } from "node:fs";
import { Node, Project, ts } from "ts-morph";

//#region src/graphql/generate-effect-types.ts
/** The name of the generated interface. */
const INTERFACE_NAME = "GraphqlEffects";
/** The name under which a module exports its default. */
const DEFAULT_EXPORT = "default";
/** The name an import or export specifier binds in its own module: the alias when there is one. */
const localName = (specifier) => specifier.getAliasNode()?.getText() ?? specifier.getName();
const posix$1 = (path$1) => path$1.split(sep).join("/");
/** Strips the wrappers that do not change what an expression is. */
function unwrap(node) {
	let current = node;
	while (Node.isParenthesizedExpression(current) || Node.isAsExpression(current) || Node.isSatisfiesExpression(current) || Node.isTypeAssertion(current) || Node.isNonNullExpression(current)) current = current.getExpression();
	return current;
}
const isFunctionLike = (node) => node !== void 0 && (Node.isArrowFunction(node) || Node.isFunctionExpression(node) || Node.isFunctionDeclaration(node) || Node.isMethodDeclaration(node));
/** The names `infer` declares in a type. */
function inferredNames(node, names = /* @__PURE__ */ new Set()) {
	if (ts.isInferTypeNode(node)) names.add(node.typeParameter.name.text);
	ts.forEachChild(node, (child) => inferredNames(child, names));
	return names;
}
/** Whether `node` declares a type parameter called `name` that is in scope inside it. */
function declaresTypeParameter(node, name) {
	const { typeParameters } = node;
	if (typeParameters?.some((parameter) => parameter.name.text === name)) return true;
	if (ts.isMappedTypeNode(node)) return node.typeParameter.name.text === name;
	return ts.isConditionalTypeNode(node) && inferredNames(node.extendsType).has(name);
}
/**
* Tells how a name used in a type refers to something the module declares: a type name (`Basket`,
* `shapes.Basket`) or the operand of `typeof`. Names inside `import('…').A.B` and property names are no references.
*/
function referenceKind(identifier) {
	let top = identifier;
	let parent = top.getParent();
	while (Node.isQualifiedName(parent) && parent.getLeft() === top || Node.isPropertyAccessExpression(parent) && parent.getExpression() === top) {
		top = parent;
		parent = top.getParent();
	}
	if (Node.isTypeReference(parent) && parent.getTypeName() === top) return "type";
	if (Node.isExpressionWithTypeArguments(parent) && parent.getExpression() === top) return "type";
	if (Node.isTypeQuery(parent) && parent.getExprName() === top) return "typeof";
}
var EffectTypeReader = class {
	project;
	options;
	outputDirectory;
	/** What each name in the generated file stands for. */
	names = /* @__PURE__ */ new Map();
	locals = [];
	fileOrder = [];
	/** The effect being read, named in every error. */
	effect;
	constructor(root, file, tsconfig) {
		this.root = root;
		this.outputDirectory = dirname(resolve(root, file));
		this.options = this.readCompilerOptions(tsconfig);
		this.project = new Project({
			skipAddingFilesFromTsConfig: true,
			skipFileDependencyResolution: true,
			compilerOptions: this.options
		});
	}
	readCompilerOptions(tsconfig) {
		if (!tsconfig) return {};
		const path$1 = resolve(this.root, tsconfig);
		if (!existsSync(path$1)) throw new Error(`tsconfig ${tsconfig} does not exist`);
		const config = ts.readConfigFile(path$1, (file) => ts.sys.readFile(file));
		const host = {
			...ts.sys,
			readDirectory: () => []
		};
		return ts.parseJsonConfigFileContent(config.config, host, dirname(path$1)).options;
	}
	fail(message) {
		throw new Error(this.effect === void 0 ? message : `Effect "${this.effect}": ${message}`);
	}
	display(file) {
		return posix$1(relative(this.root, file.getFilePath()));
	}
	open(path$1) {
		return this.project.getSourceFile(path$1) ?? this.project.addSourceFileAtPath(path$1);
	}
	resolveModule(specifier, from) {
		const resolved = ts.resolveModuleName(specifier, from.getFilePath(), this.options, ts.sys).resolvedModule;
		if (!resolved) this.fail(`cannot resolve "${specifier}" from ${this.display(from)}`);
		return this.open(resolved.resolvedFileName);
	}
	/** A specifier as the generated file has to write it: relative ones are made relative to its directory. */
	rewriteSpecifier(specifier, from) {
		if (!specifier.startsWith(".")) return specifier;
		const target = resolve(dirname(from.getFilePath()), specifier);
		const path$1 = posix$1(relative(this.outputDirectory, target));
		return path$1.startsWith(".") ? path$1 : `./${path$1}`;
	}
	/**
	* Finds the declaration a name stands for in a module: a top-level variable or function, or what an import or a
	* re-export of the module leads to.
	*/
	findDeclaration(file, name, visited = /* @__PURE__ */ new Set()) {
		const key = `${file.getFilePath()}#${name}`;
		if (visited.has(key)) return void 0;
		visited.add(key);
		const node = file.getVariableDeclaration(name) ?? file.getFunction(name);
		if (node) return {
			file,
			node
		};
		if (name === DEFAULT_EXPORT) {
			const direct = this.findDefaultExport(file, visited);
			if (direct) return direct;
		}
		for (const declaration of file.getImportDeclarations()) {
			if (declaration.getDefaultImport()?.getText() === name) return this.findDeclaration(this.resolveModule(declaration.getModuleSpecifierValue(), file), DEFAULT_EXPORT, visited);
			const specifier = declaration.getNamedImports().find((entry) => localName(entry) === name);
			if (specifier) return this.findDeclaration(this.resolveModule(declaration.getModuleSpecifierValue(), file), specifier.getName(), visited);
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
				const found = this.findDeclaration(this.resolveModule(from, file), name, visited);
				if (found) return found;
			}
		}
	}
	/** What `export default` leads to in a module: a function declaration, a function expression or a named declaration. */
	findDefaultExport(file, visited) {
		const declared = file.getFunctions().find((candidate) => candidate.isDefaultExport());
		if (declared) return {
			file,
			node: declared
		};
		const assignment = file.getExportAssignment((candidate) => !candidate.isExportEquals());
		const value = assignment && unwrap(assignment.getExpression());
		if (isFunctionLike(value)) return {
			file,
			node: value
		};
		if (value && Node.isIdentifier(value)) return this.findDeclaration(file, value.getText(), visited);
	}
	/** The function a handler stands for: written in place, or named and declared in or imported into the module. */
	toFunction(file, node) {
		const value = node && unwrap(node);
		if (isFunctionLike(value)) return {
			file,
			fn: value
		};
		if (!value || !Node.isIdentifier(value)) return void 0;
		const found = this.findDeclaration(file, value.getText());
		if (!found) return void 0;
		const declared = Node.isVariableDeclaration(found.node) ? (() => {
			const initializer = found.node.getInitializer();
			return initializer && unwrap(initializer);
		})() : found.node;
		return isFunctionLike(declared) ? {
			file: found.file,
			fn: declared
		} : void 0;
	}
	/** The object literal of the handlers declaration. */
	handlersObject(module, exportName) {
		const path$1 = resolve(this.root, module);
		if (!existsSync(path$1)) throw new Error(`${module} does not exist`);
		const file = this.open(path$1);
		const found = this.findDeclaration(file, exportName);
		if (!found) throw new Error(`${exportName} is not declared in ${module}`);
		const initializer = Node.isVariableDeclaration(found.node) ? found.node.getInitializer() : void 0;
		const object = initializer && unwrap(initializer);
		if (!object || !Node.isObjectLiteralExpression(object)) throw new Error(`${exportName} must be an object literal`);
		return {
			file: found.file,
			object
		};
	}
	/**
	* Writes a type out the way the generated file needs it, and records what it refers to: the imports it needs and
	* the type declarations of the same module it uses, which are copied.
	*/
	collect(file, node) {
		const start = node.getStart();
		const edits = [];
		const visit = (child) => {
			if (Node.isImportTypeNode(child)) {
				const literal = child.getArgument();
				const text$1 = literal.getText();
				const quote = text$1[0];
				edits.push({
					start: literal.getStart() - start,
					end: literal.getEnd() - start,
					text: `${quote}${this.rewriteSpecifier(text$1.slice(1, -1), file)}${quote}`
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
		for (const edit of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
		return text;
	}
	/** Whether a type parameter of the declaration the name is used in, or of the handler, is the name's meaning. */
	isTypeParameter(root, identifier) {
		const name = identifier.getText();
		let inside = true;
		for (let ancestor = identifier.getParent(); ancestor; ancestor = ancestor.getParent()) {
			if (declaresTypeParameter(ancestor.compilerNode, name)) {
				if (!inside) this.fail(`the payload uses the type parameter ${name} of its handler, which a generated type cannot have`);
				return true;
			}
			if (ancestor === root) inside = false;
		}
		return false;
	}
	reference(file, root, identifier, kind) {
		const name = identifier.getText();
		if (this.isTypeParameter(root, identifier)) return;
		if (name === INTERFACE_NAME) this.fail(`${INTERFACE_NAME} is the type this file generates; a payload cannot refer to it`);
		const importBinding = this.importBinding(file, name);
		if (importBinding) return this.claim(name, importBinding.module, importBinding, `import from "${importBinding.module}"`);
		if (kind === "typeof") {
			if (file.getVariableDeclaration(name) || file.getFunction(name) || file.getClass(name) || file.getEnum(name)) this.fail(`typeof ${name} refers to a value declared in ${this.display(file)}; import it from a module`);
			return;
		}
		const declarations = [...file.getTypeAliases(), ...file.getInterfaces()].filter((entry) => entry.getName() === name);
		if (file.getEnum(name)) this.fail(`${name} is an enum, which is a value and cannot be copied; declare it in a module the payload imports`);
		if (file.getClass(name)) this.fail(`${name} is a class, which is a value and cannot be copied; declare it in a module the payload imports`);
		if (!declarations.length) return;
		const source = `declared in ${this.display(file)}`;
		if (this.claim(name, source, void 0, source) === "known") return;
		if (!this.fileOrder.includes(file)) this.fileOrder.push(file);
		for (const declaration of declarations) {
			const docs = declaration.getJsDocs().map((doc) => doc.getText());
			this.locals.push({
				file,
				position: declaration.getStart(),
				text: [...docs, this.collect(file, declaration)].join("\n")
			});
		}
	}
	/** Records that `name` stands for something in the generated file; two different things under one name fail. */
	claim(name, source, binding, description) {
		const known = this.names.get(name);
		if (!known) {
			this.names.set(name, {
				source,
				binding
			});
			return "new";
		}
		if (known.source !== source || JSON.stringify(known.binding) !== JSON.stringify(binding)) this.fail(`${name} is used for two different types: ${known.source} and ${description}`);
		return "known";
	}
	importBinding(file, name) {
		for (const declaration of file.getImportDeclarations()) {
			const module = this.rewriteSpecifier(declaration.getModuleSpecifierValue(), file);
			if (declaration.getDefaultImport()?.getText() === name) return {
				kind: "default",
				imported: name,
				module
			};
			if (declaration.getNamespaceImport()?.getText() === name) return {
				kind: "namespace",
				imported: name,
				module
			};
			const named = declaration.getNamedImports().find((entry) => localName(entry) === name);
			if (named) return {
				kind: "named",
				imported: named.getName(),
				module
			};
		}
	}
	payloadType(file, parameter) {
		if (!parameter) return "void";
		if (parameter.isRestParameter()) this.fail("the payload must not be a rest parameter");
		const typeNode = parameter.getTypeNode();
		if (!typeNode) this.fail("the payload parameter needs a type annotation");
		const text = this.collect(file, typeNode);
		if (!parameter.hasQuestionToken() && !parameter.hasInitializer()) return text;
		return `${Node.isFunctionTypeNode(typeNode) || Node.isConstructorTypeNode(typeNode) || Node.isConditionalTypeNode(typeNode) ? `(${text})` : text} | undefined`;
	}
	/** The doc comments in front of a handler, indented as members of the interface. */
	docOf(property) {
		return property.getLeadingCommentRanges().map((range) => range.getText()).filter((comment) => comment.startsWith("/**")).flatMap((comment) => comment.split("\n").map((line, index) => `    ${index === 0 ? "" : " "}${line.trim()}`));
	}
	/** The absolute paths of the files opened so far, in the separators of the host (ts-morph always uses `/`). */
	filesRead() {
		return this.project.getSourceFiles().map((file) => resolve(file.getFilePath()));
	}
	read({ handlers, header }) {
		const { file, object } = this.handlersObject(handlers.module, handlers.export);
		const members = [];
		for (const property of object.getProperties()) {
			if (Node.isSpreadAssignment(property)) throw new Error(`spread entries cannot be read; list every handler in the ${handlers.export} object itself`);
			const nameNode = property.getNameNode();
			if (Node.isComputedPropertyName(nameNode)) throw new Error(`computed names cannot be read: ${nameNode.getText()}`);
			this.effect = nameNode.getText();
			const target = Node.isPropertyAssignment(property) ? this.toFunction(file, property.getInitializer()) : Node.isMethodDeclaration(property) ? {
				file,
				fn: property
			} : Node.isShorthandPropertyAssignment(property) ? this.toFunction(file, property.getNameNode()) : void 0;
			if (!target) this.fail("the handler is not a function");
			const type = this.payloadType(target.file, target.fn.getParameters()[1]);
			members.push(...this.docOf(property), `    ${this.effect}: ${type};`);
			this.effect = void 0;
		}
		return this.render(header, members);
	}
	render(header, members) {
		const modules = /* @__PURE__ */ new Map();
		for (const [local, { binding }] of this.names) {
			if (!binding) continue;
			const entry = modules.get(binding.module) ?? {
				lines: [],
				named: []
			};
			modules.set(binding.module, entry);
			if (binding.kind === "default") entry.lines.push(`import type ${local} from '${binding.module}';`);
			else if (binding.kind === "namespace") entry.lines.push(`import type * as ${local} from '${binding.module}';`);
			else entry.named.push(binding.imported === local ? local : `${binding.imported} as ${local}`);
		}
		const imports = [...modules].sort(([a], [b]) => Number(a > b) - Number(a < b)).flatMap(([module, { lines, named }]) => [...lines.sort(), ...named.length ? [`import type { ${named.sort().join(", ")} } from '${module}';`] : []]);
		const order = (file) => this.fileOrder.indexOf(file);
		const locals = [...this.locals].sort((a, b) => order(a.file) - order(b.file) || a.position - b.position).map((entry) => entry.text);
		return `${header}\n${[
			imports.join("\n"),
			...locals,
			`export interface ${INTERFACE_NAME} {\n${members.map((line) => `${line}\n`).join("")}}`
		].filter(Boolean).join("\n\n")}\n`;
	}
};
/**
* Reads the effect types file from the handlers, and tells which files it was read from, so a watcher knows when to
* generate again.
* @param input - The project root, the handlers, the file the text is written to (its directory decides how relative
* module specifiers are written) and the header.
* @returns The text, and the absolute paths of the handlers module and of every module the reader opened.
* @throws {Error} When the handlers module or declaration is missing or not an object literal, a handler cannot be
* read, or a payload type refers to something that cannot be written to the generated file.
*/
function readEffectTypes(input) {
	return Promise.resolve().then(() => {
		const reader = new EffectTypeReader(input.root, input.file, input.tsconfig);
		return {
			text: reader.read(input),
			files: reader.filesRead()
		};
	});
}

//#endregion
export { readEffectTypes };
//# sourceMappingURL=generate-effect-types.js.map