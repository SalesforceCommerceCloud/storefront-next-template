import * as react_router1 from "react-router";

//#region src/routing/compiled-routes.d.ts
/** SDK-owned metadata contract, independent of React Router's private manifest. */
interface CompiledRouteMetadata {
  id: string;
  parentId?: string;
  path?: string;
  index?: boolean;
  caseSensitive?: boolean;
  isDocument: boolean;
}
/** Treat route records as immutable; replace their identity when metadata changes. */
type CompiledRoutes = Readonly<Record<string, CompiledRouteMetadata>>;
interface CompiledRouteManifest {
  routes: CompiledRoutes;
}
/** Match the compiled tree using React Router's public ranking, decoding and basename rules. */
declare function matchCompiledRoute(routes: CompiledRoutes, pathname: string, basename?: string): {
  metadata: CompiledRouteMetadata;
  params: react_router1.Params<string>;
} | null;
/** Allow a framework data request to load only its actual matched resource, never a document/ancestor loader. */
declare function isSingleResourceLoaderRequest(routes: CompiledRoutes, request: Request, basename?: string): boolean;
//#endregion
export { CompiledRouteManifest, CompiledRouteMetadata, CompiledRoutes, isSingleResourceLoaderRequest, matchCompiledRoute };
//# sourceMappingURL=routing-compiled-routes.d.ts.map