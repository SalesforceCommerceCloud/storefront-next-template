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
 * Replaces the schema extensions that `createGraphqlEngine` builds its schema from, the way a project edits
 * `schema/extensions/index.server.ts`, so a test runs another schema through the real composition without
 * `createGraphqlEngine` exposing an option for it.
 *
 * A test file that passes `extensions` to `createTestGraphql` (or wants the fixture schema) installs the wrapper once,
 * at its top:
 *
 * ```ts
 * vi.mock('@/graphql/schema/schema.server', async (importOriginal) =>
 *     (await import('@/graphql/__fixtures__/schema-extensions')).withInjectedExtensions(await importOriginal())
 * );
 * ```
 */
import type { createGraphqlSchema } from '@/graphql/schema/schema.server';
import type { SchemaExtension } from '@/graphql/schema/types';

let installed = false;
let pending: readonly SchemaExtension[] | undefined;

/** Wraps the `schema.server` module so `createGraphqlSchema` builds the extensions set with {@link runWithInjectedExtensions}. */
export function withInjectedExtensions<T extends { createGraphqlSchema: typeof createGraphqlSchema }>(actual: T): T {
    installed = true;
    return {
        ...actual,
        createGraphqlSchema: (extensions) => actual.createGraphqlSchema(pending ?? extensions),
    };
}

/** Whether the test file installed {@link withInjectedExtensions}. */
export const extensionsInjectable = () => installed;

/** Runs `create` (which builds the schema synchronously) over `extensions` instead of the default list. */
export function runWithInjectedExtensions<R>(extensions: readonly SchemaExtension[], create: () => R): R {
    if (!installed) {
        throw new Error(
            "Passing `extensions` needs `vi.mock('@/graphql/schema/schema.server', ...)` with `withInjectedExtensions` in the test file"
        );
    }
    pending = extensions;
    try {
        return create();
    } finally {
        pending = undefined;
    }
}
