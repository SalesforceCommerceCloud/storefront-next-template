import { o as compareText, u as moduleAddresses } from "./discover-sources.js";
import { join } from "node:path";
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { GraphQLError, Kind, NoUnusedFragmentsRule, Source, getNamedType, isEnumType, isInputObjectType, isListType, isNonNullType, isObjectType, isRequiredInputField, isScalarType, parse, print, printSchema, specifiedRules, typeFromAST, validate, visit } from "graphql";
import { convertFactory } from "@graphql-codegen/visitor-plugin-common";
import { createHash } from "node:crypto";

//#region src/graphql/operation-names.ts
const convertName = convertFactory({});
/**
* @param name - Operation name as written in the document.
* @returns The name of its typed document constant, `<Name>Document`; it does not depend on the operation type.
*/
const documentExportName = (name) => convertName(name, { suffix: "Document" });
/**
* @param name - Operation name as written in the document.
* @param kind - Operation type of the document.
* @returns The names Codegen gives that operation: the whole name is pascal-cased with the suffix appended, split on `_`.
*/
function operationExportNames(name, kind) {
	const type = kind.charAt(0).toUpperCase() + kind.slice(1);
	return {
		result: convertName(name, { suffix: type }),
		variables: convertName(name, { suffix: `${type}Variables` }),
		document: documentExportName(name),
		fetch: convertName(name, { suffix: "Fetch" }),
		id: convertName(name, { suffix: "Id" }),
		persisted: convertName(name, { suffix: "Persisted" })
	};
}

