import "./chunks/analyze-calls.js";
import "./chunks/generate-in-process.js";
import { a as GraphqlOperationsOptions, c as GraphqlResolverTypesOptions, l as GraphqlEffectTypesOptions, n as GraphqlTransformOptions, o as GraphqlOperationsResult, r as graphqlOperationsPlugin, s as generateGraphqlOperations, t as GraphqlOperationsPluginOptions } from "./chunks/graphqlOperations.js";
import { AliasOptions } from "vite";
import { CriticalityLevel } from "@graphql-inspector/core";

//#region src/graphql/schema-diff.d.ts

/** The inspector's criticality levels: `BREAKING`, `DANGEROUS` or `NON_BREAKING`. */
type ChangeLevel = `${CriticalityLevel}`;
/** One difference between two schemas. */
interface SchemaChange {
  /** The inspector's change type, for example `FIELD_REMOVED`. */
  type: string;
  level: ChangeLevel;
  /** Schema coordinate the change applies to, for example `Query.legacy`; empty when the change has none. */
  path: string;
  message: string;
}
//#endregion
//#region src/graphql/sync-schema.d.ts
interface GraphqlSyncedSchema {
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
declare function syncSchemaFile(options: {
  root: string;
  module: string;
  file: string;
  alias?: AliasOptions;
  check?: boolean;
}): Promise<GraphqlSyncedSchema>;
//#endregion
export { type GraphqlEffectTypesOptions, type GraphqlOperationsOptions, type GraphqlOperationsPluginOptions, type GraphqlOperationsResult, type GraphqlResolverTypesOptions, type GraphqlTransformOptions, generateGraphqlOperations, graphqlOperationsPlugin, syncSchemaFile };
//# sourceMappingURL=index.d.ts.map