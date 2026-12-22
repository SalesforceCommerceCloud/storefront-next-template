import "./chunks/analyze-calls.js";
import { n as inlineOperations, r as loadInlineOperations, t as GraphqlInlineOperationSource } from "./chunks/codegen-loader.js";
import { n as ScalarTypes } from "./chunks/generate-in-process.js";
import "graphql";
import { Types } from "@graphql-codegen/plugin-helpers";

//#region src/graphql/codegen-preset.d.ts

/** Options of the preset; see the module description. */
interface GraphqlOperationsPresetConfig {
  transport: 'http' | 'in-process';
  manifest?: string;
  scalars?: ScalarTypes;
  typesModule?: string;
  copyrightYear?: number;
}
/**
 * Lifecycle hook for the output entry (`hooks: { afterOneFileWrite: removeStaleModules }`): deletes the generated
 * modules in the output directory of the written file that the last run no longer produces. Codegen calls
 * `afterOneFileWrite` only for files it writes, so `--check` and dry runs delete nothing; a removed or renamed
 * operation changes `index.ts`, which triggers the hook. Files that do not start with the generated-file header stay.
 * @param filename - The written file, as Codegen reports it; resolved against the process working directory. When
 *   Codegen runs with another `cwd`, that is the same-named directory below the process working directory: nothing
 *   is deleted when it does not exist.
 */
declare function removeStaleModules(filename: string): void;
declare const preset: Types.OutputPreset<GraphqlOperationsPresetConfig>;
//#endregion
export { type GraphqlInlineOperationSource, type GraphqlOperationsPresetConfig, preset as default, preset, inlineOperations, loadInlineOperations, removeStaleModules };
//# sourceMappingURL=codegen.d.ts.map