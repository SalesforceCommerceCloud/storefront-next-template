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
 * The in-process output tree: one module per operation with its result and variables types and a typed document for
 * `createInProcessExecutor`, an index that re-exports them, and the `gql` module that types inline operations. Export
 * names are those of GraphQL Code Generator (see `operation-names.ts`); the documents are `InProcessDocument`s, whose
 * result type models `@defer` as `Deferred` and `@stream` as `Streamed`, which is what the executor returns.
 * Performs no I/O.
 */
import type { GraphQLSchema } from 'graphql';
import { moduleAddresses, type ModuleAddresses } from './analyze-calls';
import { failOperationSource as fail, inlineMembership, type AnalyzedOperation } from './analyze-operation-sources';
import {
    deliveryShapes,
    describeOperation,
    UnmappedScalarError,
    UnsupportedOperationError,
    type ScalarTypes,
} from './operation-shape';
import { compareText } from './compare-text';
import { operationExportNames } from './operation-names';
import { printShape, printVariables } from './print-types';
import { renderGqlModule } from './render-gql-module';

/** Module the emitted `import type` declarations read `InProcessDocument`, `Deferred` and `Streamed` from. */
export const DEFAULT_TYPES_MODULE = '@salesforce/storefront-next-runtime/graphql';

/** An operation the in-process tree has no module for, because the executor cannot run it. */
export interface GraphqlSkippedOperation {
    name: string;
    /** Project-relative path of the file that defines it. */
    file: string;
    /** Why the executor cannot run it. */
    reason: string;
}

/** The warning the plugin and the Codegen preset log for an operation the in-process tree skips. */
export const skippedOperationWarning = ({ name, file, reason }: GraphqlSkippedOperation): string =>
    `GraphQL operations: ${name} (${file}) is not in the in-process output: ${reason}`;

export interface InProcessTree {
    /** Relative filename to TypeScript source: `<Name>.ts` per operation plus `index.ts` and `gql.ts`. */
    files: Record<string, string>;
    /** Operations without a module, in operation order. */
    skipped: GraphqlSkippedOperation[];
}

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
export function renderInProcessTree(options: {
    operations: readonly AnalyzedOperation[];
    schema: GraphQLSchema;
    scalars: ScalarTypes;
    header: string;
    typesModule: string;
    graphqlModule?: ModuleAddresses;
}): InProcessTree {
    const { operations, schema, scalars, header, typesModule } = options;
    const graphqlModules = moduleAddresses(options.graphqlModule);
    const files: Record<string, string> = {};
    const skipped: GraphqlSkippedOperation[] = [];
    const inline: Array<{ file: string; document: string; text: string }> = [];
    for (const operation of operations) {
        const { document, name, source } = operation;
        const names = operationExportNames(name, operation.node.operation);
        const { owned, member } = inlineMembership(source, graphqlModules);
        let data: string;
        let deferred: string | undefined;
        let variables: string;
        try {
            const trees = deliveryShapes(describeOperation({ schema, document, operationName: name, scalars }));
            data = printShape(trees.data);
            deferred = trees.deferred && printShape(trees.deferred);
            variables = printVariables({ schema, document, operationName: name, scalars });
        } catch (error) {
            if (!(error instanceof UnsupportedOperationError)) throw error;
            if (owned || error instanceof UnmappedScalarError) fail(source, `${name}: ${error.message}`);
            skipped.push({ name, file: source.file, reason: error.message });
            continue;
        }
        const helpers = ['Deferred', 'Streamed'].filter((helper) => new RegExp(`\\b${helper}<`).test(deferred ?? ''));
        files[`${name}.ts`] =
            `${header}import type { ${[...helpers, 'InProcessDocument'].join(', ')} } from ${JSON.stringify(typesModule)};

export type ${names.result} = ${data};
${deferred ? `export type ${names.result}Deferred = ${deferred};\n` : ''}export type ${names.variables} = ${variables};

export const ${names.document} = ${JSON.stringify(document)} as unknown as InProcessDocument<${names.result}, ${names.variables}${deferred ? `, ${names.result}Deferred` : ''}>;
`;
        if (member) inline.push({ file: name, document: names.document, text: source.text });
    }
    const modules = Object.keys(files)
        .map((file) => file.slice(0, -'.ts'.length))
        .sort(compareText);
    files['index.ts'] =
        `${header}${modules.length ? modules.map((module) => `export * from ${JSON.stringify(`./${module}`)};\n`).join('') : 'export {};\n'}`;
    files['gql.ts'] = renderGqlModule(header, inline);
    return { files, skipped };
}
