import { MiddlewareFunction, RouterContextProvider } from "react-router";

//#region src/share-preview/middleware.d.ts

declare const SHARE_PREVIEW_QUERY_PARAM = "previewContext";
declare const SHARE_PREVIEW_COOKIE_NAME = "__sfdc_preview";
interface SharePreviewLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
}
interface SharePreviewMiddlewareOptions {
  enabled?: boolean | ((context: Readonly<RouterContextProvider>) => boolean);
  applyPreviewContext: (context: Readonly<RouterContextProvider>, token: string) => Promise<void>;
  getLogger?: (context: Readonly<RouterContextProvider>) => SharePreviewLogger;
}
declare function hasPreviewContext(request: Request): boolean;
declare function isPreviewActive(request: Request): boolean;
declare function serializePreviewCookie(token?: string): string;
declare function getPreviewExpiry(request: Request): number | undefined;
declare function serializeClearPreviewCookie(): string;
declare function createSharePreviewMiddleware(options: SharePreviewMiddlewareOptions): MiddlewareFunction<Response>;
//#endregion
export { SHARE_PREVIEW_COOKIE_NAME, SHARE_PREVIEW_QUERY_PARAM, type SharePreviewLogger, type SharePreviewMiddlewareOptions, createSharePreviewMiddleware, getPreviewExpiry, hasPreviewContext, isPreviewActive, serializeClearPreviewCookie, serializePreviewCookie };
//# sourceMappingURL=share-preview.d.ts.map