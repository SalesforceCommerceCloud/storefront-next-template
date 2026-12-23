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
 * Serializes the result-shape model from `operation-shape.ts` and schema-backed variable definitions into TypeScript
 * type text for `generate-in-process.ts`. Result printing retains runtime `Deferred` / `Streamed` wrappers; input
 * printing expands objects and enums, preserving nullability and defaults. No files or runtime values are produced.
 */
import {
    isEnumType,
    isInputObjectType,
    isListType,
    isNonNullType,
    isRequiredInputField,
    isScalarType,
    type DocumentNode,
    type GraphQLInputType,
    type GraphQLSchema,
    typeFromAST,
} from 'graphql';
import {
    DEFAULT_SCALAR_TYPES,
    findOperation,
    scalarTs,
    UnsupportedOperationError,
    type ScalarTypes,
    type Shape,
} from './operation-shape';

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Emits a bare identifier when legal, otherwise a JSON-quoted property key, preserving aliases exactly. */
const propertyName = (key: string) => (IDENTIFIER.test(key) ? key : JSON.stringify(key));

/**
 * Recursively prints a result shape; the generated module supplies any required `Deferred` / `Streamed` imports.
 * @param shape - Valid shape model from `describeOperation`; scalar type text is trusted, not parsed or sanitized.
 * @returns TypeScript type text with optional properties, nullable unions, and parenthesized scalar unions.
 * Does not validate the model, write files, or alter the shape.
 */
export function printShape(shape: Shape): string {
    switch (shape.kind) {
        case 'scalar':
            return shape.ts.includes('|') ? `(${shape.ts})` : shape.ts;
        case 'list':
            return `Array<${printShape(shape.item)}>`;
        case 'streamed': {
            const item = printShape(shape.item);
            if (shape.alternate) return `Array<${printShape(shape.alternate)}> | Streamed<${item}>`;
            return shape.maybe ? `Array<${item}> | Streamed<${item}>` : `Streamed<${item}>`;
        }
        case 'deferred': {
            const of = printShape(shape.of);
            return shape.maybe ? `${of} | Deferred<${of}>` : `Deferred<${of}>`;
        }
        case 'nullable':
            return `${printShape(shape.of)} | null`;
        case 'object': {
            if (!shape.fields.length) return 'Record<string, never>';
            const members = shape.fields.map(
                ({ key, shape: field, optional }) => `${propertyName(key)}${optional ? '?' : ''}: ${printShape(field)};`
            );
            return `{ ${members.join(' ')} }`;
        }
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
function inputTs(
    type: GraphQLInputType,
    schema: GraphQLSchema,
    scalars: ScalarTypes,
    seen: ReadonlySet<string>
): string {
    if (isNonNullType(type)) return inputTs(type.ofType, schema, scalars, seen).replace(/ \| null$/, '');
    /** Adds this input value's nullable suffix; an enclosing non-null branch removes only the trailing suffix. */
    const wrap = (ts: string) => `${ts} | null`;
    if (isListType(type)) return wrap(`Array<${inputTs(type.ofType as GraphQLInputType, schema, scalars, seen)}>`);
    if (isScalarType(type)) {
        return wrap(scalarTs(type.name, scalars));
    }
    if (isEnumType(type))
        return wrap(
            `(${type
                .getValues()
                .map((value) => JSON.stringify(value.name))
                .join(' | ')})`
        );
    if (isInputObjectType(type)) {
        if (seen.has(type.name)) {
            throw new UnsupportedOperationError(`The input type "${type.name}" refers to itself.`);
        }
        const next = new Set(seen).add(type.name);
        const members = Object.values(type.getFields()).map((field) => {
            const required = isRequiredInputField(field);
            return `${propertyName(field.name)}${required ? '' : '?'}: ${inputTs(field.type, schema, scalars, next)};`;
        });
        return wrap(`{ ${members.join(' ')} }`);
    }
    throw new UnsupportedOperationError('Unsupported input type.');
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
export function printVariables({
    schema,
    document,
    operationName,
    scalars = DEFAULT_SCALAR_TYPES,
}: {
    schema: GraphQLSchema;
    document: DocumentNode;
    operationName?: string;
    scalars?: ScalarTypes;
}): string {
    const operation = findOperation(document, operationName);
    const definitions = operation.variableDefinitions ?? [];
    if (!definitions.length) return 'Record<string, never>';
    const members = definitions.map((definition) => {
        const type = typeFromAST(schema, definition.type) as GraphQLInputType | undefined;
        if (!type) throw new UnsupportedOperationError(`Unknown variable type on $${definition.variable.name.value}.`);
        const required = isNonNullType(type) && !definition.defaultValue;
        return `${propertyName(definition.variable.name.value)}${required ? '' : '?'}: ${inputTs(type, schema, scalars, new Set())};`;
    });
    return `{ ${members.join(' ')} }`;
}
