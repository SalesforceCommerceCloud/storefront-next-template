import { n as assertNoSubscriptions, t as SUBSCRIPTIONS_EXTENSION } from "./assert.js";
import { BREAK, GraphQLDeferDirective, GraphQLError, GraphQLScalarType, GraphQLSchema, GraphQLStreamDirective, Kind, Source, UniqueDirectiveNamesRule, UniqueTypeNamesRule, defaultFieldResolver, experimentalExecuteIncrementally, getOperationAST, parse, print, specifiedDirectives, specifiedRules, specifiedScalarTypes, validate, visit } from "graphql";
import { MapperKind, mapSchema } from "@graphql-tools/utils";
import { validateSDL } from "graphql/validation/validate";
import { makeExecutableSchema } from "@graphql-tools/schema";

//#region src/graphql/operation.ts
const states = /* @__PURE__ */ new WeakMap();
/** Starts the state of an operation run with `context`; the baseline timestamp is taken now. */
function beginOperation(context, name, type) {
	const startedAt = performance.now();
	let settle;
	const done = new Promise((resolve) => {
		settle = resolve;
	});
	const signal = context.signal;
	const finish = () => {
		signal?.removeEventListener("abort", finish);
		settle();
	};
	signal?.addEventListener("abort", finish, { once: true });
	const state = {
		fieldCount: 0,
		errors: [],
		aborted: false,
		finish,
		handle: {
			name,
			type,
			startedAt,
			done,
			get errors() {
				return state.errors;
			},
			get fieldCount() {
				return state.fieldCount;
			},
			get signal() {
				return context.signal;
			},
			abort(reason) {
				state.aborted = true;
				context.abort(reason);
			}
		}
	};
	states.set(context, state);
	return state;
}
/**
* The state of the operation `context` runs. A schema used without the engine has none: the state then starts at the
* first resolver call, so timestamps count from there.
*/
function operationOf(context, info) {
	return states.get(context) ?? beginOperation(context, info.operation.name?.value, info.operation.operation);
}

//#endregion
//#region src/graphql/instrument.ts
function depthOf(info) {
	let depth = 0;
	for (let path = info.path; path; path = path.prev) if (typeof path.key === "string") depth += 1;
	return depth;
}
/** Runs `last` inside `middleware`; the first entry is the outermost. */
function compose(middleware, event, last) {
	const at = (index) => {
		const current = middleware[index];
		return current ? current(event, () => at(index + 1)) : last();
	};
	return at(0);
}
/**
* Returns `schema` with every field resolver run through `middleware`. `next()` returns the resolver's value as is, so a
* synchronous resolver stays synchronous. A chain that throws or rejects counts as one error on the operation; a throw
* fails that field.
*/
function instrumentSchema(schema, middleware) {
	return mapSchema(schema, { [MapperKind.OBJECT_FIELD]: (config, fieldName, typeName) => {
		const resolve = config.resolve ?? defaultFieldResolver;
		return {
			...config,
			resolve(source, args, context, info) {
				const state = operationOf(context, info);
				state.fieldCount += 1;
				return compose(middleware, {
					operation: state.handle,
					coordinate: `${typeName}.${fieldName}`,
					path: info.path,
					depth: depthOf(info),
					sequence: state.fieldCount,
					startedAt: performance.now(),
					args,
					source,
					info,
					context
				}, () => resolve(source, args, context, info));
			}
		};
	} });
}

//#endregion
//#region src/graphql/engine.ts
/** One stream of all parts. Closing it after the initial part also closes the later parts, which stops their work. */
async function* asStream(results) {
	try {
		yield results.initialResult;
		yield* results.subsequentResults;
	} finally {
		await results.subsequentResults.return();
	}
}
/**
* Passes the parts through and finishes the operation when the stream ends, fails or is closed. `observe` sees every part,
* `fail` the error of a stream that fails. Written out instead of as a generator because closing a generator that never
* started would skip its `finally`.
*/
function finishing(parts, { finish, observe, fail }) {
	const ended = (step) => step.done === true;
	const settle = (step, ends) => step.then((value) => {
		if (!value.done) observe(value.value);
		if (ends(value)) finish();
		return value;
	}, (error) => {
		fail(error);
		finish();
		throw error;
	});
	return {
		next: () => settle(parts.next(), ended),
		return: (value) => settle(parts.return(value), () => true),
		throw: (error) => settle(parts.throw(error), ended),
		[Symbol.asyncIterator]() {
			return this;
		},
		[Symbol.asyncDispose]: () => settle(parts.return(void 0), () => true).then(() => void 0)
	};
}
/** The errors a later part carries: those of its deferred fragments and streamed items, and of its completed groups. */
function errorsOfPart(part) {
	return [...part.incremental ?? [], ...part.completed ?? []].flatMap((entry) => entry.errors ?? []);
}
/**
* The result a failed execution stands for. A `GraphQLError` (thrown by a middleware or used as an abort reason) is the
* result's error. Any other error is the result's error only when the operation ended itself; otherwise (the request's
* own abort or deadline, a bug) it is rethrown unchanged. When the operation ended itself, the reason is read from the
* signal: graphql-js rejects an aborted execution with a wrapper error that carries the reason as its cause.
*/
function toResult(error, aborted, signal) {
	const cause = aborted ? signal.reason : error;
	if (cause instanceof GraphQLError) return { errors: [cause] };
	if (!aborted) throw error;
	const original = cause instanceof Error ? cause : new Error(String(cause), { cause });
	return { errors: [new GraphQLError(original.message, { cause: original })] };
}
/**
* Creates the engine both adapters run operations through.
* @throws when the schema has a subscription root type without declaring subscriptions allowed (`composeSchema`'s
* `subscriptions` option), wherever the schema was built
*/
function createEngine({ schema: baseSchema, rules = [], middleware = {} }) {
	assertNoSubscriptions(baseSchema);
	const { operation: operationMiddleware = [], field: fieldMiddleware = [] } = middleware;
	const schema = fieldMiddleware.length ? instrumentSchema(baseSchema, fieldMiddleware) : baseSchema;
	const allRules = [...specifiedRules, ...rules];
	async function executeIncrementally(args) {
		const { contextValue: context, document } = args;
		const definition = getOperationAST(document, args.operationName);
		const state = beginOperation(context, definition?.name?.value, definition?.operation ?? "query");
		const event = {
			operation: state.handle,
			document,
			variables: args.variableValues ?? void 0,
			context
		};
		try {
			const result = await compose(operationMiddleware, event, async () => {
				const executed = await experimentalExecuteIncrementally({
					...args,
					abortSignal: context.signal
				});
				state.errors.push(...("initialResult" in executed ? executed.initialResult : executed).errors ?? []);
				return executed;
			});
			if (!("initialResult" in result)) {
				state.finish();
				return result;
			}
			return {
				initialResult: result.initialResult,
				subsequentResults: finishing(result.subsequentResults, {
					finish: () => state.finish(),
					observe: (part) => state.errors.push(...errorsOfPart(part)),
					fail: (error) => {
						try {
							state.errors.push(...toResult(error, state.aborted, context.signal).errors);
						} catch {}
					}
				})
			};
		} catch (error) {
			try {
				const result = toResult(error, state.aborted, context.signal);
				state.errors.push(...result.errors);
				return result;
			} finally {
				state.finish();
			}
		}
	}
	return {
		schema,
		rules,
		validate: (document) => validate(schema, document, allRules),
		executeIncrementally,
		async execute(args) {
			const result = await executeIncrementally(args);
			return "initialResult" in result ? asStream(result) : result;
		}
	};
}

