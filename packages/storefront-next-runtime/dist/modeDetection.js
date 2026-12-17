//#region src/design/react/core/modeDetection.ts
/**
* Query parameter Page Designer uses to put the storefront into EDIT or PREVIEW mode.
* Shared with business features (e.g. login `mode=password`), so the storefront never writes it.
*/
const PD_MODE_QUERY_PARAM = "mode";
/**
* Query parameter the storefront writes to carry the Page Designer mode onto later navigations,
* fetches, and redirects without overwriting a business `mode` value.
*/
const PD_MODE_TRANSPORT_PARAM = "pdMode";
const isPageDesignerMode = (value) => value === "EDIT" || value === "PREVIEW";
const getSearchParams = (url) => {
	if (url) return new URL(url instanceof Request ? url.url : url).searchParams;
	if (typeof window === "undefined") return null;
	return new URLSearchParams(window.location.search);
};
/**
* Get the active Page Designer mode.
*
* Reads an exact `mode=EDIT|PREVIEW` first (set by Page Designer, and the freshest value on frame reload),
* then falls back to an exact `pdMode=EDIT|PREVIEW` (carried by the storefront across navigations).
* Any other value, including business `mode` values such as `password`, resolves to `null`.
*
* @param url - Optional URL string or Request object for server-side usage. If not provided, uses window.location on client-side
* @returns The active Page Designer mode, or null
*/
const getUrlMode = (url) => {
	const searchParams = getSearchParams(url);
	if (!searchParams) return null;
	const mode = searchParams.get(PD_MODE_QUERY_PARAM);
	if (isPageDesignerMode(mode)) return mode;
	const transportMode = searchParams.get(PD_MODE_TRANSPORT_PARAM);
	return isPageDesignerMode(transportMode) ? transportMode : null;
};
/**
* Check if design mode is active
* @param url - Optional URL string or Request object for server-side usage
* @returns True if mode=EDIT (or pdMode=EDIT) is present in URL
*/
const isDesignModeActive = (url) => getUrlMode(url) === "EDIT";
/**
* Check if preview mode is active
* @param url - Optional URL string or Request object for server-side usage
* @returns True if mode=PREVIEW (or pdMode=PREVIEW) is present in URL
*/
const isPreviewModeActive = (url) => getUrlMode(url) === "PREVIEW";

//#endregion
export { isPreviewModeActive as a, isDesignModeActive as i, PD_MODE_TRANSPORT_PARAM as n, getUrlMode as r, PD_MODE_QUERY_PARAM as t };
//# sourceMappingURL=modeDetection.js.map