//#endregion
//#region src/graphql/operation-shape.ts
/** Signals a construct the static type model cannot represent; codegen adds operation/source context to this error. */
var UnsupportedOperationError = class extends Error {
	/**
	* Creates the named analysis error without changing its diagnostic text.
	* @param message - Explanation preserved for the generator's source-prefixed diagnostic.
	*/
	constructor(message) {
		super(message);
		this.name = "UnsupportedOperationError";
	}
};
/**
* A scalar the scalar map has no TypeScript type for. Unlike the other unsupported constructs this is a gap in the
* project's configuration, not a limit of the model, so the generator fails on it instead of leaving the operation out.
*/
var UnmappedScalarError = class extends UnsupportedOperationError {
	/** @param name - Name of the scalar without a mapping. */
	constructor(name) {
		super(`The scalar "${name}" has no TypeScript type; add it to the scalar map.`);
		this.name = "UnmappedScalarError";
	}
};
/** Default mappings for GraphQL built-ins and JSON; unknown custom scalars are rejected instead of becoming `any`. */
const DEFAULT_SCALAR_TYPES = {
	String: "string",
	ID: "string",
	Int: "number",
	Float: "number",
	Boolean: "boolean",
	JSON: "unknown"
};
/** Returns the first directive with the exact name, or undefined; duplicate-directive validation belongs upstream. */
function directiveOf(directives, name) {
	return directives?.find((directive) => directive.name.value === name);
}
/** Reads a named directive argument without evaluation or schema defaults; missing arguments return undefined. */
function argumentOf(directive, name) {
	return directive.arguments?.find((argument) => argument.name.value === name);
}
/**
* Classifies an `if` value without runtime variables: absence is `always`, booleans select always/never, and variables
* remain unresolved. Other literal kinds throw `UnsupportedOperationError` with the supplied directive name `where`.
*/
function literalCondition(value, where$1) {
	if (!value) return "always";
	if (value.kind === Kind.BOOLEAN) return value.value ? "always" : "never";
	if (value.kind === Kind.VARIABLE) return "variable";
	throw new UnsupportedOperationError(`${where$1}: the "if" argument must be a boolean or a variable.`);
}
/**
* Combines a node's `@skip` and `@include` conditions: a definite exclusion wins over variable uncertainty, otherwise
* variables produce `variable` and no exclusion produces `always`. Invalid `if` literals propagate analysis errors.
*/
function includeCondition(directives) {
	const skip = directiveOf(directives, "skip");
	const include = directiveOf(directives, "include");
	const conditions = [];
	if (skip) {
		const c = literalCondition(argumentOf(skip, "if")?.value, "@skip");
		conditions.push(c === "always" ? "never" : c === "never" ? "always" : "variable");
	}
	if (include) conditions.push(literalCondition(argumentOf(include, "if")?.value, "@include"));
	if (conditions.includes("never")) return "never";
	return conditions.includes("variable") ? "variable" : "always";
}
/** Reads type text for the exact scalar name; missing mappings throw rather than silently introducing unsafe types. */
function scalarTs(name, scalars) {
	const ts = Object.hasOwn(scalars, name) ? scalars[name] : void 0;
	if (ts === void 0) throw new UnmappedScalarError(name);
	return ts;
}
/**
* Finds the requested operation without validating the document or enforcing single-operation rules.
* @param document - Definitions to search in their existing order; fragments are ignored.
* @param operationName - Truthy name to match exactly; absent/empty names select the first operation.
* @returns The existing operation AST node, without copying or modifying it.
* @throws {UnsupportedOperationError} If the requested operation is missing or there are no operation definitions.
*/
function findOperation(document, operationName) {
	const operations = document.definitions.filter((definition) => definition.kind === Kind.OPERATION_DEFINITION);
	const operation = operationName ? operations.find((op) => op.name?.value === operationName) : operations[0];
	if (!operation) throw new UnsupportedOperationError(`Unknown operation "${operationName ?? ""}".`);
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
function describeOperation({ schema, document, operationName, scalars = DEFAULT_SCALAR_TYPES }) {
	const operation = findOperation(document, operationName);
	const fragments = Object.create(null);
	for (const definition of document.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments[definition.name.value] = definition;
	const root = schema.getRootType(operation.operation);
	if (!root) throw new UnsupportedOperationError(`The schema has no ${operation.operation} type.`);
	const taken = /* @__PURE__ */ new Set();
	const labels = /* @__PURE__ */ new Map();
	visit(document, { Directive(node) {
		const label = argumentOf(node, "label")?.value;
		if ((node.name.value === "defer" || node.name.value === "stream") && label?.kind === Kind.STRING) {
			taken.add(label.value);
			labels.set(node, label.value);
		}
	} });
	let counter = 0;
	visit(document, { Directive(node) {
		if (node.name.value !== "defer" || labels.has(node)) return;
		let label;
		do
			label = `__defer_${counter++}`;
		while (taken.has(label));
		labels.set(node, label);
	} });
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
	function collect(type, selectionSets, collected, into, conditional, chain) {
		const alternatives = conditional && selectionSets.length > 1;
		const selected = alternatives ? /* @__PURE__ */ new Set() : void 0;
		const pending = /* @__PURE__ */ new Map();
		function scan(selectionSet, inherited) {
			for (const selection of selectionSet.selections) {
				const condition = includeCondition(selection.directives);
				if (condition === "never") continue;
				const isConditional = inherited || condition === "variable";
				if (selection.kind === Kind.FIELD) {
					const key = selection.alias?.value ?? selection.name.value;
					if (!isConditional) selected?.add(key);
					const target = into ?? collected.eager;
					const list = target.get(key) ?? [];
					list.push({
						node: selection,
						conditional: alternatives || isConditional
					});
					target.set(key, list);
					continue;
				}
				let body;
				let typeCondition;
				if (selection.kind === Kind.INLINE_FRAGMENT) {
					body = selection.selectionSet;
					typeCondition = selection.typeCondition?.name.value;
				} else {
					const fragment = fragments[selection.name.value];
					if (!fragment) throw new UnsupportedOperationError(`Unknown fragment "${selection.name.value}".`);
					body = fragment.selectionSet;
					typeCondition = fragment.typeCondition.name.value;
				}
				if (typeCondition !== void 0 && typeCondition !== type.name) throw new UnsupportedOperationError(`A fragment on "${typeCondition}" inside "${type.name}": selections on abstract types are not supported.`);
				const defer = directiveOf(selection.directives, "defer");
				const deferCondition = defer ? literalCondition(argumentOf(defer, "if")?.value, "@defer") : "never";
				if (defer && deferCondition !== "never") {
					if (!isConditional || !pending.has(defer)) pending.set(defer, {
						body,
						conditional: isConditional,
						maybe: deferCondition === "variable"
					});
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
			const fields = /* @__PURE__ */ new Map();
			const scope = `defer${scopeCounter++}`;
			const enclosing = [...chain, scope];
			collected.patches.push({
				label: labels.get(defer),
				conditional: entry.conditional,
				scope,
				chain: enclosing,
				maybe: entry.maybe,
				fields
			});
			collect(type, [entry.body], collected, fields, entry.conditional, enclosing);
		}
	}
	/** A field without a selection set or `@stream`: every fragment delivering it delivers the same value. */
	const isLeaf = ({ contributions }) => contributions.every(({ node }) => !node.selectionSet && !directiveOf(node.directives, "stream"));
	/**
	* A single selection supplies all its children whenever the parent exists. With multiple conditional
	* selections, another branch can supply the parent without those children. Mixed conditional and
	* unconditional contributions are rejected in objectShape before descending into the child.
	* Returns the new accumulator, while patch scope allocation remains shared across this operation analysis.
	*/
	function collectNodes(type, nodes) {
		const collected = {
			eager: /* @__PURE__ */ new Map(),
			patches: []
		};
		collect(type, nodes.flatMap(({ node }) => node.selectionSet ? [node.selectionSet] : []), collected, void 0, nodes.length > 1 && nodes.every(({ conditional }) => conditional), []);
		if (collected.common) for (const patch of collected.patches) patch.conditional = true;
		return collected;
	}
	/**
	* Classifies the `@stream` of a key's contributing field nodes: `always` when any node streams unconditionally,
	* otherwise `variable` when any node's `if` is a variable, otherwise `never`.
	*/
	function streamMode(nodes) {
		const modes = nodes.map(({ node }) => {
			const stream = directiveOf(node.directives, "stream");
			return stream ? literalCondition(argumentOf(stream, "if")?.value, "@stream") : "never";
		});
		if (modes.includes("always")) return "always";
		return modes.includes("variable") ? "variable" : "never";
	}
	/**
	* Preserves this output type's nullability around its recursively derived value shape.
	* @param type - Schema output type, optionally non-null; non-null wrappers are removed before base analysis.
	* @param nodes - The field nodes selecting this same value.
	* @param nested - Whether this is a list inside another list; streaming applies only to the outermost list.
	* @returns A base shape for non-null types, otherwise a nullable wrapper around that shape.
	* @throws {UnsupportedOperationError} For unsupported selections/types/directives encountered in base analysis.
	*/
	function outputShape(type, nodes, nested = false) {
		if (isNonNullType(type)) return baseShape(type.ofType, nodes, nested);
		return {
			kind: "nullable",
			of: baseShape(type, nodes, nested)
		};
	}
	/**
	* Derives the value portion after `outputShape` handles nullability. Lists recurse into item nullability;
	* only non-nested lists can become streamed. Scalars use the configured map, enums become literal unions, and
	* concrete objects recurse into `objectShape`. Abstract types and unknown scalar mappings are rejected.
	*/
	function baseShape(type, nodes, nested) {
		if (isListType(type)) {
			const item = outputShape(type.ofType, nodes, true);
			const stream = nested ? "never" : streamMode(nodes);
			if (stream !== "never") return {
				kind: "streamed",
				item,
				maybe: stream === "variable"
			};
			return {
				kind: "list",
				item
			};
		}
		const named = getNamedType(type);
		if (isScalarType(named)) return {
			kind: "scalar",
			ts: scalarTs(named.name, scalars)
		};
		if (isEnumType(named)) return {
			kind: "scalar",
			ts: named.getValues().map((value) => JSON.stringify(value.name)).join(" | ") || "never"
		};
		if (isObjectType(named)) return objectShape(named, nodes);
		throw new UnsupportedOperationError(`"${named.name}" is an abstract type: selections on interfaces and unions are not supported.`);
	}
	/**
	* Looks up the schema type by the field's original name, not its response alias. Throws for absent fields or `__`
	* introspection names; `objectShape` handles `__typename` separately as the concrete type-name literal.
	*/
	function fieldType(type, node) {
		const name = node.name.value;
		if (name.startsWith("__")) throw new UnsupportedOperationError(`The introspection field "${name}" is not supported.`);
		const field = type.getFields()[name];
		if (!field) throw new UnsupportedOperationError(`"${type.name}" has no field "${name}".`);
		return field.type;
	}
	/**
	* Whether the `@defer` fragments delivering one leaf each either contain one another or share their parent. A
	* fragment nested below an unfinished one that the others are not in is announced only when that one completes, so
	* the executor cannot hand it the field of a fragment that failed before.
	*/
	const hasCommonParents = (owners) => owners.every(({ chain: first }) => owners.every(({ chain: second }) => {
		const shared = first.findIndex((scope, index) => scope !== second[index]);
		const common = shared === -1 ? first.length : shared;
		const rest = [first.length - common, second.length - common];
		return Math.min(...rest) === 0 || Math.max(...rest) === 1;
	}));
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
	function objectShape(type, nodes) {
		const eager = /* @__PURE__ */ new Map();
		const deferred = /* @__PURE__ */ new Map();
		/** Appends each source map's eager contributions without overwriting earlier selections of the same key. */
		const addEager = (fields$1) => {
			for (const [key, contributions] of fields$1) eager.set(key, [...eager.get(key) ?? [], ...contributions]);
		};
		/** Retains each fragment's `@defer` chain alongside its contributions so ownership can be compared later. */
		const addDeferred = (chain, maybe, fields$1) => {
			for (const [key, contributions] of fields$1) deferred.set(key, [...deferred.get(key) ?? [], {
				chain,
				maybe,
				contributions
			}]);
		};
		const own = collectNodes(type, nodes);
		addEager(own.eager);
		for (const patch of own.patches) addDeferred(patch.chain, patch.maybe, patch.fields);
		const fields = [];
		for (const key of new Set([...eager.keys(), ...deferred.keys()])) {
			const eagerContributions = eager.get(key) ?? [];
			const deferredContributions = deferred.get(key) ?? [];
			const all = [...eagerContributions, ...deferredContributions.flatMap((d) => d.contributions)];
			const conditional = own.common ? !own.common.has(key) : all.every((c) => c.conditional);
			if (!own.common && !conditional && all.some((c) => c.conditional)) throw new UnsupportedOperationError(`"${key}" is selected both with and without a @skip / @include condition.`);
			if (new Set(all.map((c) => c.node.name.value)).size > 1) throw new UnsupportedOperationError(`"${key}" selects different fields under one response key.`);
			const sample = all[0]?.node;
			const eitherWay = conditional && deferredContributions.length > 0;
			if (!(eagerContributions.length > 0 && !conditional) && !sample.selectionSet && !hasCommonParents(deferredContributions)) throw new UnsupportedOperationError(`"${key}" is selected in @defer fragments that neither contain each other nor have the same parent. Select it in one fragment, or in fragments with the same parent.`);
			const arrival = (value) => eitherWay ? {
				kind: "deferred",
				of: value,
				maybe: true
			} : value;
			if (sample.name.value === "__typename") {
				const typename = {
					kind: "scalar",
					ts: JSON.stringify(type.name)
				};
				fields.push({
					key,
					optional: conditional,
					shape: eagerContributions.length ? arrival(typename) : {
						kind: "deferred",
						of: typename,
						maybe: deferredContributions.some((d) => d.maybe)
					}
				});
				continue;
			}
			if (eagerContributions.length && deferredContributions.length && sample.selectionSet) throw new UnsupportedOperationError(`"${key}" is selected outside and inside a @defer. Select all its fields outside the @defer, or move the whole selection into it.`);
			const output = fieldType(type, sample);
			if (eagerContributions.length) fields.push({
				key,
				optional: conditional,
				shape: arrival(outputShape(output, eagerContributions))
			});
			else if (deferredContributions.length === 1 || deferredContributions.every(isLeaf)) {
				const value = outputShape(output, deferredContributions.flatMap((d) => d.contributions));
				fields.push({
					key,
					optional: conditional,
					shape: {
						kind: "deferred",
						of: value,
						maybe: deferredContributions.some((d) => d.maybe)
					}
				});
			} else throw new UnsupportedOperationError(`"${key}" only exists in several @defer fragments, so its shape depends on which arrives first.`);
		}
		return {
			kind: "object",
			fields,
			patches: own.patches
		};
	}
	return objectShape(root, [{
		node: {
			kind: Kind.FIELD,
			name: {
				kind: Kind.NAME,
				value: "_root"
			},
			selectionSet: operation.selectionSet
		},
		conditional: false
	}]);
}
/** Project the assembler's field shapes onto the two public result trees. */
function deliveryShapes(shape) {
	if (shape.kind === "nullable" || shape.kind === "list") {
		const child = deliveryShapes(shape.kind === "list" ? shape.item : shape.of);
		const wrap = (value) => shape.kind === "list" ? {
			kind: "list",
			item: value
		} : {
			kind: "nullable",
			of: value
		};
		return {
			data: wrap(child.data),
			deferred: child.deferred && wrap(child.deferred)
		};
	}
	if (shape.kind === "streamed") {
		const item = deliveryShapes(shape.item);
		let output = item.data;
		if (item.deferred) {
			const pair = {
				kind: "object",
				fields: [{
					key: "data",
					optional: false,
					shape: item.data
				}, {
					key: "deferred",
					optional: false,
					shape: item.deferred
				}]
			};
			output = shape.item.kind === "nullable" ? {
				kind: "nullable",
				of: pair
			} : pair;
		}
		return {
			data: {
				kind: "list",
				item: item.data
			},
			deferred: {
				kind: "streamed",
				item: output,
				alternate: shape.maybe ? item.deferred : void 0
			}
		};
	}
	if (shape.kind !== "object") return { data: shape };
	const initial = [];
	const branches = [];
	const values = /* @__PURE__ */ new Map();
	const conditionalLists = /* @__PURE__ */ new Set();
	for (const field of shape.fields) {
		const { key, optional } = field;
		const delayed = field.shape.kind === "deferred" ? field.shape : void 0;
		const value = delayed?.of ?? field.shape;
		const bare = value.kind === "nullable" ? value.of : value;
		const conditionalStream = bare.kind === "streamed" && bare.maybe;
		const { data, deferred } = deliveryShapes(value);
		if (bare.kind !== "streamed" || conditionalStream) {
			if (conditionalStream) conditionalLists.add(key);
			values.set(key, data);
			if (!delayed || delayed.maybe) initial.push({
				key,
				optional: optional || !!delayed || !!conditionalStream,
				shape: data
			});
		}
		if (deferred) branches.push({
			key,
			optional: optional || !!conditionalStream,
			shape: delayed ? {
				kind: "deferred",
				of: deferred,
				maybe: delayed.maybe
			} : deferred
		});
	}
	const { patches = [] } = shape;
	const children = /* @__PURE__ */ new Map();
	for (const patch of patches) {
		const parent = patch.chain.at(-2);
		if (!parent || !patch.maybe) continue;
		const siblings = children.get(parent);
		if (siblings) siblings.push(patch);
		else children.set(parent, [patch]);
	}
	for (const patch of patches) {
		if (branches.some((branch) => branch.key === patch.label)) throw new UnsupportedOperationError(`The @defer label "${patch.label}" conflicts with a deferred response path.`);
		const fields = [];
		const selected = new Map(patch.fields);
		function inherit(scope) {
			for (const nested of children.get(scope) ?? []) {
				for (const [key, items] of nested.fields) if (!selected.has(key)) selected.set(key, items);
				inherit(nested.scope);
			}
		}
		inherit(patch.scope);
		for (const [key, contributions] of selected) {
			const value = values.get(key);
			if (value) fields.push({
				key,
				optional: conditionalLists.has(key) || contributions.every((c) => c.conditional) || !patch.fields.has(key),
				shape: value
			});
		}
		branches.push({
			key: patch.label,
			optional: patch.maybe || patch.conditional,
			shape: {
				kind: "deferred",
				of: {
					kind: "object",
					fields
				}
			}
		});
	}
	return {
		data: {
			kind: "object",
			fields: initial
		},
		deferred: branches.length ? {
			kind: "object",
			fields: branches
		} : void 0
	};
}

//#endregion
//#region src/graphql/operations-manifest.ts
/**
* Hashes the exact UTF-8 bytes of the text, without parsing or normalization.
* @returns Lowercase hexadecimal SHA-256 digest; whitespace differences change the ID.
*/
const operationId = (text) => createHash("sha256").update(text).digest("hex");
/**
* Prints an assembled document and hashes that exact text.
* @param name - Operation name carried into the result.
* @param document - Operation AST including the fragments it needs.
* @returns The ID, the name and the printed document the ID was derived from.
*/
function identifyOperation(name, document) {
	const text = print(document);
	return {
		id: operationId(text),
		name,
		document: text
	};
}
/** Renders the manifest as an ID-sorted JSON array with a trailing newline. */
function renderManifest(entries) {
	const sorted = [...entries].sort((a, b) => a.id.localeCompare(b.id));
	return `${JSON.stringify(sorted.map(({ id, name, document }) => ({
		id,
		document,
		name
	})), null, 4)}\n`;
}

//#endregion
//#region src/graphql/paths.ts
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
/** Longest file name common file systems accept. */
const MAX_SEGMENT_LENGTH = 255;
/**
* Applies filename-segment restrictions to generated filenames so they are valid on every host.
* This is a lexical check only: it performs no I/O and does not detect case collisions.
* @param path - Relative path using `/` separators.
* @returns False for empty, dot/traversal, or empty-segment paths, reserved device basenames (even with
* extensions), forbidden/control characters, trailing dots/spaces, or segments longer than 255 characters; otherwise
* true.
*/
function isPortableRelativePath(path$1) {
	return path$1.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".." && segment.length <= MAX_SEGMENT_LENGTH && !/[<>:"\\|?*\u0000-\u001f]/.test(segment) && !/[. ]$/.test(segment) && !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(segment));
}

//#endregion
//#region src/graphql/analyze-operation-sources.ts
/**
* How an inline operation relates to the `gql` modules of one output tree.
* @param source - The operation's source.
* @param modules - Import specifiers of the tree's `gql` modules.
* @returns `owned`: the call was imported from one of the tree's modules, so a failure of the tree is the call's.
* `member`: the operation is part of the tree's `gql.ts`, which also holds inline calls that have no module.
*/
function inlineMembership(source, modules) {
	const owned = Boolean(source.inline) && source.module !== void 0 && modules.includes(source.module);
	return {
		owned,
		member: owned || Boolean(source.inline) && source.module === void 0
	};
}
/** Names a source in diagnostics: the file, followed by the line for an inline call. */
const where = ({ file, line }) => line ? `${file}:${line}` : file;
/** Raises a diagnostic prefixed with the source file (and the line of an inline call); `options.cause` keeps the error it wraps. */
function failOperationSource(source, message, options) {
	throw new Error(`${where(source)}: ${message}`, options);
}
/**
* Formats a position as ` (line L, column C)`. `line` is the line of the file: for an inline call it is the line
* on which the literal opens plus the line within the text, which is exact unless the literal holds an escape that
* adds or removes a line break (`\n` in a quoted string, a backslash before a line break in a template). `column` is
* the column within that line of the text. `owner` is named (` (in FILE, line L, column C)`) when the position lies in a source
* other than `context`, which happens for errors in a fragment defined elsewhere.
*/
function describePosition(position, owner, context) {
	const line = owner.inline && owner.line ? owner.line + position.line - 1 : position.line;
	return ` (${owner === context ? "" : `in ${owner.file}, `}line ${line}, column ${position.column})`;
}
/**
* The message of a syntax or validation error followed by its position. Errors stem from text parsed with locations, so
* they have a first location (a transformed document has one only where its nodes kept theirs), except the notice graphql-js appends when validation stops at its error limit, which is
* reported as its message alone. A validation error names the source of its first node when that differs from `context`.
*/
function describeError(error, context, owners) {
	const position = error.locations?.[0];
	if (!position) return error.message;
	const owner = owners.get(error.nodes?.[0]?.loc?.source) ?? context;
	return `${error.message}${describePosition(position, owner, context)}`;
}
/** A copy of a document without the locations of its nodes. */
const withoutLocations = (document) => JSON.parse(JSON.stringify(document, (key, value) => key === "loc" ? void 0 : value));
/**
* Parses a source twice: without locations for emission, with them for diagnostics. A transformed document is its own
* located variant, with whatever locations its nodes kept, and the source of those locations is registered as owned by
* this source.
*/
function parseSource(source, owners) {
	if (source.document) {
		for (const definition of source.document.definitions) if (definition.loc) owners.set(definition.loc.source, source);
		return {
			plain: withoutLocations(source.document),
			located: source.document
		};
	}
	const text = new Source(source.text, source.file);
	owners.set(text, source);
	try {
		return {
			plain: parse(source.text, { noLocation: true }),
			located: parse(text)
		};
	} catch (error) {
		if (error instanceof GraphQLError) failOperationSource(source, describeError(error, source, owners));
		throw error;
	}
}
function fragmentSpreads(node) {
	const names = [];
	visit(node, { FragmentSpread(spread) {
		names.push(spread.name.value);
	} });
	return names;
}
/**
* Assembles the root followed by exactly its transitive fragments, deduplicated and sorted by name. `variant` picks the
* definitions without locations (for emission) or with them (for validation).
*/
function documentFor(root, fragments, variant) {
	const used = /* @__PURE__ */ new Map();
	const self = root.node.kind === Kind.FRAGMENT_DEFINITION ? root.node.name.value : void 0;
	const pending = fragmentSpreads(root.node);
	for (let name = pending.pop(); name !== void 0; name = pending.pop()) {
		if (used.has(name) || name === self) continue;
		const fragment = fragments.get(name);
		if (!fragment) failOperationSource(root.source, `Unknown fragment "${name}".`);
		used.set(name, fragment[variant]);
		pending.push(...fragmentSpreads(fragment.node));
	}
	const sorted = [...used.keys()].sort().map((name) => used.get(name));
	return {
		kind: Kind.DOCUMENT,
		definitions: [root[variant], ...sorted]
	};
}
/** Standard validation without the rule that rejects a fragment no operation uses, which is the case under test. */
const FRAGMENT_RULES = specifiedRules.filter((rule) => rule !== NoUnusedFragmentsRule);
/** Names a definition that is neither an operation nor a fragment, e.g. `ObjectTypeDefinition "X"`. */
function describeDefinition(definition) {
	return "name" in definition && definition.name ? `${definition.kind} "${definition.name.value}"` : definition.kind;
}
/** Module names generated next to the per-operation modules. */
const RESERVED_NAMES = new Set(["index", "gql"]);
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
function analyzeOperationSources({ schema, sources }) {
	const ordered = [...sources].sort((a, b) => compareText(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0));
	const owners = /* @__PURE__ */ new Map();
	const operations = [];
	const fragments = /* @__PURE__ */ new Map();
	for (const source of ordered) {
		const { plain, located } = parseSource(source, owners);
		const { definitions } = plain;
		if (source.inline) {
			const found = definitions.filter((definition) => definition.kind === Kind.OPERATION_DEFINITION).length;
			if (found !== 1) failOperationSource(source, `An inline GraphQL text must contain exactly one operation, found ${found}.`);
		}
		definitions.forEach((definition, index) => {
			const counterpart = located.definitions[index];
			if (definition.kind === Kind.FRAGMENT_DEFINITION) {
				const existing = fragments.get(definition.name.value);
				if (existing) throw new Error(`The fragment "${definition.name.value}" is defined in ${where(existing.source)} and ${where(source)}.`);
				fragments.set(definition.name.value, {
					node: definition,
					located: counterpart,
					source
				});
			} else if (definition.kind === Kind.OPERATION_DEFINITION) {
				if (!definition.name) failOperationSource(source, "Every operation needs a name; the name is the generated module.");
				operations.push({
					node: definition,
					located: counterpart,
					source,
					name: definition.name.value
				});
			} else {
				const start = counterpart.loc?.startToken;
				failOperationSource(source, `Only operations and fragments can be defined, found ${describeDefinition(definition)}.${start ? describePosition(start, source, source) : ""}`);
			}
		});
	}
	const byFile = /* @__PURE__ */ new Map();
	for (const operation of operations) {
		const key = operation.name.toLowerCase();
		if (RESERVED_NAMES.has(key)) failOperationSource(operation.source, `The operation name "${operation.name}" is reserved.`);
		if (!isPortableRelativePath(`${operation.name}.ts`)) failOperationSource(operation.source, `The operation name "${operation.name}" cannot form a portable module filename.`);
		const existing = byFile.get(key);
		if (existing) throw new Error(existing.name === operation.name ? `The operation "${operation.name}" is defined in ${where(existing.source)} and ${where(operation.source)}.` : `The operations "${existing.name}" (${where(existing.source)}) and "${operation.name}" (${where(operation.source)}) differ only in case and would share a file.`);
		byFile.set(key, operation);
	}
	const reached = /* @__PURE__ */ new Set();
	const analyzed = operations.map((operation) => {
		const document = documentFor(operation, fragments, "node");
		for (const definition of document.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) reached.add(definition.name.value);
		const errors = validate(schema, documentFor(operation, fragments, "located"));
		if (errors.length) failOperationSource(operation.source, `${operation.name}: ${errors.map((error) => describeError(error, operation.source, owners)).join("; ")}`);
		return {
			node: operation.node,
			source: operation.source,
			name: operation.name,
			document,
			identity: identifyOperation(operation.name, document)
		};
	});
	for (const [name, fragment] of fragments) {
		if (reached.has(name)) continue;
		const errors = validate(schema, documentFor(fragment, fragments, "located"), FRAGMENT_RULES);
		if (errors.length) failOperationSource(fragment.source, `Fragment "${name}": ${errors.map((error) => describeError(error, fragment.source, owners)).join("; ")}`);
	}
	return analyzed;
}

//#endregion
//#region src/graphql/generated-header.ts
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
/** Marker line in the header of every generated module; only files that carry it there are pruned. */
const GENERATED_MARKER = "Generated from the GraphQL operation documents; do not edit this file.";
/** Formats a generated license header without changing operation text or identities. */
const generatedHeader = (copyrightYear) => `/**
 * Copyright ${copyrightYear} Salesforce, Inc.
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
 * ${GENERATED_MARKER}
 */
`;
/** The header is far shorter than this; looking no further keeps the check cheap on large files. */
const HEADER_SCAN_LENGTH = 4096;
/** The block that holds the marker, directly after the license block's closing line. */
const MARKER_BLOCK = `\n/**\n * ${GENERATED_MARKER}\n`;
/**
* Tells whether a file's text starts with the generated-file header: the license block comment, then the block
* comment that holds the marker. A file that quotes the marker anywhere else, in a comment, a string or after code,
* is not generated.
* @param text - File contents; a byte order mark and CRLF line endings are accepted.
*/
const isGeneratedModule = (text) => {
	const start = text.slice(0, HEADER_SCAN_LENGTH).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
	const licenseEnd = start.indexOf("*/");
	return start.startsWith("/**") && licenseEnd !== -1 && start.startsWith(MARKER_BLOCK, licenseEnd + 2);
};

//#endregion
//#region src/graphql/render-gql-module.ts
/**
* @param header - The generated-file header.
* @param inline - The inline operations of the tree; rendered in order of module file.
* @returns The module text.
*/
function renderGqlModule(header, inline) {
	const sorted = [...inline].sort((a, b) => compareText(a.file, b.file));
	return `${header}${sorted.map((o) => `import type { ${o.document} } from ${JSON.stringify(`./${o.file}`)};\n`).join("")}${sorted.length ? "\n" : ""}${sorted.map((o) => `export function gql(source: ${JSON.stringify(o.text)}): typeof ${o.document};\n`).join("")}/**
 * Typed entry point for inline operations. The build replaces each call with the generated document, so this body only
 * runs when a file was not processed. A text that matches no overload does not type-check.
 */
export function gql(source: string): unknown {
    throw new Error(\`gql() was not replaced at build time: \${source.slice(0, 60)}\`);
}

/** Alias of {@link gql}; keeps its overloads. */
export const graphql: typeof gql = gql;
`;
}

//#endregion
//#region src/graphql/generate-http.ts
const CODEGEN_PACKAGES = [
	"@graphql-codegen/core",
	"@graphql-codegen/typescript-operations",
	"@graphql-codegen/typed-document-node"
];
/** Installed alongside the Codegen packages: the generated names come from the visitor package, the generated modules import the types package. */
const SUPPORT_PACKAGES = ["@graphql-codegen/visitor-plugin-common", "@graphql-typed-document-node/core"];
/**
* Loads the Codegen packages the HTTP tree is generated with.
* @param load - Loads a module by specifier; tests replace it.
* @throws {Error} Naming the package and the install command when one is not installed.
*/
async function loadCodegen(load = (specifier) => import(specifier)) {
	const modules = [];
	for (const specifier of CODEGEN_PACKAGES) try {
		modules.push(await load(specifier));
	} catch (error) {
		if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
		throw new Error(`The http output is generated with GraphQL Code Generator, but "${specifier}" is not installed. Install the plugins: pnpm add -D ${[...CODEGEN_PACKAGES, ...SUPPORT_PACKAGES].join(" ")}`, { cause: error });
	}
	const [core, operations, typedDocumentNode] = modules;
	return {
		codegen: core.codegen,
		operations,
		typedDocumentNode
	};
}
/**
* Renders the HTTP tree.
* @param options.operations - Analyzed operations of the sources; each yields a module, including those the in-process
* executor cannot run.
* @param options.schema - The schema the documents are validated against and typed with.
* @param options.scalars - Scalar-to-TypeScript map, defaults included; Codegen types a scalar without an entry as `unknown`.
* @param options.header - The generated-file header.
* @param options.graphqlModule - Import specifier(s) of this tree's `gql` module. Inline operations of another module are
* not part of this tree's `gql.ts`; those without a module are.
* @throws {Error} Prefixed with the source file when Codegen rejects an operation, and when a package is missing.
*/
async function renderHttpTree(options) {
	const { operations, schema, scalars, header } = options;
	const modules = moduleAddresses(options.graphqlModule);
	const files = {};
	const inline = [];
	const exported = [];
	if (operations.length) {
		const { codegen, operations: operationsPlugin, typedDocumentNode } = await loadCodegen();
		const schemaDocument = parse(printSchema(schema));
		const generated = await Promise.all(operations.map(async ({ name, document, source }) => {
			try {
				return await codegen({
					filename: `${name}.ts`,
					schema: schemaDocument,
					schemaAst: schema,
					documents: [{ document }],
					config: {
						scalars,
						useTypeImports: true
					},
					skipDocumentsValidation: true,
					plugins: [{ "typescript-operations": {} }, { "typed-document-node": {} }],
					pluginMap: {
						"typescript-operations": operationsPlugin,
						"typed-document-node": typedDocumentNode
					}
				});
			} catch (error) {
				return failOperationSource(source, `${name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
			}
		}));
		operations.forEach(({ name, identity, node, source }, index) => {
			const names = operationExportNames(name, node.operation);
			const type = `DocumentTypeDecoration<${names.result}, ${names.variables}>`;
			files[`${name}.ts`] = `${header}import type { DocumentTypeDecoration } from "@graphql-typed-document-node/core";
${generated[index].trimEnd()}
export const ${names.fetch} = { query: ${JSON.stringify(identity.document)} } as ${type} & { readonly query: string };
export const ${names.id} = ${JSON.stringify(identity.id)};
export const ${names.persisted} = { extensions: { persistedQuery: { version: 1, sha256Hash: ${names.id} } } } as ${type} & { readonly extensions: { readonly persistedQuery: { readonly version: 1; readonly sha256Hash: string } } };
`;
			exported.push({
				file: name,
				types: [names.result, names.variables],
				values: [
					names.document,
					names.fetch,
					names.id,
					names.persisted
				]
			});
			if (inlineMembership(source, modules).member) inline.push({
				file: name,
				document: names.document,
				text: source.text
			});
		});
	}
	files["index.ts"] = `${header}${exported.length ? [...exported].sort((a, b) => compareText(a.file, b.file)).map(({ file, types, values }) => `export { ${[...types.map((type) => `type ${type}`), ...values].join(", ")} } from ${JSON.stringify(`./${file}`)};\n`).join("") : "export {};\n"}`;
	files["gql.ts"] = renderGqlModule(header, inline);
	return { files };
}

//#endregion
//#region src/graphql/print-types.ts
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** Emits a bare identifier when legal, otherwise a JSON-quoted property key, preserving aliases exactly. */
const propertyName = (key) => IDENTIFIER.test(key) ? key : JSON.stringify(key);
/**
* Recursively prints a result shape; the generated module supplies any required `Deferred` / `Streamed` imports.
* @param shape - Valid shape model from `describeOperation`; scalar type text is trusted, not parsed or sanitized.
* @returns TypeScript type text with optional properties, nullable unions, and parenthesized scalar unions.
* Does not validate the model, write files, or alter the shape.
*/
function printShape(shape) {
	switch (shape.kind) {
		case "scalar": return shape.ts.includes("|") ? `(${shape.ts})` : shape.ts;
		case "list": return `Array<${printShape(shape.item)}>`;
		case "streamed": {
			const item = printShape(shape.item);
			if (shape.alternate) return `Array<${printShape(shape.alternate)}> | Streamed<${item}>`;
			return shape.maybe ? `Array<${item}> | Streamed<${item}>` : `Streamed<${item}>`;
		}
		case "deferred": {
			const of = printShape(shape.of);
			return shape.maybe ? `${of} | Deferred<${of}>` : `Deferred<${of}>`;
		}
		case "nullable": return `${printShape(shape.of)} | null`;
		case "object":
			if (!shape.fields.length) return "Record<string, never>";
			return `{ ${shape.fields.map(({ key, shape: field, optional }) => `${propertyName(key)}${optional ? "?" : ""}: ${printShape(field)};`).join(" ")} }`;
	}
}
/**
* Expands schema input types, using `isRequiredInputField` to require non-null fields only when neither GraphQL 17's
* `default` nor deprecated `defaultValue` is defined. Defaults allow omission without making non-null fields nullable.
* Tracks ancestors rather than all visited types so reused input types are allowed, but recursive inlining is rejected.
* @param type - Schema-resolved input type, including list/non-null wrappers.
* @param schema - Schema threaded through recursive calls; currently not consulted after the type is resolved.
* @param scalars - Complete trusted scalar-to-TypeScript text map.
* @param seen - Input object names on this ancestor branch, extended by copying rather than mutating the set.
* @returns Inlined type text, initially nullable unless the schema type is non-null.
* @throws {UnsupportedOperationError} For an unmapped scalar, direct/indirect ancestor recursion, or unsupported type.
*/
function inputTs(type, schema, scalars, seen) {
	if (isNonNullType(type)) return inputTs(type.ofType, schema, scalars, seen).replace(/ \| null$/, "");
	/** Adds this input value's nullable suffix; an enclosing non-null branch removes only the trailing suffix. */
	const wrap = (ts) => `${ts} | null`;
	if (isListType(type)) return wrap(`Array<${inputTs(type.ofType, schema, scalars, seen)}>`);
	if (isScalarType(type)) return wrap(scalarTs(type.name, scalars));
	if (isEnumType(type)) return wrap(`(${type.getValues().map((value) => JSON.stringify(value.name)).join(" | ")})`);
	if (isInputObjectType(type)) {
		if (seen.has(type.name)) throw new UnsupportedOperationError(`The input type "${type.name}" refers to itself.`);
		const next = new Set(seen).add(type.name);
		return wrap(`{ ${Object.values(type.getFields()).map((field) => {
			const required = isRequiredInputField(field);
			return `${propertyName(field.name)}${required ? "" : "?"}: ${inputTs(field.type, schema, scalars, next)};`;
		}).join(" ")} }`);
	}
	throw new UnsupportedOperationError("Unsupported input type.");
}
/**
* Prints the selected operation's variables, or `Record<string, never>` when it has none. A non-null variable without
* a default is required; defaults permit omission without making non-null values nullable. Unknown scalar mappings
* and recursive input objects throw `UnsupportedOperationError`. Callers validate the document separately.
* @param options - Schema/document and optional analysis settings; inputs are read but not modified.
* @param options.schema - Schema used to resolve variable AST types and their input object/enum definitions.
* @param options.document - Parsed document containing the operation whose variable declarations are printed.
* @param options.operationName - Truthy operation name to select; omission/empty string selects the first operation.
* @param options.scalars - Complete scalar type map; omission uses `DEFAULT_SCALAR_TYPES`.
* @returns TypeScript object type text in variable-definition order, or `Record<string, never>` for no variables.
* @throws {UnsupportedOperationError} For a missing operation, unknown variable type, unmapped scalar, recursive input
* object, or unsupported resolved input type. Schema/document rule validation remains the caller's responsibility.
*/
function printVariables({ schema, document, operationName, scalars = DEFAULT_SCALAR_TYPES }) {
	const definitions = findOperation(document, operationName).variableDefinitions ?? [];
	if (!definitions.length) return "Record<string, never>";
	return `{ ${definitions.map((definition) => {
		const type = typeFromAST(schema, definition.type);
		if (!type) throw new UnsupportedOperationError(`Unknown variable type on $${definition.variable.name.value}.`);
		const required = isNonNullType(type) && !definition.defaultValue;
		return `${propertyName(definition.variable.name.value)}${required ? "" : "?"}: ${inputTs(type, schema, scalars, /* @__PURE__ */ new Set())};`;
	}).join(" ")} }`;
}

//#endregion
//#region src/graphql/generate-in-process.ts
/** Module the emitted `import type` declarations read `InProcessDocument`, `Deferred` and `Streamed` from. */
const DEFAULT_TYPES_MODULE = "@salesforce/storefront-next-runtime/graphql";
/** The warning the plugin and the Codegen preset log for an operation the in-process tree skips. */
const skippedOperationWarning = ({ name, file, reason }) => `GraphQL operations: ${name} (${file}) is not in the in-process output: ${reason}`;
/**
* Renders the in-process tree.
*
* Per operation `<Name>.ts` exports `<Name>Query` (or `Mutation`), `<Name>QueryVariables` and `<Name>Document`. An
* operation the executor rejects (see `describeOperation`; a scalar without a mapping is a failure, not a rejection)
* has no module and is reported in `skipped`; an inline call of the tree's `gql` module on such an operation fails
* instead, because the build would otherwise replace the call with an import of a module that does not exist. An
* inline operation without a known module is skipped like a document: it may be written for another tree.
* @param options.operations - Analyzed operations of the sources.
* @param options.schema - Schema for the type derivation.
* @param options.scalars - Scalar-to-TypeScript map, defaults included.
* @param options.header - The generated-file header.
* @param options.typesModule - Module the type imports read from.
* @param options.graphqlModule - Import specifier(s) of this tree's `gql` module. Inline operations of another module
* are not part of this tree's `gql.ts`; those without a module are.
* @throws {Error} For an inline operation of one of this tree's `gql` modules that the executor rejects, for a scalar
* without a mapping, and for unexpected failures.
*/
function renderInProcessTree(options) {
	const { operations, schema, scalars, header, typesModule } = options;
	const graphqlModules = moduleAddresses(options.graphqlModule);
	const files = {};
	const skipped = [];
	const inline = [];
	for (const operation of operations) {
		const { document, name, source } = operation;
		const names = operationExportNames(name, operation.node.operation);
		const { owned, member } = inlineMembership(source, graphqlModules);
		let data;
		let deferred;
		let variables;
		try {
			const trees = deliveryShapes(describeOperation({
				schema,
				document,
				operationName: name,
				scalars
			}));
			data = printShape(trees.data);
			deferred = trees.deferred && printShape(trees.deferred);
			variables = printVariables({
				schema,
				document,
				operationName: name,
				scalars
			});
		} catch (error) {
			if (!(error instanceof UnsupportedOperationError)) throw error;
			if (owned || error instanceof UnmappedScalarError) failOperationSource(source, `${name}: ${error.message}`);
			skipped.push({
				name,
				file: source.file,
				reason: error.message
			});
			continue;
		}
		const helpers = ["Deferred", "Streamed"].filter((helper) => (/* @__PURE__ */ new RegExp(`\\b${helper}<`)).test(deferred ?? ""));
		files[`${name}.ts`] = `${header}import type { ${[...helpers, "InProcessDocument"].join(", ")} } from ${JSON.stringify(typesModule)};

export type ${names.result} = ${data};
${deferred ? `export type ${names.result}Deferred = ${deferred};\n` : ""}export type ${names.variables} = ${variables};

export const ${names.document} = ${JSON.stringify(document)} as unknown as InProcessDocument<${names.result}, ${names.variables}${deferred ? `, ${names.result}Deferred` : ""}>;
`;
		if (member) inline.push({
			file: name,
			document: names.document,
			text: source.text
		});
	}
	const modules = Object.keys(files).map((file) => file.slice(0, -3)).sort(compareText);
	files["index.ts"] = `${header}${modules.length ? modules.map((module) => `export * from ${JSON.stringify(`./${module}`)};\n`).join("") : "export {};\n"}`;
	files["gql.ts"] = renderGqlModule(header, inline);
	return {
		files,
		skipped
	};
}

//#endregion
//#region src/graphql/generate-operations.ts
/**
* Renders the requested trees. Both use the export names of GraphQL Code Generator; see `generate-in-process.ts` and
* `generate-http.ts` for what each tree holds. The manifest lists every operation, also those the in-process tree
* skips.
* @param options.schema - Schema for document validation and type derivation.
* @param options.sources - Operation and fragment documents.
* @param options.scalars - Scalar-to-TypeScript map added to `DEFAULT_SCALAR_TYPES`; an entry replaces the default of the same name.
* @param options.copyrightYear - Header year; defaults to the current year and never affects operation IDs.
* @param options.inProcess - Renders the in-process tree. `typesModule` is the module its type imports read from;
* `graphqlModule` the import specifier(s) of its `gql` module.
* @param options.http - Renders the HTTP tree. `graphqlModule` is the import specifier(s) of its `gql` module.
* @throws {Error} For invalid documents (see `analyzeOperationSources`), unsupported shapes of inline operations,
* unmapped scalars and missing Codegen packages.
*/
async function generateOperations(options) {
	const { schema, sources } = options;
	const scalars = {
		...DEFAULT_SCALAR_TYPES,
		...options.scalars
	};
	const header = generatedHeader(options.copyrightYear ?? (/* @__PURE__ */ new Date()).getFullYear());
	const analyzed = analyzeOperationSources({
		schema,
		sources
	});
	const result = { operations: analyzed.map((operation) => operation.name).sort() };
	if (options.inProcess) result.inProcess = renderInProcessTree({
		operations: analyzed,
		schema,
		scalars,
		header,
		typesModule: options.inProcess.typesModule ?? DEFAULT_TYPES_MODULE,
		graphqlModule: options.inProcess.graphqlModule
	});
	if (options.http) result.http = {
		...await renderHttpTree({
			operations: analyzed,
			schema,
			scalars,
			header,
			graphqlModule: options.http.graphqlModule
		}),
		manifest: renderManifest(analyzed.map((operation) => operation.identity))
	};
	return result;
}

//#endregion
//#region src/graphql/prune-modules.ts
/** Whether two paths are one file, which is how a case-insensitive file system treats `getCart.ts` and `GetCart.ts`. */
function isSameFile(a, b) {
	const left = statSync(a, { bigint: true });
	const right = statSync(b, { bigint: true });
	return left.dev === right.dev && left.ino === right.ino;
}
/**
* Deletes the generated modules in a directory that no longer have a producing operation. Only `.ts` files that start
* with the generated-file header are candidates, so hand-written files next to them stay.
*
* A candidate that is the same file as a current module under a name that differs only in case is no stale module:
* the generator just wrote it under the new name and a case-insensitive file system kept the old spelling. It is
* renamed to the current spelling.
* @param directory - Absolute output directory; must exist unless `dryRun` is set (a missing directory holds nothing).
* @param current - File names (`<Name>.ts`, `index.ts`, `gql.ts`) the generator produces now.
* @param options.dryRun - Only report the files that would be deleted; nothing is deleted or renamed.
* @returns The absolute paths deleted (or, with `dryRun`, that would be).
*/
function pruneGeneratedModules(directory, current, options = {}) {
	const removed = [];
	if (options.dryRun && !existsSync(directory)) return removed;
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const file = join(directory, entry.name);
		if (!entry.isFile() || current.has(entry.name) || !entry.name.endsWith(".ts") || !isGeneratedModule(readFileSync(file, "utf8"))) continue;
		const spelling = [...current].find((name) => name.toLowerCase() === entry.name.toLowerCase() && statSync(join(directory, name), { throwIfNoEntry: false }) !== void 0 && isSameFile(file, join(directory, name)));
		if (spelling) {
			if (options.dryRun) continue;
			const temporary = `${file}.${process.pid}.tmp`;
			renameSync(file, temporary);
			renameSync(temporary, join(directory, spelling));
			rmSync(temporary, { force: true });
			continue;
		}
		if (!options.dryRun) rmSync(file);
		removed.push(file);
	}
	return removed;
}

//#endregion
export { DEFAULT_SCALAR_TYPES as a, generatedHeader as i, generateOperations as n, documentExportName as o, skippedOperationWarning as r, pruneGeneratedModules as t };
//# sourceMappingURL=prune-modules.js.map