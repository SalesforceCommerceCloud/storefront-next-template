import { t as ModuleAddresses } from "./analyze-calls.js";
import { DocumentNode } from "graphql";
import { Types } from "@graphql-codegen/plugin-helpers";

//#region src/graphql/codegen-loader.d.ts

/** A document in the shape Codegen's loaders return. */
interface GraphqlInlineOperationSource {
  /** Absolute path and the 1-based line the literal opens on, as `file:line`; Codegen's own file documents are absolute too. */
  location: string;
  /** The literal's text. */
  rawSDL: string;
  /** The parsed text, without source locations. */
  document: DocumentNode;
}
/**
 * Reads the inline `gql('…')` / `graphql('…')` operations below a directory.
 * @param pointer - Directory to scan, or a glob whose leading directory is scanned, relative to the project root or
 * absolute; a missing directory yields nothing.
 * @param options.graphqlModule - Import specifier(s) of the generated `gql` module; required.
 * @param options.exclude - Globs of files and directories to skip.
 * @param options.cwd - Project root; defaults to the process working directory.
 * @returns One source per call, in file order.
 * @throws {Error} When `graphqlModule` is missing, a file does not parse, or a call is not one static string. The
 * message starts with `file:line:col`.
 */
declare function loadInlineOperations(pointer: string, options: {
  graphqlModule?: ModuleAddresses;
  exclude?: readonly string[];
  cwd?: string;
}): GraphqlInlineOperationSource[];
/**
 * The `documents` entry that loads the inline operations below a directory. The entry's key is the glob
 * `<directory>/**\/*.{ts,tsx}`, which is what lets Codegen's watch mode rerun when an inline call changes. Codegen's type
 * for a loader entry admits neither a function nor the loader's own options, so this builds the entry once, typed.
 * @param options.graphqlModule - Import specifier(s) of the generated `gql` module; required.
 * @param options.exclude - Globs of files and directories to skip.
 * @param options.directory - Directory to scan, relative to the project root; default `src`.
 * @returns An entry for the Codegen `documents` array.
 */
declare function inlineOperations(options: {
  graphqlModule: ModuleAddresses;
  exclude?: readonly string[];
  directory?: string;
}): Types.OperationDocument;
//#endregion
export { inlineOperations as n, loadInlineOperations as r, GraphqlInlineOperationSource as t };
//# sourceMappingURL=codegen-loader2.d.ts.map