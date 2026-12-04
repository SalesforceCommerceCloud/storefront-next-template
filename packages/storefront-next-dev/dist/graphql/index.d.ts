import { t as ModuleAddresses } from "./analyze-calls.js";
import { n as ScalarTypes, t as GraphqlSkippedOperation } from "./generate-in-process.js";
import "graphql";
import { CriticalityLevel } from "@graphql-inspector/core";
import { AliasOptions, Plugin } from "vite";

//#region src/graphql/generate-resolver-types.d.ts

/** The resolver types output. */
interface GraphqlResolverTypesOptions {
  /** The file the types are written to, relative to the project root. Owned by the generator. */
  file: string;
  /**
   * The type of the request context, as `module#Export` (for example `@/graphql/context/types#GraphqlContext`); the
   * generated file imports it. Omitted, the context is `any`.
   */
  contextType?: string;
  /**
   * The TypeScript type that stands for a GraphQL object, interface or union type: what its fields' resolvers
   * receive as the parent and what resolvers returning it may return. Maps the type name to `module#Export`, or
   * `module#Export as Alias` when the name collides with the generated type of the same name. Use it for types
   * whose resolvers work on a backend shape (a SCAPI response, say) instead of the GraphQL shape. Omitted, the
   * GraphQL shape is used. A name the schema does not have is ignored, so removing the extension that defines a type
   * leaves its entry harmless.
   */
  mappers?: Record<string, string>;
  /**
   * The TypeScript type of the internal values of an enum, for enums whose resolver map (`{ EMAIL: 'email' }`)
   * maps the GraphQL names to other values: fields of that enum are then typed with the internal values, in arguments
   * and in results. Maps the enum name to `module#Export`, or `module#Export as Alias`. Omitted, an enum is the
   * union of its GraphQL names. A name the schema does not have is ignored.
   */
  enumValues?: Record<string, string>;
}
//#endregion
//#region src/graphql/generate.d.ts
/** The in-process output tree: the typed documents `createInProcessExecutor` runs. */
interface GraphqlInProcessOutputOptions {
  /** Directory the tree is written to, relative to the project root. Owned by the generator. */
  outputDirectory: string;
  /**
   * Import specifier of the tree's `gql` module (`<outputDirectory>/gql.ts`) as written in source, for example
   * `@/graphql/generated/in-process/gql`, or a `./`-prefixed project-relative address that matches relative imports.
   * Several spellings of the module (an alias and a relative path, say) go in an array. Only `gql` / `graphql` calls
   * imported from it become inline operations of this tree. Omitted, there are none.
   */
  graphqlModule?: ModuleAddresses;
  /** Module the generated type imports read `InProcessDocument`, `Deferred` and `Streamed` from. Default: the runtime GraphQL entry. */
  typesModule?: string;
}
/** The HTTP output tree: typed documents and request values for regular GraphQL clients. Needs the GraphQL Code Generator plugins. */
interface GraphqlHttpOutputOptions {
  /** Directory the tree is written to, relative to the project root. Owned by the generator. */
  outputDirectory: string;
  /** Import specifier(s) of the tree's `gql` module; see `GraphqlInProcessOutputOptions.graphqlModule`. None may also be listed for the in-process tree. */
  graphqlModule?: ModuleAddresses;
  /** `persisted-operations.json`: JSON manifest of every operation (ID, name, document), relative to the project root. Not written when omitted. */
  manifest?: string;
}
interface GraphqlOperationsOptions {
  /**
   * The schema operations are validated against, relative to the project root. Either the path of an SDL file you
   * maintain, or `{ module, file }`: a module whose default export is the executable `GraphQLSchema` (or a function
   * that returns one) and the SDL file the plugin prints it to before each generation. In `sfnext dev` the plugin
   * regenerates when the module or anything it imports changes.
   */
  schema: string | {
    module: string;
    file: string;
  };
  /** Directory scanned for `.graphql` / `.gql` operation documents and inline calls, relative to the project root. Default `src`. */
  sourceDirectory?: string;
  /** Globs, relative to the project root (`*`, double star, `?`, `{a,b}`), of files and directories that are not scanned for operations, for example `src/graphql/__fixtures__`. A plain path matches itself and everything inside it. Excluded files are neither watched nor transformed. */
  exclude?: string[];
  /** Scalar-to-TypeScript map added to the defaults (`String`, `ID`, `Int`, `Float`, `Boolean`, `JSON`); an entry replaces the default of the same name. */
  scalars?: ScalarTypes;
  /** Header year of generated files; defaults to the current year. */
  copyrightYear?: number;
  /** Generates the in-process tree. At least one of `inProcess` and `http` is required. */
  inProcess?: GraphqlInProcessOutputOptions;
  /** Generates the HTTP tree. At least one of `inProcess` and `http` is required. */
  http?: GraphqlHttpOutputOptions;
  /**
   * Writes `Resolvers<ContextType>` and the argument types of every field of the schema, for typing the resolvers
   * of the schema module. Needs the GraphQL Code Generator plugins `typescript` and `typescript-resolvers`.
   */
  resolverTypes?: GraphqlResolverTypesOptions;
  /**
   * Writes and deletes nothing; `written` and `removed` of the result list the files a normal run would write
   * (created or changed) and delete. Empty lists mean the generated files are up to date.
   */
  check?: boolean;
}
interface GraphqlOperationsResult {
  /** Names of the operations found. */
  operations: string[];
  /** Operations the in-process tree has no module for, with the reason. */
  skipped: GraphqlSkippedOperation[];
  /** Absolute paths of the TypeScript files that hold inline operations. */
  inlineFiles: string[];
  /** Project-relative POSIX paths of files created or changed. */
  written: string[];
  /** Project-relative POSIX paths of stale generated files deleted. */
  removed: string[];
}
/**
 * Generates the configured trees (each with its `gql` module) and the manifest. Files are rewritten only when their
 * content changes (the header year does not count). Generated modules without a producing operation are deleted.
 * @param projectDirectory - Project root.
 * @param options - Schema, sources and output locations.
 * @returns The operation names, the operations the in-process tree skips, the files that hold inline operations, and
 * the files written and removed.
 * @throws {Error} When the schema cannot be read or built, an operation is invalid, a path leaves the project, no
 * output is configured, or the HTTP tree is requested without the Codegen packages.
 */
