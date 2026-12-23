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
 * Public `@salesforce/storefront-next-dev/graphql` entry: build-time GraphQL operation generation (typed operations
 * and the persisted-operations manifest, generated from a schema file, `.graphql` / `.gql` operation documents and
 * inline `gql('…')` calls) and the Vite plugin that runs it. The only entry that loads `graphql`; not for
 * request-time bundles.
 */
export { graphqlOperationsPlugin } from '../plugins/graphqlOperations';
export { generateGraphqlOperations } from './generate';
export { syncSchemaFile } from './sync-schema';
export type {
    GraphqlEffectTypesOptions,
    GraphqlOperationsOptions,
    GraphqlOperationsResult,
    GraphqlResolverTypesOptions,
} from './generate';
export type { GraphqlOperationsPluginOptions, GraphqlTransformOptions } from '../plugins/graphqlOperations';
