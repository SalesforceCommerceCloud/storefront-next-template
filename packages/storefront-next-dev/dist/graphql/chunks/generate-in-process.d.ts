import { DocumentNode } from "graphql";

//#region src/graphql/analyze-operation-sources.d.ts

/** GraphQL text and its project-relative path, used in diagnostics. */
interface OperationSource {
  /** Project-relative POSIX path of the `.graphql` / `.gql` file, or of the TypeScript file holding an inline call. */
  file: string;
  /** The file's contents, or the exact literal of an inline `gql('…')` call. */
  text: string;
  /** 1-based line on which the literal of an inline call opens. */
  line?: number;
  /** Whether the text comes from an inline `gql('…')` call; it then holds exactly one operation. */
  inline?: boolean;
  /** Import specifier of the `gql` module an inline call was imported from; it selects the output tree the call belongs to. */
  module?: string;
  /**
   * The document a Codegen document transform made of the text. It is analyzed in place of the text, which stays the
   * identity of the source. A diagnostic carries a position only when the document's nodes have locations.
   */
  document?: DocumentNode;
}
//#endregion
//#region src/graphql/operation-shape.d.ts

/** Scalar-name to TypeScript type-text map. The analysis uses the map it is given as is; `generateOperations` adds the defaults. */
type ScalarTypes = Readonly<Record<string, string>>;
//#endregion
//#region src/graphql/generate-in-process.d.ts

/** An operation the in-process tree has no module for, because the executor cannot run it. */
interface GraphqlSkippedOperation {
  name: string;
  /** Project-relative path of the file that defines it. */
  file: string;
  /** Why the executor cannot run it. */
  reason: string;
}
//#endregion
export { ScalarTypes as n, OperationSource as r, GraphqlSkippedOperation as t };
//# sourceMappingURL=generate-in-process.d.ts.map