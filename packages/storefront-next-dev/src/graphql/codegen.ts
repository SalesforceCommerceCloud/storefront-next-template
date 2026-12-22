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
 * Public `@salesforce/storefront-next-dev/graphql/codegen` entry: the GraphQL Code Generator preset that writes the
 * typed operation modules and the persisted-operations manifest, and the loader that hands inline `gql('…')`
 * operations to Codegen. Needs `@graphql-codegen/cli` in the project; not for request-time bundles.
 */
export { inlineOperations, loadInlineOperations } from './codegen-loader';
export type { GraphqlInlineOperationSource } from './codegen-loader';
export { preset, removeStaleModules } from './codegen-preset';
export type { GraphqlOperationsPresetConfig } from './codegen-preset';
export { default } from './codegen-preset';
