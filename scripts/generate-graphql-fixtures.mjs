#!/usr/bin/env node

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
 * Regenerates the GraphQL test fixtures under `src/graphql/__fixtures__/operations`: the fixture schema printed from
 * `__fixtures__/schema-module.ts` and the typed operations, manifest and `gql` modules generated from the fixture
 * documents. `sfnext graphql generate` skips them (the plugin excludes the folder); `pnpm graphql:generate` and
 * `pnpm graphql:check` run this script after it, and `src/graphql/schema/schema.server.test.ts` fails when they are stale.
 *
 * Usage: `node scripts/generate-graphql-fixtures.mjs [--check]`. With `--check` nothing is written and the exit code
 * is 1 when a file would change.
 *
 * No environment variables.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateGraphqlOperations, syncSchemaFile } from '@salesforce/storefront-next-dev/graphql';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const check = process.argv.includes('--check');
const fixtures = 'src/graphql/__fixtures__/operations';

const schema = await syncSchemaFile({
    root,
    module: resolve(root, 'src/graphql/__fixtures__/schema-module.ts'),
    file: resolve(root, fixtures, 'schema.graphql'),
    alias: [{ find: '@', replacement: resolve(root, 'src') }],
    check,
});
if (schema.blocked.length > 0) {
    const changes = schema.blocked.map((change) => `  - ${change.message}`).join('\n');
    const approve = `sfnext graphql schema-approve --all --schema ${fixtures}/schema.graphql`;
    console.error(
        `The fixture schema module has breaking changes that are not approved:\n${changes}\nRevert them, or approve them with "${approve}" and run "pnpm graphql:generate" again.`
    );
    process.exit(1);
}
const operations = await generateGraphqlOperations(root, {
    schema: `${fixtures}/schema.graphql`,
    sourceDirectory: `${fixtures}/documents`,
    check,
    inProcess: {
        outputDirectory: `${fixtures}/generated/in-process`,
        graphqlModule: `./${fixtures}/generated/in-process/gql`,
    },
    http: {
        outputDirectory: `${fixtures}/generated/http`,
        graphqlModule: `./${fixtures}/generated/http/gql`,
        manifest: `${fixtures}/persisted-operations.json`,
    },
});

const changed = [
    ...(schema.written ? [`${fixtures}/schema.graphql`] : []),
    ...operations.written,
    ...operations.removed,
];
if (check && changed.length > 0) {
    console.error(
        `GraphQL fixtures are out of date:\n${changed.map((file) => `  ${file}`).join('\n')}\nRun "pnpm graphql:generate" and commit the result.`
    );
    process.exit(1);
}
console.log(
    changed.length === 0
        ? 'GraphQL fixtures are up to date.'
        : `Updated:\n${changed.map((file) => `  ${file}`).join('\n')}`
);
