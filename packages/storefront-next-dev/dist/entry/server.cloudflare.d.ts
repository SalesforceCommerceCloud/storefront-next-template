import { AppLoadContext, EntryContext, RouterContextProvider } from "react-router";

//#region src/runtimes/cloudflare/server.cloudflare.d.ts

declare const streamTimeout = 5000;
declare function handleRequest(request: Request, responseStatusCode: number, responseHeaders: Headers, routerContext: EntryContext, loadContext: AppLoadContext | RouterContextProvider): Promise<Response>;
//#endregion
export { handleRequest as default, streamTimeout };
//# sourceMappingURL=server.cloudflare.d.ts.map