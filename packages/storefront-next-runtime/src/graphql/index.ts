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
 * GraphQL kernel: the execution engine, schema composition, field instrumentation and the in-process adapter.
 * Requires the optional peer dependencies `graphql`, `@graphql-tools/schema` and `@graphql-tools/utils`.
 */
export { createEngine } from './engine';
export { createInProcessExecutor } from './in-process';
export { composeSchema, type ComposeSchemaOptions, type SchemaExtension } from './schema';
export type {
    Deferred,
    Engine,
    EngineOptions,
    ErrorPolicy,
    ExecuteArgs,
    FieldEvent,
    FieldMiddleware,
    IncrementalResults,
    InProcessArgs,
    InProcessDocument,
    InProcessExecutorOptions,
    InProcessOperation,
    InProcessResult,
    InProcessResultOf,
    InProcessVariablesOf,
    OperationContext,
    OperationEvent,
    OperationHandle,
    OperationMiddleware,
    Streamed,
} from './types';
