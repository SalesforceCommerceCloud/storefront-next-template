import { t as ModuleAddresses } from "./analyze-calls.js";
import { n as ScalarTypes, r as OperationSource, t as GraphqlSkippedOperation } from "./generate-in-process.js";
import { Plugin } from "vite";
import "graphql";

//#region src/graphql/discover-sources.d.ts

/** Scoped to one Vite server and its fixed discovery options. */
interface SourceIndex {
  files?: Map<string, OperationSource[]>;
  dirty: Set<string>;
}
//#endregion
//#region src/graphql/generate-effect-types.d.ts
/** The effect types output. */
interface GraphqlEffectTypesOptions {
  /** The file the types are written to, relative to the project root. Owned by the generator. */
  file: string;
  /**
   * The object of effect handlers the types are read from: the module (relative to the project root) and the name of
   * the exported object, for example `{ module: 'src/graphql/execute/effects.server.ts', export: 'effectHandlers' }`.
   * Every entry is `name: (context, payload: Type) => …`, written inline or as a function declared in or imported
   * from another module; the object may be wrapped in `satisfies`, `as` or parentheses. The payload type needs an
   * annotation; a handler without a second parameter has the payload type `void`.
   */
  handlers: {
    module: string;
    export: string;
  };
  /**
   * A tsconfig (relative to the project root) whose `paths` and `baseUrl` resolve the module specifiers of handlers
   * that are imported from another module. Not needed when the handlers are written inline or imported by relative
   * path.
   */
  tsconfig?: string;
}
//#endregion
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
   * Writes `GraphqlEffects`, the interface of effect names and payloads, generated from the object of effect
   * handlers. Not written, and not checked, when omitted.
   */
  effectTypes?: GraphqlEffectTypesOptions;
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
  /** Absolute paths of the modules the effect types were read from; empty without `effectTypes`. */
  effectSources: string[];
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
 * @param index - Optional cache for one project and fixed generator options. Start with `{ dirty: new Set<string>() }`.
 * Before each run add absolute paths for all added, changed and deleted operation sources to `dirty`. Discard the
 * cache if events were missed or the project or options change. Schema content is read on every run.
 * @returns The operation names, the operations the in-process tree skips, the files that hold inline operations, and
 * the files written and removed.
 * @throws {Error} When the schema cannot be read or built, an operation is invalid, a path leaves the project, no
 * output is configured, or the HTTP tree is requested without the Codegen packages.
 */
declare function generateGraphqlOperations(projectDirectory: string, options: GraphqlOperationsOptions, index?: SourceIndex & {
  resolver?: {
    sdl: string;
    text: string;
  };
}): Promise<GraphqlOperationsResult>;
//#endregion
//#region src/plugins/graphqlOperationsLoader.d.ts
/** How a project wires the GraphQL operations plugin into `storefrontNextTargets({ graphql })`. */
interface StorefrontNextGraphqlConfig {
  /**
   * Module that exports the executable schema, relative to the project root. Its presence marks the GraphQL feature
   * as installed: without it there is no plugin. Defaults to `options.schema.module`; options without a schema
   * (transform-only) must name it.
   */
  schemaModule?: string;
  /** Options of the plugin, as `graphqlOperationsPlugin` takes them. */
  options: GraphqlOperationsPluginOptions;
  /** Project root that holds `src/`. Defaults to the `root` of `storefrontNextTargets`. */
  root?: string;
  /**
   * Key of the extension in `src/extensions/config.json` that provides the GraphQL feature. While that extension is
   * disabled there is no plugin for a build or a dev server, whether or not the schema module exists. The tools that
   * only resolve the config (`GRAPHQL_RESOLVE_ONLY_ENV`) still get it.
   */
  extension?: string;
}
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
export { GraphqlOperationsOptions as a, GraphqlResolverTypesOptions as c, StorefrontNextGraphqlConfig as i, GraphqlEffectTypesOptions as l, GraphqlTransformOptions as n, GraphqlOperationsResult as o, graphqlOperationsPlugin as r, generateGraphqlOperations as s, GraphqlOperationsPluginOptions as t };
//# sourceMappingURL=graphqlOperations.d.ts.map