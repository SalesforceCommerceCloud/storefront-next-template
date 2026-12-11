//#region src/share-preview/middleware.ts
const SHARE_PREVIEW_QUERY_PARAM = "previewContext";
const fallbackLogger = {
	info: (msg, meta) => console.info(msg, meta),
	warn: (msg, meta) => console.warn(msg, meta)
};
function hasPreviewContext(request) {
	return !!new URL(request.url).searchParams.get(SHARE_PREVIEW_QUERY_PARAM);
}
function createSharePreviewMiddleware(options) {
	return async ({ request, context }, next) => {
		if (!(typeof options.enabled === "function" ? options.enabled(context) : options.enabled ?? true)) return next();
		const url = new URL(request.url);
		const token = url.searchParams.get(SHARE_PREVIEW_QUERY_PARAM);
		if (!token) {
			if (url.searchParams.has(SHARE_PREVIEW_QUERY_PARAM)) {
				url.searchParams.delete(SHARE_PREVIEW_QUERY_PARAM);
				return new Response(null, {
					status: 302,
					headers: { Location: url.href }
				});
			}
			return next();
		}
		const logger = options.getLogger?.(context) ?? fallbackLogger;
		try {
			await options.applyPreviewContext(context, token);
			logger.info("SharePreview: applied successfully");
		} catch (error) {
			const normalized = error instanceof Error ? {
				message: error.message,
				stack: error.stack
			} : { value: error };
			logger.warn("SharePreview: apply failed, redirecting to strip invalid token", { error: normalized });
		}
		url.searchParams.delete(SHARE_PREVIEW_QUERY_PARAM);
		return new Response(null, {
			status: 302,
			headers: { Location: url.href }
		});
	};
}

//#endregion
export { SHARE_PREVIEW_QUERY_PARAM, createSharePreviewMiddleware, hasPreviewContext };
//# sourceMappingURL=share-preview.js.map