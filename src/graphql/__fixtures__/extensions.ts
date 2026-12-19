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
 * The fixture schema's extensions. Kept apart from the test harness so that printing the fixture SDL in a plugin-less
 * child process (`sync-schema.ts`) loads the schema extensions only, not the GraphQL server and the auth middleware.
 */
import type { SchemaExtension } from '@/graphql/schema/types';
import extensions from '@/graphql/schema/extensions/index.server';

const schemas = import.meta.glob<string>('./*/graphql/schema.graphql', {
    query: '?raw',
    import: 'default',
    eager: true,
});
const resolvers = import.meta.glob<{ default: SchemaExtension['resolvers'] }>('./*/graphql/resolvers.ts', {
    eager: true,
});

/** The fixture extensions: each folder's `graphql/schema.graphql` with its `graphql/resolvers.ts`, ordered by folder. */
const fixtureExtensions: SchemaExtension[] = Object.keys(schemas)
    .sort()
    .map((path) => ({
        name: path.split('/')[1] as string,
        typeDefs: schemas[path] as string,
        resolvers: resolvers[path.replace('schema.graphql', 'resolvers.ts')]?.default,
    }));

/** The template's extensions followed by the fixture extensions. */
const withFixtures: SchemaExtension[] = [...extensions, ...fixtureExtensions];

export default withFixtures;