declare function generateGraphqlOperations(projectDirectory: string, options: GraphqlOperationsOptions): Promise<GraphqlOperationsResult>;
//#endregion
//#region src/plugins/graphqlOperations.d.ts

/** Options of the transform-only plugin, which leaves generation to another tool; see the module description. */
type GraphqlTransformOptions = Pick<GraphqlOperationsOptions, 'sourceDirectory' | 'exclude'> & {
  /** The in-process tree to transform for and watch. At least one of `inProcess` and `http` is required. */
  inProcess?: Pick<GraphqlInProcessOutputOptions, 'outputDirectory' | 'graphqlModule'>;
  /** The HTTP tree to transform for and watch. At least one of `inProcess` and `http` is required. */
  http?: Pick<GraphqlHttpOutputOptions, 'outputDirectory' | 'graphqlModule'>;
  /** The plugin neither generates nor reads the schema or the manifest; it transforms and reloads on output changes. */
  generate: false;
};
type GraphqlOperationsPluginOptions = (GraphqlOperationsOptions & {
  generate?: true;
}) | GraphqlTransformOptions;
declare function graphqlOperationsPlugin(pluginOptions: GraphqlOperationsPluginOptions): Plugin;
//#endregion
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
export { type GraphqlOperationsOptions, type GraphqlOperationsPluginOptions, type GraphqlOperationsResult, type GraphqlResolverTypesOptions, type GraphqlTransformOptions, generateGraphqlOperations, graphqlOperationsPlugin, syncSchemaFile };
//# sourceMappingURL=index.d.ts.map