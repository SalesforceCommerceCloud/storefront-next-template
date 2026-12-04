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
 * Writes the schema SDL file (the schema contract) from a project module that exports the executable schema, so the
 * operation generator always validates against the schema the server runs. With `@graphql-inspector/core` installed, a
 * breaking change does not replace the contract until an exception that names it is approved; see `schema-diff.ts`.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { isSchema, printSchema } from 'graphql';
import type { AliasOptions } from 'vite';
import { assertNoSubscriptions } from '@salesforce/storefront-next-runtime/graphql/assert';
import { ContractSchemaError, hasInspector, reconcileSchema, type SchemaChange } from './schema-diff';
import { readExceptions, writeExceptions } from './schema-exceptions';
import { writeFileIfChanged } from './write-if-changed';

export const SCHEMA_FILE_HEADER = '# Generated from the schema module by the graphqlOperations plugin. Do not edit.\n';

/** The files beside the SDL file that carry a decision about breaking changes: `schema.draft.graphql`, `schema.exceptions.json`. */
export function contractPaths(file: string): { draft: string; exceptions: string } {
    const stem = join(dirname(file), basename(file, extname(file)));
    return { draft: `${stem}.draft${extname(file)}`, exceptions: `${stem}.exceptions.json` };
}

export interface GraphqlSyncedSchema {
    /** Whether the SDL file was created or changed. */
    written: boolean;
    /** Breaking changes without an approved exception. The SDL file keeps the accepted schema, the draft holds the new one. */
    blocked: SchemaChange[];
    /** Breaking changes this run accepted because their exceptions were approved. */
    accepted: SchemaChange[];
    /** Absolute paths of the files the schema module imported, for watching. */
    dependencies: string[];
}

/**
 * The `graphql` package the project itself resolves: a schema built by it can only be printed by the same instance
 * (graphql-js rejects types from another copy), whichever copy the SDK resolved.
 */
async function projectGraphql(root: string): Promise<{ isSchema: typeof isSchema; printSchema: typeof printSchema }> {
    const path = createRequire(join(root, 'package.json')).resolve('graphql');
    return (await import(pathToFileURL(path).href)) as { isSchema: typeof isSchema; printSchema: typeof printSchema };
}

/** Removes what an earlier decision left behind: the draft schema and the exceptions. */
function clearDecision(paths: ReturnType<typeof contractPaths>): void {
    rmSync(paths.draft, { force: true });
    writeExceptions(paths.exceptions, []);
}

/** Reconciles the schemas; a contract that is not a valid schema is reported with its file, since a merge conflict is the usual cause. */
async function reconcile(file: string, options: Parameters<typeof reconcileSchema>[0]) {
    try {
        return await reconcileSchema(options);
    } catch (error) {
        if (!(error instanceof ContractSchemaError)) throw error;
        throw new Error(
            `${file}: ${error.message}\nThe schema contract must be valid GraphQL. If a merge conflict left markers in it, resolve them or restore the file from the base branch.`
        );
    }
}

/**
 * Loads the schema module and writes its printed schema to the SDL file unless it is already up to date or holds back
 * breaking changes nobody approved. Then the SDL file keeps the accepted schema, the draft file holds the new one and
 * the exceptions file lists the breaking changes to approve. Leftovers of an earlier decision are removed whenever the
 * schema becomes the contract or equals it again. Without the inspector the schema is written without a check.
 * @param options.root - Project root, passed to Vite so the module loads like the rest of the project.
 * @param options.module - Absolute path of the schema module. Its default export is a `GraphQLSchema`, or a function
 * (sync or async) that returns one.
 * @param options.file - Absolute path of the SDL file to write.
 * @param options.alias - Import aliases of the project (for example `@/`), normally `config.resolve.alias`.
 * @param options.check - Writes and deletes nothing; `written` says whether the SDL file differs from the module's
 * schema (a breaking change nobody approved included), and `blocked` and `accepted` stay empty.
 * @throws {Error} When the module cannot be loaded or does not export a schema, the schema declares subscriptions (they
 * are not supported), the SDL file is not a valid schema (the message names it), the exceptions file is invalid (the
 * message names it) or the inspector is installed but broken.
 */
export async function syncSchemaFile(options: {
    root: string;
    module: string;
    file: string;
    alias?: AliasOptions;
    check?: boolean;
}): Promise<GraphqlSyncedSchema> {
    // Loaded on demand: Vite's runner needs esbuild, which must not load wherever this entry is merely imported.
    const { runnerImport } = await import('vite');
    const { module, dependencies } = await runnerImport<{ default?: unknown }>(options.module, {
        configFile: false,
        root: options.root,
        logLevel: 'silent',
        resolve: { alias: options.alias },
    });
    const exported = module.default;
    const schema = typeof exported === 'function' ? await exported() : exported;
    const graphql = await projectGraphql(options.root);
    if (!graphql.isSchema(schema))
        throw new Error(`the schema module must default-export a GraphQLSchema or a function that returns one`);
    assertNoSubscriptions(schema);
    const text = `${SCHEMA_FILE_HEADER}${graphql.printSchema(schema)}\n`;
    const contract = existsSync(options.file) ? readFileSync(options.file, 'utf8').replace(/\r\n/g, '\n') : undefined;
    // Vite reports module paths with forward slashes, also on Windows.
    const watched = dependencies.map((dependency) => resolve(dependency));
    const paths = contractPaths(options.file);
    if (options.check) return { written: contract !== text, blocked: [], accepted: [], dependencies: watched };
    if (contract === text) {
        // Nothing to decide: leftovers of a decision that no longer applies go.
        clearDecision(paths);
        return { written: false, blocked: [], accepted: [], dependencies: watched };
    }
    const reconciliation = (await hasInspector())
        ? await reconcile(options.file, {
              contractSdl: contract,
              nextSdl: text,
              exceptions: readExceptions(paths.exceptions),
          })
        : undefined;
    if (reconciliation?.action === 'blocked') {
        writeFileIfChanged(paths.draft, text);
        writeExceptions(paths.exceptions, reconciliation.exceptions);
        return { written: false, blocked: reconciliation.blocking, accepted: [], dependencies: watched };
    }
    writeFileIfChanged(options.file, text);
    clearDecision(paths);
    return {
        written: true,
        blocked: [],
        accepted: reconciliation?.changes.filter((change) => change.level === 'BREAKING') ?? [],
        dependencies: watched,
    };
}