//#endregion
//#region src/graphql/in-process.ts
const noop = () => void 0;
/**
* An object or list that the engine built from the selection: a plain object (the engine uses `Object.create(null)`,
* the delivered copy `Object.prototype`) or an array. Any other object is a scalar's serialized value (`Date`,
* `Buffer`, ...) and stays untouched; copying it would replace it with an empty object.
*/
const isRecord = (value) => {
	if (typeof value !== "object" || value === null) return false;
	if (Array.isArray(value)) return true;
	const prototype = Object.getPrototypeOf(value);
	return prototype === null || prototype === Object.prototype;
};
const toError = (reason) => reason instanceof Error ? reason : new Error(String(reason), { cause: reason });
function settlable() {
	let settled = false;
	let resolve;
	let reject;
	const promise = new Promise((res, rej) => {
		resolve = (value) => {
			settled = true;
			res(value);
		};
		reject = (reason) => {
			settled = true;
			rej(reason);
		};
	});
	promise.catch(noop);
	return {
		promise,
		resolve,
		reject,
		get settled() {
			return settled;
		}
	};
}
/** Response keys are client-chosen aliases: define them as own properties so `__proto__` stays a plain key. */
function setOwn(target, key, value) {
	if (key === "__proto__") Object.defineProperty(target, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true
	});
	else target[key] = value;
}
/** A deep copy of delivered data as plain objects and arrays: the engine builds its results from null-prototype objects (`Object.create(null)`), the copy has `Object.prototype`. */
function plainCopy(value) {
	if (Array.isArray(value)) return value.map(plainCopy);
	if (!isRecord(value)) return value;
	const copy = {};
	for (const key of Object.keys(value)) setOwn(copy, key, plainCopy(value[key]));
	return copy;
}
const isLabelArgument = (argument) => argument.name.value === "label";
const labelValue = (directive) => directive.arguments?.find(isLabelArgument)?.value;
const isDeferDirective = (node) => node.directives?.some((directive) => directive.name.value === "defer") ?? false;
/**
* Gives every unlabeled `@defer` a label, so a pending delivery can be matched to its fragment. A generated label never
* equals a label the document already uses on a `@defer` or `@stream`.
*/
function labelDefers(document) {
	const taken = /* @__PURE__ */ new Set();
	visit(document, { Directive(node) {
		const label = labelValue(node);
		if (label?.kind === Kind.STRING && ["defer", "stream"].includes(node.name.value)) taken.add(label.value);
	} });
	let count = 0;
	const generate = () => {
		let label = `__defer_${count++}`;
		while (taken.has(label)) label = `__defer_${count++}`;
		return label;
	};
	return visit(document, { Directive(node) {
		const labelled = node.arguments?.some((argument$1) => isLabelArgument(argument$1) && argument$1.value.kind !== Kind.NULL);
		if (node.name.value !== "defer" || labelled) return void 0;
		const label = {
			kind: Kind.STRING,
			value: generate()
		};
		const argument = {
			kind: Kind.ARGUMENT,
			name: {
				kind: Kind.NAME,
				value: "label"
			},
			value: label
		};
		return {
			...node,
			arguments: [...(node.arguments ?? []).filter((other) => !isLabelArgument(other)), argument]
		};
	} });
}
/** Documents are module constants or cached per executor, so one index serves every call of a document. */
const indexes = /* @__PURE__ */ new WeakMap();
const labelOf = (node) => {
	const directive = node.directives?.find((candidate) => candidate.name.value === "defer");
	const label = directive && labelValue(directive);
	return label?.kind === Kind.STRING ? label.value : void 0;
};
function indexOf(document) {
	const known = indexes.get(document);
	if (known) return known;
	const fragments = /* @__PURE__ */ new Map();
	for (const definition of document.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
	const defers = [];
	let conditional = false;
	let hasStreams = false;
	const register = (node) => {
		if (!isDeferDirective(node)) return;
		const label = labelOf(node);
		const fragment = node.kind === Kind.INLINE_FRAGMENT ? node : fragments.get(node.name.value);
		if (label !== void 0 && fragment) defers.push({
			label,
			selectionSet: fragment.selectionSet
		});
	};
	visit(document, {
		InlineFragment: register,
		FragmentSpread: register,
		Directive(node) {
			if (node.name.value === "stream") hasStreams = true;
			if (node.name.value === "skip" || node.name.value === "include" || (node.name.value === "defer" || node.name.value === "stream") && node.arguments?.some((arg) => arg.name.value === "if")) conditional = true;
		}
	});
	const index = {
		fragments,
		defers,
		conditional,
		hasStreams,
		plans: /* @__PURE__ */ new Map(),
		defaults: /* @__PURE__ */ new Map()
	};
	indexes.set(document, index);
	return index;
}
/** The boolean defaults of the variables of the operation `operationName` selects. */
function defaultsOf(document, operationName) {
	const index = indexOf(document);
	const known = index.defaults.get(operationName);
	if (known) return known;
	const defaults = /* @__PURE__ */ new Map();
	for (const variable of getOperationAST(document, operationName)?.variableDefinitions ?? []) if (variable.defaultValue?.kind === Kind.BOOLEAN) defaults.set(variable.variable.name.value, variable.defaultValue.value);
	index.defaults.set(operationName, defaults);
	return defaults;
}
/**
* Selection and response keys of each labeled `@defer` fragment; nested `@defer` fragments are listed under their own
* label. Selections a `@skip` / `@include` leaves out do not count: the response has no such key. A document without
* `@skip` / `@include` yields the same fragments for every call, so they are built once and shared: the types are read-only.
*/
function collectDeferredFragments(document, included, active) {
	const index = indexOf(document);
	if (index.unconditional) return index.unconditional;
	const { fragments } = index;
	/** Collects the fields of the object level of `set` into `keys`, and the labels of its `@defer` fragments into `children`. */
	const collect = (set, keys, children) => {
		for (const selection of set.selections) {
			if (!included(selection)) continue;
			if (selection.kind === Kind.FIELD) keys.add(selection.alias?.value ?? selection.name.value);
			else if (isDeferDirective(selection) && active(selection)) {
				const child = labelOf(selection);
				if (child !== void 0) children.push(child);
			} else {
				const inner = selection.kind === Kind.INLINE_FRAGMENT ? selection : fragments.get(selection.name.value);
				if (inner) collect(inner.selectionSet, keys, children);
			}
		}
	};
	const registered = /* @__PURE__ */ new Map();
	for (const { label, selectionSet } of index.defers) {
		const keys = /* @__PURE__ */ new Set();
		const children = [];
		collect(selectionSet, keys, children);
		registered.set(label, {
			keys: [...keys],
			children,
			selectionSet
		});
	}
	/** Every fragment nested below `children` at any depth, once each. */
	const descendants = (children, seen) => children.flatMap((child) => {
		const entry = registered.get(child);
		if (!entry || seen.has(child)) return [];
		seen.add(child);
		return [{
			label: child,
			keys: entry.keys
		}, ...descendants(entry.children, seen)];
	});
	const result = /* @__PURE__ */ new Map();
	for (const [label, { keys, children, selectionSet }] of registered) result.set(label, {
		keys,
		nested: descendants(children, /* @__PURE__ */ new Set()),
		selectionSet
	});
	if (!index.conditional) index.unconditional = result;
	return result;
}
/** Whether the `if` argument of a `@stream` / `@skip` / `@include` directive is true: a variable is read from the variables, then its default; a missing value counts as true. */
const conditionHolds = (directive, variables, defaults) => {
	const value = directive.arguments?.find((argument) => argument.name.value === "if")?.value;
	if (!value) return true;
	if (value.kind === Kind.BOOLEAN) return value.value;
	if (value.kind === Kind.VARIABLE) {
		const name = value.name.value;
		return (variables && Object.hasOwn(variables, name) ? variables[name] : defaults.get(name) ?? true) !== false;
	}
	return true;
};
const plainAccess = {
	read: (node, key) => node[key],
	write: setOwn
};
/**
* Walks `set` over delivered data and calls `onStream` for every list at a field selected with an enabled `@stream`,
* after the items of that list were walked. Selections are followed by response key, through fragments of any kind.
*/
function createStreamWalker(document, operationName, variables) {
	const operation = getOperationAST(document, operationName);
	const { fragments, hasStreams } = indexOf(document);
	const defaults = defaultsOf(document, operationName);
	const walk = (set, node, onStream, access = plainAccess) => {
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
				if (into) value.forEach((item) => isRecord(item) && walk(into, item, onStream, access));
				if (isStreamField(selection, variables, defaults)) onStream(node, key, selection);
			} else if (into && isRecord(value)) walk(into, value, onStream, access);
		}
	};
	return {
		hasStreams,
		active: (node) => Boolean(node.directives?.some((d) => d.name.value === "defer" && conditionHolds(d, variables, defaults))),
		included: (node) => (node.directives ?? []).every((directive) => (directive.name.value !== "include" || conditionHolds(directive, variables, defaults)) && (directive.name.value !== "skip" || !conditionHolds(directive, variables, defaults))),
		root: (data, onStream) => {
			if (operation) walk(operation.selectionSet, data, onStream);
		},
		walk
	};
}
const isStreamField = (field, variables, defaults) => {
	const directive = field.directives?.find((candidate) => candidate.name.value === "stream");
	return !!directive && conditionHolds(directive, variables, defaults);
};
/**
* Builds the loader data from the parts of one delivery. Every object and list of the data is registered under its
* response path, so a later part finds its target by path even when it sits behind a promise. Data a later part
* delivers is shaped the same way as the initial data: `@stream` lists, also inside `@defer` fragments and streamed
* items, become `Streamed` values before the promises that hold them settle.
*/
function createTree(deferred, walker, policy, toThrown) {
	const nodes = /* @__PURE__ */ new Map();
	const pendings = /* @__PURE__ */ new Map();
	const settlables = [];
	const placeholders = /* @__PURE__ */ new WeakMap();
	const errors = [];
	/** Response keys are GraphQL names, so they never contain a dot and never start with a digit: the join is unambiguous. */
	const pathKey = (path) => path.join(".");
	/**
	* Placeholders created ahead of their pending delivery, for the fields of `@defer` fragments nested in an announced
	* one at the same object level. Keyed by object path and label; the nested delivery adopts them when it is announced.
	*/
	const reserved = /* @__PURE__ */ new Map();
	const reservedKey = (path, label) => `${pathKey(path)}|${label}`;
	const fragmentOf = (state) => deferred.get(state.label ?? "");
	const open = () => {
		const created = settlable();
		settlables.push(created);
		return created;
	};
	/**
	* Applies the errors of a part: under `'throw'` they reject through `reject`, which returns whether a promise was left
	* to take them, and the errors no promise took are collected for `completed`. Under `'return'` they are collected.
	* Returns whether a promise was rejected.
	*/
	const report = (list, reject) => {
		if (!list?.length) return false;
		if (policy === "return") {
			errors.push(...list);
			return false;
		}
		const rejected = reject(toThrown([...list]));
		if (!rejected) errors.push(...list);
		return rejected;
	};
	/** Rejects the promises of `fields` that are still open; returns whether there was one. */
	const rejectOpen = (fields, reason) => {
		const pending = fields.filter((field) => !field.settled);
		pending.forEach((field) => field.reject(reason));
		return pending.length > 0;
	};
	const waiting = /* @__PURE__ */ new Map();
	const ready = [];
	const stagedStreams = /* @__PURE__ */ new WeakMap();
	function register(path, node) {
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
	function shapeChild(value, parent, key) {
		return typeof value === "object" && value !== null ? shape(value, [...parent, key]) : value;
	}
	function shape(value, path) {
		if (Array.isArray(value)) {
			const list = value.map((item, index) => shapeChild(item, path, index));
			register(path, list);
			return list;
		}
		if (!isRecord(value)) return value;
		const copy = {};
		for (const key of Object.keys(value)) {
			const item = value[key];
			setOwn(copy, key, shapeChild(item, path, key));
		}
		register(path, copy);
		return copy;
	}
	/** The placeholder behind a field whose delivered value is still being shaped. */
	const stagedAt = (node, key) => {
		const existing = node[key];
		const placeholder = existing instanceof Promise ? placeholders.get(existing) : void 0;
		return placeholder?.staged === void 0 ? void 0 : placeholder;
	};
	const stagedAccess = {
		read: (node, key) => {
			const placeholder = stagedAt(node, key);
			return placeholder ? placeholder.staged : node[key];
		},
		write: (node, key, value) => {
			const placeholder = stagedAt(node, key);
			if (placeholder) placeholder.staged = value;
			else setOwn(node, key, value);
		}
	};
	/**
	* Merges delivered data into the object or list already in the tree. A promise that receives its value is not
	* settled yet: it is collected in `staged` and settles once the value has its final shape.
	*/
	function merge(target, incoming, path, staged) {
		for (const [key, value] of Object.entries(incoming)) {
			const existing = Object.hasOwn(target, key) ? target[key] : void 0;
			const placeholder = existing instanceof Promise ? placeholders.get(existing) : void 0;
			if (placeholder) {
				if (placeholder.value === void 0 && placeholder.staged === void 0) {
					const shaped = shapeChild(value, path, key);
					if (isRecord(shaped)) placeholder.value = shaped;
					placeholder.staged = shaped;
					staged.push(placeholder);
				} else if (isRecord(value) && placeholder.value) merge(placeholder.value, value, [...path, key], staged);
			} else if (existing === void 0) setOwn(target, key, shapeChild(value, path, key));
			else if (isRecord(existing) && isRecord(value) && Array.isArray(existing) === Array.isArray(value)) merge(existing, value, [...path, key], staged);
		}
	}
	/** Turns the list at `key` of `parent` into the open stream of `state`. */
	function openStream(state, parent, key, write) {
		const list = parent[key];
		if (!Array.isArray(list)) return;
		state.armed = true;
		state.tail = open();
		state.size = list.length;
		write(parent, key, {
			items: list,
			next: state.tail.promise
		});
	}
	/** Prepares a pending delivery as soon as the object it targets is in the tree. */
	function arm(state) {
		const node = nodes.get(pathKey(state.path));
		if (!node) return;
		if (Array.isArray(node)) {
			openStream(state, nodes.get(pathKey(state.path.slice(0, -1))), state.path.at(-1), setOwn);
			return;
		}
		state.armed = true;
		const placeholder = (key) => {
			const field = Object.assign(open(), { key });
			placeholders.set(field.promise, { settlable: field });
			setOwn(node, key, field.promise);
			return field;
		};
		const own = reservedKey(state.path, state.label ?? "");
		state.fields.push(...reserved.get(own) ?? []);
		reserved.delete(own);
		const fragment = fragmentOf(state);
		for (const key of fragment?.keys ?? []) if (!Object.hasOwn(node, key)) state.fields.push(placeholder(key));
		for (const { label, keys } of fragment?.nested ?? []) {
			const list = keys.filter((key) => !Object.hasOwn(node, key)).map(placeholder);
			if (list.length) reserved.set(reservedKey(state.path, label), list);
		}
	}
	/** Removes and returns the placeholders of the fragments nested in a pending delivery's fragment that no delivery adopted. */
	const takeUnadopted = (state) => (fragmentOf(state)?.nested ?? []).flatMap(({ label }) => {
		const key = reservedKey(state.path, label);
		const fields = reserved.get(key) ?? [];
		reserved.delete(key);
		return fields;
	});
	let byPath;
	function indexPending(index, state) {
		const key = pathKey(state.path);
		const siblings = index.get(key);
		if (siblings) siblings.add(state);
		else index.set(key, new Set([state]));
	}
	/** Passes a failed field to the first pending fragment still delivering it at the same object. */
	function handOver(field, failed) {
		if (!byPath) {
			byPath = /* @__PURE__ */ new Map();
			for (const state of pendings.values()) indexPending(byPath, state);
		}
		for (const other of byPath.get(pathKey(failed.path)) ?? []) if (fragmentOf(other)?.keys.includes(field.key)) {
			other.fields.push(field);
			return true;
		}
		return false;
	}
	function announce(pending, walkInitial = false) {
		for (const { id, path, label } of pending ?? []) {
			const state = {
				path,
				label,
				armed: false,
				fields: [],
				size: 0
			};
			pendings.set(id, state);
			if (byPath) indexPending(byPath, state);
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
	const shapeStream = (access) => (parent, key, field) => {
		const list = access.read(parent, key);
		const id = stagedStreams.get(list);
		const state = id === void 0 ? void 0 : pendings.get(id);
		if (!state) {
			access.write(parent, key, {
				items: list,
				next: Promise.resolve(null)
			});
			return;
		}
		state.selection = field.selectionSet;
		const view = { [key]: list };
		openStream(state, view, key, setOwn);
		access.write(parent, key, view[key]);
	};
	function apply(part) {
		announce(part.pending);
		report(part.errors, (reason) => rejectOpen(settlables, reason));
		for (const entry of part.incremental ?? []) {
			const state = pendings.get(entry.id);
			if (!state) continue;
			if ("items" in entry) {
				const { tail } = state;
				if (!tail) {
					errors.push(...entry.errors ?? []);
					continue;
				}
				if (report(entry.errors, (reason) => {
					tail.reject(reason);
					return true;
				})) {
					state.tail = void 0;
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
				const next = open();
				tail.resolve({
					items,
					next: next.promise
				});
				state.tail = next;
			} else {
				const path = entry.subPath ? [...state.path, ...entry.subPath] : state.path;
				const target = nodes.get(pathKey(path));
				report(entry.errors, (reason) => rejectOpen(state.fields, reason));
				if (isRecord(target)) {
					const staged = [];
					merge(target, entry.data, path, staged);
					const selectionSet = fragmentOf(state)?.selectionSet;
					if (walker.hasStreams && selectionSet) walker.walk(selectionSet, target, shapeStream(stagedAccess), stagedAccess);
					for (const placeholder of staged) {
						placeholder.settlable.resolve(placeholder.staged);
						placeholder.staged = void 0;
					}
				}
			}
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
			const fields = failed?.length ? [...state.fields, ...takeUnadopted(state)] : state.fields;
			const own = failed?.length ? fields.filter((field) => !handOver(field, state)) : fields;
			report(failed, (reason) => {
				const rejected = rejectOpen(own, reason);
				state.tail?.reject(reason);
				return rejected || !!state.tail;
			});
			for (const field of own) if (!field.settled) field.resolve(void 0);
			state.tail?.resolve(null);
		}
	}
	return {
		errors,
		start(data, pending) {
			const shaped = data ? shape(data, []) : null;
			announce(pending, walker.hasStreams);
			if (walker.hasStreams && shaped) walker.root(shaped, shapeStream(plainAccess));
			return shaped;
		},
		apply,
		finish() {
			for (const state of pendings.values()) {
				state.fields.forEach((field) => field.resolve(void 0));
				state.tail?.resolve(null);
			}
			for (const fields of reserved.values()) fields.forEach((field) => field.resolve(void 0));
			reserved.clear();
		},
		fail(reason) {
			for (const created of settlables) created.reject(reason);
		}
	};
}
/**
* Settles with `work`, or rejects as soon as `signal` aborts (a resolver may ignore the signal). A value `work` produces
* after the abort is handed to `discard`, so its resources can be released.
*/
function untilAborted(signal, work, discard) {
	return new Promise((resolve, reject) => {
		let aborted = false;
		const onAbort = () => {
			aborted = true;
			reject(toError(signal.reason));
		};
		if (signal.aborted) onAbort();
		else signal.addEventListener("abort", onAbort, { once: true });
		work.then((value) => aborted ? discard(value) : resolve(value), reject).finally(() => signal.removeEventListener("abort", onAbort));
	});
}
const closeStream = (results) => {
	Promise.resolve(results.return?.()).catch(noop);
};
/** Only the assembler sees per-field promises. Group the selected fields by their active directive
* at each response path. Never attach a late patch to the object returned as initial data. */
function projectDelivery(document, operationName, variables, walker, source) {
	const { fragments, conditional, plans } = indexOf(document);
	const defaults = defaultsOf(document, operationName);
	const operation = getOperationAST(document, operationName);
	if (!operation || !isRecord(source)) return {
		data: source,
		deferred: null
	};
	function observe(promise) {
		promise.catch(noop);
		return promise;
	}
	function plan(sets) {
		const groups = /* @__PURE__ */ new Map();
		const streams = /* @__PURE__ */ new Set();
		const children = /* @__PURE__ */ new Map();
		const fields = /* @__PURE__ */ new Map();
		let incremental = false;
		function collect(set, owner, enabled = true) {
			for (const selection$1 of set.selections) {
				if (selection$1.directives?.some((directive) => {
					const name = directive.name.value;
					if (name !== "skip" && name !== "include") return false;
					const condition = directive.arguments?.find((arg) => arg.name.value === "if")?.value;
					return condition?.kind === Kind.BOOLEAN && condition.value === (name === "skip");
				})) continue;
				const included = enabled && walker.included(selection$1);
				if (selection$1.directives?.some((d) => {
					if (d.name.value !== "defer" && d.name.value !== "stream") return false;
					const condition = d.arguments?.find((arg) => arg.name.value === "if")?.value;
					return condition?.kind !== Kind.BOOLEAN || condition.value;
				})) incremental = true;
				if (selection$1.kind === Kind.FIELD) {
					const key = selection$1.alias?.value ?? selection$1.name.value;
					if (included) owner?.add(key);
					if (included && isStreamField(selection$1, variables, defaults)) streams.add(key);
					if (selection$1.selectionSet) {
						const branches = fields.get(key) ?? [];
						branches.push({
							set: selection$1.selectionSet,
							enabled: included
						});
						fields.set(key, branches);
					}
					continue;
				}
				const body = selection$1.kind === Kind.INLINE_FRAGMENT ? selection$1 : fragments.get(selection$1.name.value);
				if (!body) continue;
				const label = labelOf(selection$1);
				if (included && label !== void 0 && walker.active(selection$1)) {
					const keys = groups.get(label) ?? /* @__PURE__ */ new Set();
					groups.set(label, keys);
					collect(body.selectionSet, keys);
				} else collect(body.selectionSet, owner, included);
			}
		}
		for (const { set, enabled } of sets) collect(set, void 0, enabled);
		for (const [key, nested] of fields) {
			const child = plan(nested);
			if (child.incremental) children.set(key, child);
		}
		return {
			incremental: incremental || children.size > 0,
			groups: Array.from(groups, ([label, keys]) => [label, Array.from(keys)]),
			children,
			streams
		};
	}
	function split(value, selection$1) {
		if (Array.isArray(value)) {
			const items = value.map((item) => split(item, selection$1));
			return {
				data: items.map((item) => item.data),
				deferred: items.map((item) => item.deferred)
			};
		}
		if (!isRecord(value)) return {
			data: value,
			deferred: null
		};
		const data = {};
		const deferred = {};
		let projected;
		for (const key of Object.keys(value)) {
			const field = value[key];
			const child = selection$1.children.get(key);
			if (selection$1.streams.has(key)) {
				const project = (chunk) => {
					if (!child || !isRecord(chunk) || !Array.isArray(chunk.items)) return chunk;
					return {
						items: chunk.items.map((item) => item === null ? null : split(item, child)),
						next: observe(Promise.resolve(chunk.next).then(project))
					};
				};
				if (field instanceof Promise) setOwn(deferred, key, observe(field.then(project)));
				else setOwn(deferred, key, project(field));
			} else if (field instanceof Promise) {
				if (child) {
					const view = field.then((result) => split(result, child));
					setOwn(deferred, key, observe(view.then((result) => result.deferred)));
					(projected ??= /* @__PURE__ */ new Map()).set(key, observe(view.then((result) => result.data)));
				}
			} else if (child) {
				const view = split(field, child);
				setOwn(data, key, view.data);
				setOwn(deferred, key, view.deferred);
			} else setOwn(data, key, field);
		}
		for (const [label, keys] of selection$1.groups) {
			if (Object.hasOwn(deferred, label)) throw new Error(`The @defer label "${label}" conflicts with a deferred response path.`);
			const fields = keys.map((key) => {
				if (Object.hasOwn(data, key)) return data[key];
				return projected?.get(key) ?? (Object.hasOwn(value, key) ? value[key] : void 0);
			});
			setOwn(deferred, label, observe(Promise.all(fields).then((resolved) => {
				const result = {};
				keys.forEach((key, i) => {
					if (!selection$1.streams.has(key)) setOwn(result, key, resolved[i]);
				});
				return result;
			})));
		}
		return {
			data,
			deferred
		};
	}
	let selection = plans.get(operationName);
	if (!selection) {
		selection = plan([{
			set: operation.selectionSet,
			enabled: true
		}]);
		if (!conditional) plans.set(operationName, selection);
	}
	return split(source, selection);
}
/** Creates the executor loaders and actions call: `execute({ request, context }, { query, variables })`. */
function createInProcessExecutor(engine, options) {
	return createFieldExecutor(engine, options, projectDelivery);
}
/** Internal assembler entry point for exercising patch ownership independently of the public projection. */
function createFieldExecutor(engine, { createContext, toThrown = (errors) => errors[0] }, project) {
	const validated = /* @__PURE__ */ new WeakMap();
	const labelled = /* @__PURE__ */ new WeakMap();
	const incremental = /* @__PURE__ */ new WeakSet();
	const labelOnce = (document) => {
		const known = labelled.get(document);
		if (known) return known;
		const result = labelDefers(document);
		labelled.set(document, result);
		visit(result, { Directive(node) {
			if (node.name.value !== "defer" && node.name.value !== "stream") return void 0;
			incremental.add(result);
			return BREAK;
		} });
		return result;
	};
	const validateOnce = (document) => {
		const known = validated.get(document);
		if (known) return known;
		const errors = engine.validate(document);
		validated.set(document, errors);
		return errors;
	};
	return async function executeInProcess(args, operation) {
		const policy = operation.errorPolicy ?? "throw";
		const { request } = args;
		const contextValue = createContext(args);
		const { signal } = contextValue;
		signal.throwIfAborted();
		const failed = (errors) => {
			if (policy === "throw") throw toThrown(errors);
			return {
				data: null,
				deferred: null,
				errors,
				completed: Promise.resolve(errors)
			};
		};
		const { query, variables, operationName } = operation;
		const invalid = validateOnce(query);
		if (invalid.length) return failed(invalid);
		if (getOperationAST(query, operationName)?.operation === "mutation" && ["GET", "HEAD"].includes(request.method)) return failed([new GraphQLError(`Mutations are not allowed in ${request.method} requests.`)]);
		const document = labelOnce(query);
		const result = await untilAborted(signal, engine.executeIncrementally({
			schema: engine.schema,
			document,
			variableValues: variables,
			operationName,
			contextValue
		}), (late) => {
			if ("initialResult" in late) closeStream(late.subsequentResults);
		});
		const initial = "initialResult" in result ? result.initialResult : result;
		const subsequent = "initialResult" in result ? result.subsequentResults : void 0;
		if (initial.errors?.length && policy === "throw") {
			if (subsequent) closeStream(subsequent);
			throw toThrown(initial.errors);
		}
		if (!subsequent && !incremental.has(document)) {
			const data$1 = initial.data ? plainCopy(initial.data) : null;
			return {
				data: data$1,
				deferred: data$1 === null ? null : {},
				...initial.errors && { errors: initial.errors },
				completed: Promise.resolve(initial.errors ?? [])
			};
		}
		const walker = createStreamWalker(document, operationName, variables);
		const tree = createTree(collectDeferredFragments(document, walker.included, walker.active), walker, policy, toThrown);
		const data = tree.start(initial.data, initial.pending ?? []);
		let view;
		try {
			view = project?.(document, operationName, variables, walker, data);
		} catch (error) {
			if (subsequent) closeStream(subsequent);
			tree.fail(toError(error));
			throw error;
		}
		const base = {
			data: view ? view.data : data,
			deferred: view ? view.deferred : {},
			...initial.errors && { errors: initial.errors }
		};
		if (!subsequent) return {
			...base,
			completed: Promise.resolve(initial.errors ?? [])
		};
		const completed = (async () => {
			let stop;
			const stopped = new Promise((resolve) => {
				stop = () => resolve(null);
			});
			const onAbort = () => {
				tree.fail(toError(signal.reason));
				closeStream(subsequent);
				stop();
			};
			if (signal.aborted) onAbort();
			else signal.addEventListener("abort", onAbort, { once: true });
			try {
				for (let next = await Promise.race([subsequent.next(), stopped]); next && !next.done; next = await Promise.race([subsequent.next(), stopped])) tree.apply(next.value);
				tree.finish();
			} catch (error) {
				closeStream(subsequent);
				tree.fail(toError(error));
			} finally {
				signal.removeEventListener("abort", onAbort);
			}
			return [...initial.errors ?? [], ...tree.errors];
		})();
		return {
			...base,
			completed
		};
	};
}

//#endregion
//#region src/graphql/remote-handler.ts
/** The media type of a remote executor response: one `RemoteFrame` per line. */
const REMOTE_CONTENT_TYPE = "application/x-ndjson";
const isIterable = (result) => Symbol.asyncIterator in result;
/**
* The protocol side of a remote executor: the NDJSON framing of results and of the effects an operation
* produced. Parsing, validation and the protections of the HTTP layer stay with the server it is mounted in.
*/
function createRemoteHandler(options = {}) {
	const report = (error) => {
		try {
			options.onError?.(error);
		} catch {}
	};
	const channels = /* @__PURE__ */ new WeakMap();
	return {
		emitterFor(request) {
			const pending = [];
			channels.set(request, pending);
			return (name, ...[payload]) => void pending.push({
				t: "effect",
				n: name,
				p: payload
			});
		},
		respond(request, result) {
			const pending = channels.get(request) ?? [];
			const encoder = new TextEncoder();
			const line = (frame) => encoder.encode(`${JSON.stringify(frame)}\n`);
			const iterator = isIterable(result) ? result[Symbol.asyncIterator]() : void 0;
			let first = true;
			const body = new ReadableStream({
				async pull(controller) {
					try {
						const part = iterator ? await iterator.next() : {
							done: false,
							value: result
						};
						for (const effect of pending.splice(0)) controller.enqueue(line(effect));
						if (part.done) return controller.close();
						const last = !iterator || part.value.hasNext === false;
						if (last) {
							await iterator?.return?.();
							for (const effect of pending.splice(0)) controller.enqueue(line(effect));
						}
						controller.enqueue(line({
							t: first ? "result" : "next",
							r: part.value
						}));
						first = false;
						if (last) controller.close();
					} catch (error) {
						for (const effect of pending.splice(0)) controller.enqueue(line(effect));
						controller.enqueue(line({
							t: "fail",
							m: "Unexpected error."
						}));
						controller.close();
						report(error);
						try {
							await iterator?.return?.();
						} catch (cleanupError) {
							report(cleanupError);
						}
					}
				},
				async cancel(reason) {
					await iterator?.return?.(reason);
				}
			});
			return new Response(body, { headers: {
				"content-type": REMOTE_CONTENT_TYPE,
				"cache-control": "no-store"
			} });
		}
	};
}

//#endregion
//#region src/graphql/remote-engine.ts
/** The executor refused an operation or answered something that is not a result, for example with `401 token_expired`. */
var RemoteExecutorError = class extends Error {
	constructor(status, code) {
		super(`The executor answered ${status}${code ? `: ${code}` : ""}`);
		this.status = status;
		this.code = code;
		this.name = "RemoteExecutorError";
	}
};
const revive = (part) => {
	const toError$1 = (error) => {
		const revived = new GraphQLError(error.message, {
			path: error.path,
			extensions: error.extensions
		});
		if (error.locations) Object.defineProperty(revived, "locations", {
			value: error.locations,
			enumerable: true
		});
		return revived;
	};
	const withErrors = (entry) => entry.errors ? {
		...entry,
		errors: entry.errors.map(toError$1)
	} : entry;
	const wire = part;
	return {
		...withErrors(wire),
		...wire.incremental && { incremental: wire.incremental.map(withErrors) },
		...wire.completed && { completed: wire.completed.map(withErrors) }
	};
};
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isPath = (value) => Array.isArray(value) && value.every((key) => typeof key === "string" || Number.isInteger(key) && key >= 0);
const validEntries = (value, check) => value === void 0 || Array.isArray(value) && value.every((entry) => isObject(entry) && check(entry));
const hasValidErrors = ({ errors }) => !(Array.isArray(errors) && errors.length === 0) && validEntries(errors, (error) => typeof error.message === "string" && (error.path === void 0 || isPath(error.path)) && (error.extensions === void 0 || isObject(error.extensions)) && validEntries(error.locations, (loc) => Number.isInteger(loc.line) && Number.isInteger(loc.column)));
const isResult = (part, initial) => {
	if (!isObject(part) || !hasValidErrors(part)) return false;
	if (part.extensions !== void 0 && !isObject(part.extensions)) return false;
	if (!validEntries(part.pending, (entry) => typeof entry.id === "string" && isPath(entry.path) && (entry.label === void 0 || typeof entry.label === "string"))) return false;
	if (initial) return (part.data === null || isObject(part.data) || part.data === void 0 && part.errors !== void 0) && (part.hasNext === void 0 || typeof part.hasNext === "boolean") && part.incremental === void 0 && part.completed === void 0;
	if (typeof part.hasNext !== "boolean" || part.data !== void 0) return false;
	return validEntries(part.completed, (entry) => typeof entry.id === "string" && hasValidErrors(entry)) && validEntries(part.incremental, (entry) => hasValidErrors(entry) && (entry.id === void 0 ? isPath(entry.path) : typeof entry.id === "string") && (entry.subPath === void 0 || isPath(entry.subPath)) && (entry.items === void 0 ? entry.data === null || isObject(entry.data) : entry.data === void 0 && Array.isArray(entry.items)));
};
/** Whether a parsed line has the discriminator and the fields its reader uses. */
const isFrame = (value) => {
	if (typeof value !== "object" || value === null) return false;
	const frame = value;
	switch (frame.t) {
		case "effect": return typeof frame.n === "string";
		case "fail": return typeof frame.m === "string";
		case "result":
		case "next": return isResult(frame.r, frame.t === "result");
		default: return false;
	}
};
/** The frames of an NDJSON body; the reader is released when the consumer stops. */
async function* readFrames(body) {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	const parse$1 = (text) => {
		let frame;
		try {
			frame = JSON.parse(text);
		} catch {}
		if (!isFrame(frame)) throw new Error("The executor sent a response that is not a frame stream");
		return frame;
	};
	let buffer = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			const text = decoder.decode(value, { stream: true });
			let offset = 0;
			for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", offset)) {
				const line = buffer + text.slice(offset, end);
				buffer = "";
				offset = end + 1;
				if (line.trim()) yield parse$1(line);
			}
			buffer += text.slice(offset);
		}
		buffer += decoder.decode();
		if (buffer.trim()) yield parse$1(buffer);
	} finally {
		await reader.cancel().catch(() => void 0);
	}
}
/**
* An {@link Engine} that sends the operation to an executor endpoint instead of running resolvers. It keeps the schema,
* so `createInProcessExecutor` validates locally, it applies the executor's effects before it returns the
* result they belong to, and it hands incremental parts back in graphql-js shape, so `Deferred`, `Streamed` and the
* error policies work as for the local engine.
*/
function createRemoteEngine({ schema, url, fetch: transport, request, effects, rules = [] }) {
	const target = new URL(url);
	const service = target.protocol === "service:";
	if (!target.hostname || target.username || target.password || !service && !["http:", "https:"].includes(target.protocol)) throw new Error("Expected an HTTP(S) or service:// GraphQL target without credentials.");
	const allRules = [...specifiedRules, ...rules];
	const printed = /* @__PURE__ */ new WeakMap();
	async function executeIncrementally({ document, variableValues, operationName, contextValue }) {
		const { headers, state, fetch: requestTransport, resolveConnection } = await request(contextValue);
		let query = printed.get(document);
		if (query === void 0) {
			query = print(document);
			printed.set(document, query);
		}
		const init = {
			method: "POST",
			redirect: "error",
			signal: contextValue.signal,
			headers: {
				...Object.fromEntries(new Headers(headers)),
				"content-type": "application/json",
				accept: REMOTE_CONTENT_TYPE
			},
			body: JSON.stringify({
				query,
				variables: variableValues,
				operationName,
				extensions: { state }
			})
		};
		let response;
		if (service) {
			if (!resolveConnection) throw new Error(`No GraphQL connection resolver for service "${target.hostname}".`);
			const connection = await resolveConnection(new URL(target));
			contextValue.signal.throwIfAborted();
			response = await connection.fetch(connection.url.href, init);
		} else response = await (requestTransport ?? transport ?? globalThis.fetch)(target.href, init);
		if (!response.body || !(response.headers.get("content-type") ?? "").startsWith(REMOTE_CONTENT_TYPE)) {
			const json = await response.json().catch(() => void 0);
			const body = typeof json === "object" && json !== null ? json : {};
			if (Array.isArray(body.errors) && isResult(body, true)) return revive(body);
			throw new RemoteExecutorError(response.status, typeof body.error === "string" ? body.error : void 0);
		}
		const frames = readFrames(response.body);
		/** The next result part; the effects before it are applied first. */
		const nextPart = async (expected) => {
			for (;;) {
				const { done, value: frame } = await frames.next();
				if (done) return void 0;
				if (frame.t === "effect") {
					if (!Object.hasOwn(effects, frame.n)) throw new Error(`The executor sent the effect "${frame.n}", which this project does not handle`);
					await effects[frame.n](contextValue, frame.p);
				} else if (frame.t === "fail") throw new Error(frame.m);
				else if (frame.t === expected) return revive(frame.r);
				else throw new Error("The executor sent a result frame out of order");
			}
		};
		let initial;
		try {
			initial = await nextPart("result");
			if (!initial) throw new Error("The executor closed the response without a result");
		} catch (error) {
			await frames.return();
			throw error;
		}
		if (!initial.hasNext) {
			await frames.return();
			return initial;
		}
		const subsequentResults = (async function* () {
			try {
				for (;;) {
					const part = await nextPart("next");
					if (!part) return;
					yield part;
					if (!part.hasNext) return;
				}
			} finally {
				await frames.return();
			}
		})();
		const closeParts = subsequentResults.return.bind(subsequentResults);
		subsequentResults.return = async (value) => {
			await frames.return();
			return closeParts(value);
		};
		return {
			initialResult: initial,
			subsequentResults
		};
	}
	return {
		schema,
		rules: allRules.slice(specifiedRules.length),
		validate: (document) => validate(schema, document, allRules),
		executeIncrementally,
		async execute(args) {
			const result = await executeIncrementally(args);
			if (!("initialResult" in result)) return result;
			return (async function* () {
				try {
					yield result.initialResult;
					yield* result.subsequentResults;
				} finally {
					await result.subsequentResults.return();
				}
			})();
		}
	};
}

//#endregion
//#region src/graphql/schema.ts
/** Throws when a `Type.field` resolver is provided by more than one source. */
function assertNoResolverConflicts(sources) {
	const owners = /* @__PURE__ */ new Map();
	for (const { name, resolvers } of sources) for (const [typeName, fields] of Object.entries(resolvers ?? {})) {
		if (fields instanceof GraphQLScalarType || typeof fields !== "object" || fields === null) continue;
		for (const fieldName of Object.keys(fields)) {
			if (fieldName.startsWith("__")) continue;
			const field = `${typeName}.${fieldName}`;
			const owner = owners.get(field);
			if (owner !== void 0) throw new Error(`Resolver conflict: ${field} is implemented by both "${owner}" and "${name}".`);
			owners.set(field, name);
		}
	}
}
/** The definitions of a source's SDL, each node carrying the source `name`; `parse` rejects an empty string. */
function definitionsOf(typeDefs, name) {
	return typeDefs === "" ? [] : parse(new Source(typeDefs, name)).definitions;
}
/**
* The `Type.field` coordinates a source's SDL defines or extends, and the enum and scalar types it defines. The resolver
* map of an enum holds its internal values and that of a scalar its `coerceOutputValue`, `coerceInputValue` and
* `coerceInputLiteral`: implementations of a type, not fields.
*/
function declarations(typeDefs) {
	const fields = /* @__PURE__ */ new Set();
	const leafTypes = /* @__PURE__ */ new Set();
	for (const definition of definitionsOf(typeDefs)) if (definition.kind === Kind.ENUM_TYPE_DEFINITION || definition.kind === Kind.SCALAR_TYPE_DEFINITION) leafTypes.add(definition.name.value);
	else if ("fields" in definition && definition.fields) for (const field of definition.fields) fields.add(`${definition.name.value}.${field.name.value}`);
	return {
		fields,
		leafTypes
	};
}
/**
* Throws when a source provides a resolver for a field that its own SDL neither defines nor extends. The
* implementation of an enum or scalar is exempt wherever the type is defined, like a `GraphQLScalarType` instance;
* a value the enum does not declare is still rejected by the schema builder. Run after the conflict check, so a field
* implemented by two sources is reported as a conflict.
*/
function assertResolversOwned(sources) {
	const parsed = sources.map((source) => ({
		...source,
		declared: declarations(source.typeDefs)
	}));
	const leafTypes = new Set(parsed.flatMap(({ declared }) => [...declared.leafTypes]));
	for (const { name, resolvers, declared } of parsed) for (const [typeName, fields] of Object.entries(resolvers ?? {})) {
		if (fields instanceof GraphQLScalarType || typeof fields !== "object" || fields === null) continue;
		if (leafTypes.has(typeName)) continue;
		for (const fieldName of Object.keys(fields)) {
			if (fieldName.startsWith("__") || declared.fields.has(`${typeName}.${fieldName}`)) continue;
			throw new Error(`Resolver ownership: "${name}" resolves ${typeName}.${fieldName}, but its SDL neither defines nor extends it.`);
		}
	}
}
/** The scalars and directives every composed schema has without any source declaring them. */
const builtIns = new GraphQLSchema({
	types: specifiedScalarTypes,
	directives: [
		...specifiedDirectives,
		GraphQLDeferDirective,
		GraphQLStreamDirective
	]
});
/**
* Throws when two definitions declare the same type or the same directive, within one source or across sources, or when
* a source declares a built-in scalar or directive again (a directive declared again would replace the built-in, and
* `@skip(foo: Int)` would break every query that uses `@skip`). The schema merge would fold such declarations into one
* type silently; GraphQL does not allow them, and `extend` is how a source adds to a type. Repeating a field in
* `extend type` stays allowed: it is how an extension resolves a field another extension declares, which
* `assertResolversOwned` requires of it. The rules are those of graphql-js, so the wording and the semantics are its
* own.
*/
function assertNoRedeclarations(sources) {
	const definitions = sources.flatMap(({ name, typeDefs }) => definitionsOf(typeDefs, name));
	const document = {
		kind: Kind.DOCUMENT,
		definitions
	};
	const rules = [{
		rule: UniqueTypeNamesRule,
		hint: "; use `extend` to add to it"
	}, {
		rule: UniqueDirectiveNamesRule,
		hint: ""
	}];
	for (const { rule, hint } of rules) {
		const [error] = validateSDL(document, builtIns, [rule]);
		if (!error) continue;
		const owners = error.nodes.map((node) => node.loc.source.name);
		const [first, second] = owners;
		const both = first === second ? `"${first}" declares it twice` : `"${first}" and "${second}" both declare it`;
		const who = owners.length === 1 ? `"${first}" redeclares it.` : `${both}${hint}.`;
		throw new Error(`Redeclaration: ${error.message} ${who}`);
	}
}
/** What GraphQL's default resolver accepts as a source: an object or a function. */
function isObjectLike(value) {
	return typeof value === "object" && value !== null || typeof value === "function";
}
/**
* Resolver for a root field no source resolves. A value `rootValue` carries for the field is still served like the
* default resolver does (a function is called with the arguments); only a field with nothing behind it fails.
*/
function notImplemented(coordinate) {
	return (source, args, context, info) => {
		const carried = isObjectLike(source) ? Reflect.get(source, info.fieldName) : void 0;
		if (carried === void 0) throw new GraphQLError(`${coordinate} is not implemented yet`, { extensions: { code: "NOT_IMPLEMENTED" } });
		return typeof carried === "function" ? carried.call(source, args, context, info) : carried;
	};
}
/**
* Builds the executable schema from the base and the extensions, with the `@defer` and `@stream` directives declared.
* A `Query` or `Mutation` field without a resolver fails with `NOT_IMPLEMENTED` when selected; fields below the root are
* left to GraphQL's default resolution.
* @throws when two sources implement the same `Type.field` resolver, a source resolves a field its own SDL neither
* defines nor extends, two definitions declare the same type or directive, or the schema declares a `Subscription`
* type without the `subscriptions` option
*/
function composeSchema(base, extensions = [], { unresolvedRootFields = "not-implemented", subscriptions = false } = {}) {
	const sources = [{
		...base,
		name: base.name ?? "base"
	}, ...extensions.map((extension, index) => ({
		...extension,
		name: extension.name ?? `extension #${index + 1}`
	}))];
	assertNoResolverConflicts(sources);
	assertResolversOwned(sources);
	assertNoRedeclarations(sources);
	const schema = makeExecutableSchema({
		typeDefs: sources.map((source) => source.typeDefs),
		resolvers: sources.flatMap((source) => source.resolvers ? [source.resolvers] : [])
	});
	if (unresolvedRootFields === "not-implemented") for (const root of [schema.getQueryType(), schema.getMutationType()]) for (const field of Object.values(root?.getFields() ?? {})) field.resolve ??= notImplemented(`${root?.name}.${field.name}`);
	const composed = new GraphQLSchema({
		...schema.toConfig(),
		directives: [
			...schema.getDirectives(),
			GraphQLDeferDirective,
			GraphQLStreamDirective
		],
		extensions: {
			...schema.extensions,
			[SUBSCRIPTIONS_EXTENSION]: subscriptions
		}
	});
	assertNoSubscriptions(composed);
	return composed;
}

//#endregion
export { REMOTE_CONTENT_TYPE, RemoteExecutorError, composeSchema, createEngine, createInProcessExecutor, createRemoteEngine, createRemoteHandler };
//# sourceMappingURL=graphql.js.map