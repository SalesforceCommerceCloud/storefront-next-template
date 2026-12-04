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
 * Adds test plugins and a CORS policy to the `createYoga` call in `graphql.server.ts`, the way a project edits that call,
 * so a test runs them through the real composition without `createGraphqlServer` exposing options for them.
 *
 * A test file that passes `plugins` or `cors` to `createTestGraphql` installs the wrapper once, at its top:
 *
 * ```ts
 * vi.mock('graphql-yoga', async (importOriginal) =>
 *     (await import('./__fixtures__/yoga-options')).withInjectedYogaOptions(await importOriginal())
 * );
 * ```
 */
import type { createYoga, Plugin, YogaServerOptions } from 'graphql-yoga';

export interface InjectedYogaOptions {
    /** Appended to the plugins of the `createYoga` call. */
    plugins?: readonly Plugin[];
    /** Replaces the `cors` of the `createYoga` call. */
    cors?: YogaServerOptions<object, object>['cors'];
}

let installed = false;
let pending: InjectedYogaOptions = {};

/** Wraps the `graphql-yoga` module so `createYoga` applies the options set with {@link runWithInjectedYogaOptions}. */
export function withInjectedYogaOptions<T extends { createYoga: typeof createYoga }>(actual: T): T {
    installed = true;
    const injecting = ((options: YogaServerOptions<object, object>) =>
        actual.createYoga({
            ...options,
            ...(pending.cors && { cors: pending.cors }),
            plugins: [...(options.plugins ?? []), ...(pending.plugins ?? [])],
        })) as typeof createYoga;
    return { ...actual, createYoga: injecting };
}

/** Runs `create` (which calls `createYoga` synchronously) with `injected` applied to that call. */
export function runWithInjectedYogaOptions<R>(injected: InjectedYogaOptions, create: () => R): R {
    if ((injected.plugins?.length || injected.cors) && !installed) {
        throw new Error(
            "Passing `plugins` or `cors` needs `vi.mock('graphql-yoga', ...)` with `withInjectedYogaOptions` in the test file"
        );
    }
    pending = injected;
    try {
        return create();
    } finally {
        pending = {};
    }
}
