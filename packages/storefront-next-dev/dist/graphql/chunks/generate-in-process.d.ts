import { DocumentNode } from "graphql";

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
export { ScalarTypes as n, GraphqlSkippedOperation as t };
//# sourceMappingURL=generate-in-process.d.ts.map