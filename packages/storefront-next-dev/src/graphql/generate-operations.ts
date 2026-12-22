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
 * Renders the output trees for the operation documents of a schema: the in-process tree for the executor, the HTTP
 * tree for regular GraphQL clients and the manifest of operation identities. Both trees come from one analysis of the
 * sources, so they hold the same operations under the same export names. Performs no I/O; the caller writes the files.
 */
import type { GraphQLSchema } from 'graphql';
import type { ModuleAddresses } from './analyze-calls';
import { analyzeOperationSources, type OperationSource } from './analyze-operation-sources';
import { generatedHeader } from './generated-header';
import { renderHttpTree, type HttpTree } from './generate-http';
import { DEFAULT_TYPES_MODULE, renderInProcessTree, type InProcessTree } from './generate-in-process';
import { DEFAULT_SCALAR_TYPES, type ScalarTypes } from './operation-shape';
import { renderManifest } from './operations-manifest';
export type { OperationSource } from './analyze-operation-sources';

export interface GeneratedOperations {
    /** Names of the operations found, sorted. */
    operations: string[];
    /** The in-process tree; present when the `inProcess` option was given. */
    inProcess?: InProcessTree;
    /** The HTTP tree and the manifest of every operation; present when the `http` option was given. */
    http?: HttpTree & {
        /** `persisted-operations.json`: the ID, name and printed document of every operation, as JSON text. */
        manifest: string;
    };
}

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
export async function generateOperations(options: {
    schema: GraphQLSchema;
    sources: ReadonlyArray<OperationSource>;
    scalars?: ScalarTypes;
    copyrightYear?: number;
    inProcess?: { typesModule?: string; graphqlModule?: ModuleAddresses };
    http?: { graphqlModule?: ModuleAddresses };
}): Promise<GeneratedOperations> {
    const { schema, sources } = options;
    const scalars = { ...DEFAULT_SCALAR_TYPES, ...options.scalars };
    const header = generatedHeader(options.copyrightYear ?? new Date().getFullYear());
    const analyzed = analyzeOperationSources({ schema, sources });
    const result: GeneratedOperations = { operations: analyzed.map((operation) => operation.name).sort() };
    if (options.inProcess)
        result.inProcess = renderInProcessTree({
            operations: analyzed,
            schema,
            scalars,
            header,
            typesModule: options.inProcess.typesModule ?? DEFAULT_TYPES_MODULE,
            graphqlModule: options.inProcess.graphqlModule,
        });
    if (options.http) {
        result.http = {
            ...(await renderHttpTree({
                operations: analyzed,
                schema,
                scalars,
                header,
                graphqlModule: options.http.graphqlModule,
            })),
            manifest: renderManifest(analyzed.map((operation) => operation.identity)),
        };
    }
    return result;
}
