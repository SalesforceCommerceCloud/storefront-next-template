//#region src/share-preview/middleware.ts
const SHARE_PREVIEW_QUERY_PARAM = "previewContext";
const SHARE_PREVIEW_COOKIE_NAME = "__sfdc_preview";
const fallbackLogger = {
	info: (msg, meta) => console.info(msg, meta),
	warn: (msg, meta) => console.warn(msg, meta)
};
function hasPreviewContext(request) {
	return !!new URL(request.url).searchParams.get(SHARE_PREVIEW_QUERY_PARAM);
}
function isPreviewActive(request) {
	return (request.headers.get("Cookie") ?? "").split(";").some((c) => c.trim().startsWith(`${SHARE_PREVIEW_COOKIE_NAME}=`));
}
function getJwtExpiry(token) {
	try {
		const payload = token.split(".")[1];
		if (!payload) return void 0;
		const decoded = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
		return typeof decoded.exp === "number" ? decoded.exp : void 0;
	} catch {
		return;
	}
}
function serializePreviewCookie(token) {
	let maxAge = "";
	let cookieValue = "1";
	if (token) {
		const exp = getJwtExpiry(token);
		if (exp) {
			maxAge = `; Max-Age=${Math.max(0, exp - Math.floor(Date.now() / 1e3))}`;
			cookieValue = String(exp);
		}
	}
	return `${SHARE_PREVIEW_COOKIE_NAME}=${cookieValue}; Path=/; SameSite=Lax; Secure${maxAge}`;
}
function getPreviewExpiry(request) {
	const cookieHeader = request.headers.get("Cookie") ?? "";
	for (const c of cookieHeader.split(";")) {
		const trimmed = c.trim();
		if (trimmed.startsWith(`${SHARE_PREVIEW_COOKIE_NAME}=`)) {
			const value = Number(trimmed.split("=")[1]);
			return Number.isFinite(value) && value > 0 ? value : void 0;
		}
	}
}
function serializeClearPreviewCookie() {
	return `${SHARE_PREVIEW_COOKIE_NAME}=; Path=/; SameSite=Lax; Secure; Max-Age=0`;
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
		let applied = false;
		try {
			await options.applyPreviewContext(context, token);
			logger.info("SharePreview: applied successfully");
			applied = true;
		} catch (error) {
			const normalized = error instanceof Error ? {
				message: error.message,
				stack: error.stack
			} : { value: error };
			logger.warn("SharePreview: apply failed, redirecting to strip invalid token", { error: normalized });
		}
		url.searchParams.delete(SHARE_PREVIEW_QUERY_PARAM);
		const headers = new Headers({ Location: url.href });
		if (applied) headers.append("Set-Cookie", serializePreviewCookie(token));
		return new Response(null, {
			status: 302,
			headers
		});
	};
}

//#endregion
export { SHARE_PREVIEW_COOKIE_NAME, SHARE_PREVIEW_QUERY_PARAM, createSharePreviewMiddleware, getPreviewExpiry, hasPreviewContext, isPreviewActive, serializeClearPreviewCookie, serializePreviewCookie };
//# sourceMappingURL=share-preview.js.map