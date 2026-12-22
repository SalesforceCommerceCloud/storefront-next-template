import { t as collectClientComponentData } from "./collectComponentData.js";
import { a as isPreviewModeActive, i as isDesignModeActive } from "./modeDetection.js";
import { i as stripPageDesignerParams, t as PD_TOKEN_QUERY_PARAM } from "./pageDesignerUrl.js";
import { n as usePreviewContext } from "./PreviewContext.js";
import { t as SiteContext } from "./site-context2.js";
import React, { Suspense, createContext, lazy, memo, useContext, useEffect, useMemo, useState } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

//#region src/design/react/core/PageDesignerProvider.tsx
const LazyDesignProvider = lazy(() => import("./DesignContext2.js").then((module) => ({ default: module.DesignProvider })));
const LazyPreviewProvider = lazy(() => import("./PreviewContext2.js").then((module) => ({ default: module.PreviewProvider })));
const LoadingFallback = () => null;
const noopLogger = () => {};
/** Reports browser navigations to the Page Designer host. */
const PreviewRouteReporter = () => {
	const { isPreviewMode, notifyClientRouteChanged } = usePreviewContext();
	const siteContext = useContext(SiteContext);
	const siteId = siteContext?.site.id;
	const localeId = siteContext?.locale.id;
	useEffect(() => {
		if (!isPreviewMode) return;
		const reportCurrentUrl = () => notifyClientRouteChanged(stripPageDesignerParams(window.location.href), {
			siteId,
			localeId
		});
		const navigation = window.navigation;
		reportCurrentUrl();
		if (!navigation) return;
		navigation.addEventListener("currententrychange", reportCurrentUrl);
		return () => navigation.removeEventListener("currententrychange", reportCurrentUrl);
	}, [
		isPreviewMode,
		notifyClientRouteChanged,
		siteId,
		localeId
	]);
	return null;
};
const PageDesignerContext = createContext({
	isDesignMode: false,
	isPreviewMode: false,
	registry: null
});
const usePageDesignerMode = () => useContext(PageDesignerContext);
const useRegistry = () => useContext(PageDesignerContext).registry;
const PageDesignerProvider = ({ children, targetOrigin, clientId, usid, clientLogger = noopLogger, clientConnectionTimeout = 6e4, clientConnectionInterval = 1e3, registry = null, mode }) => {
	const [stickyMode, setStickyMode] = useState(() => {
		if (mode) return mode;
		if (isDesignModeActive()) return "EDIT";
		if (isPreviewModeActive()) return "PREVIEW";
	});
	useEffect(() => {
		if (mode && mode !== stickyMode) setStickyMode(mode);
	}, [mode, stickyMode]);
	useEffect(() => {
		if (!stickyMode || typeof window === "undefined") return;
		const pdToken = new URLSearchParams(window.location.search).get(PD_TOKEN_QUERY_PARAM);
		let cancelled = false;
		let remove;
		import("./patchApisForPageDesignerParams.js").then(({ patchApisForPageDesignerParams }) => {
			if (!cancelled) remove = patchApisForPageDesignerParams(window, {
				mode: stickyMode,
				pdToken
			});
		});
		return () => {
			cancelled = true;
			remove?.();
		};
	}, [stickyMode]);
	const contextValue = useMemo(() => ({
		isDesignMode: stickyMode === "EDIT",
		isPreviewMode: stickyMode === "PREVIEW",
		registry
	}), [stickyMode, registry]);
	const { isDesignMode, isPreviewMode } = contextValue;
	if ((isDesignMode || isPreviewMode) && !targetOrigin) throw new Error("PageDesignerProvider: targetOrigin is required in design and preview modes for security reasons. This should be the origin of the host application that contains this iframe ");
	if (!isDesignMode && !isPreviewMode) return /* @__PURE__ */ jsx(Fragment, { children });
	let content = children;
	if (isPreviewMode) content = /* @__PURE__ */ jsx(Suspense, {
		fallback: /* @__PURE__ */ jsx(LoadingFallback, {}),
		children: /* @__PURE__ */ jsx(LazyPreviewProvider, {
			targetOrigin,
			clientId,
			usid,
			clientLogger,
			clientConnectionTimeout,
			clientConnectionInterval,
			children: /* @__PURE__ */ jsxs(Fragment, { children: [content, /* @__PURE__ */ jsx(PreviewRouteReporter, {})] })
		})
	});
	if (isDesignMode) content = /* @__PURE__ */ jsx(Suspense, {
		fallback: /* @__PURE__ */ jsx(LoadingFallback, {}),
		children: /* @__PURE__ */ jsx(LazyDesignProvider, {
			targetOrigin,
			clientId,
			usid,
			clientLogger,
			clientConnectionTimeout,
			clientConnectionInterval,
			children: content
		})
	});
	return /* @__PURE__ */ jsx(PageDesignerContext.Provider, {
		value: contextValue,
		children: content
	});
};

//#endregion
//#region src/design/react/core/PageDesignerPageMetadataProvider.tsx
const LazyPageRegistration = lazy(() => import("./PageRegistration.js").then((module) => ({ default: module.PageRegistration })));
/**
* Provides the page metadata for Page Designer.
*/
function PageDesignerPageMetadataProvider({ page, children }) {
	const { isDesignMode } = usePageDesignerMode();
	if (!isDesignMode) return /* @__PURE__ */ jsx(Fragment, { children });
	return /* @__PURE__ */ jsx(LazyPageRegistration, {
		page,
		children
	});
}

//#endregion
//#region src/design/react/core/RegionContext.tsx
const RegionContext = React.createContext(null);
const useRegionContext = () => React.useContext(RegionContext);

//#endregion
//#region src/design/react/core/EmbeddedSubtreeContext.tsx
const EmbeddedSubtreeContext = React.createContext(false);
/**
* Marks everything rendered beneath it as living in an embedded subtree — Page
* Designer content the host cannot resolve for select / delete / move. The
* template sets `embedded` from the embedded owner's `embedded` flag; the
* design decorators read it via {@link useIsWithinEmbeddedSubtree} to suppress
* their editing chrome.
*
* Nesting is sticky: once a subtree is embedded, descendants stay embedded even
* if an inner provider passes `embedded={false}`, since embeddedness is a
* property of the whole subtree, not any single boundary.
*/
function EmbeddedSubtreeProvider({ embedded, children }) {
	const parentEmbedded = React.useContext(EmbeddedSubtreeContext);
	return /* @__PURE__ */ jsx(EmbeddedSubtreeContext.Provider, {
		value: parentEmbedded || embedded,
		children
	});
}
/**
* Whether the caller is rendered within an {@link EmbeddedSubtreeProvider} that
* was told the subtree is embedded. `false` when no provider is present, so
* page content — which the template never wraps — is never treated as embedded.
*/
function useIsWithinEmbeddedSubtree() {
	return React.useContext(EmbeddedSubtreeContext);
}

//#endregion
//#region src/design/react/core/ComponentDecorator.tsx
const LazyDesignComponent = lazy(() => import("./DesignComponent.js").then((module) => ({ default: module.DesignComponent })));
/**
* Creates a higher-order component that wraps React components with design-time functionality.
* In design mode, adds visual indicators, selection handling, and host communication.
* In normal mode, renders the component unchanged for optimal performance.
*
* @template TProps - The props type of the component being decorated
* @param Component - The React component to wrap with design functionality
* @returns A new component with design-time capabilities
*/
function createReactComponentDesignDecorator(Component) {
	const MemoizedComponent = memo(Component);
	return function DesignDecoratedComponent(props) {
		const { designMetadata, children,...componentProps } = props;
		const { isDesignMode } = usePageDesignerMode();
		return isDesignMode ? /* @__PURE__ */ jsx(LazyDesignComponent, {
			designMetadata,
			...componentProps,
			children: (resolvedProps) => /* @__PURE__ */ jsx(MemoizedComponent, {
				...resolvedProps,
				children
			})
		}) : /* @__PURE__ */ jsx(Component, {
			...componentProps,
			children
		});
	};
}

//#endregion
//#region src/design/react/core/RegionDecorator.tsx
const LazyDesignRegion = lazy(() => import("./DesignRegion.js").then((module) => ({ default: module.DesignRegion })));
function createReactRegionDesignDecorator(Region) {
	return function DesignDecoratedRegion(props) {
		const { designMetadata, children, className,...componentProps } = props;
		const { isDesignMode } = usePageDesignerMode();
		return isDesignMode ? /* @__PURE__ */ jsx(LazyDesignRegion, {
			designMetadata,
			className,
			children: /* @__PURE__ */ jsx(Region, {
				...componentProps,
				children
			})
		}) : /* @__PURE__ */ jsx(Region, {
			...componentProps,
			className,
			children
		});
	};
}

//#endregion
//#region src/design/react/core/adapter.ts
/**
* React framework adapter that implements React-specific behavior
* for the framework-agnostic component registry.
*/
var ReactAdapter = class {
	decoratedComponents = /* @__PURE__ */ new WeakMap();
	/**
	* Creates a React lazy component from an importer function.
	*/
	createLazyComponent(importer) {
		return React.lazy(async () => {
			return { default: (await importer()).default };
		});
	}
	/**
	* Decorates a React component with design-time capabilities.
	* Uses the React-specific design decorator directly.
	*/
	decorateComponent(component) {
		const cached = this.decoratedComponents.get(component);
		if (cached) return cached;
		const decorated = createReactComponentDesignDecorator(component);
		this.decoratedComponents.set(component, decorated);
		return decorated;
	}
};
/**
* Creates a React adapter instance with optional configuration.
*/
function createReactAdapter() {
	return new ReactAdapter();
}

//#endregion
//#region src/design/react/core/DesignContext.tsx
const DesignContext = React.createContext(null);
const useDesignContext = () => React.useContext(DesignContext);

//#endregion
//#region src/design/react/core/useDesignCapabilities.ts
const designCapabilities = ["liveCanvas"];
/**
* Returns resolved capabilities for the whole design experience taking into
* account the capabilities of the host.
*
* This hook should be the only way capabilities are consumed in the design layer.
*/
function useDesignCapabilities() {
	const { capabilities, pageDesignerConfig } = useDesignContext() ?? {};
	return designCapabilities.reduce((acc, capability) => {
		acc[capability] = getCapability(capability, capabilities, pageDesignerConfig?.capabilities);
		return acc;
	}, {});
}
function getCapability(capability, clientCapabilities, hostCapabilities) {
	if (!clientCapabilities || !hostCapabilities) return "unresolved";
	return clientCapabilities?.[capability] && hostCapabilities?.[capability] ? "supported" : "unsupported";
}

//#endregion
//#region src/design/react/core/useLiveClientData.ts
function useLiveClientData({ regionId, isRoot }) {
	const registry = useRegistry();
	const designContext = useDesignContext();
	const page = useDesignCapabilities().liveCanvas === "supported" && isRoot ? designContext?.pageDesignerConfig?.page ?? null : null;
	const locale = designContext?.pageDesignerConfig?.locale;
	const data = useMemo(() => {
		if (!page || !registry) return void 0;
		const region = page.regions?.find((r) => r.id === regionId);
		if (!region) return void 0;
		const componentData = {};
		collectClientComponentData({
			registry,
			locale
		}, [region], componentData);
		return componentData;
	}, [
		page,
		regionId,
		locale,
		registry
	]);
	return useMemo(() => ({
		page,
		data: data ?? null
	}), [data, page]);
}

//#endregion
//#region src/design/react/core/RootComponentContext.tsx
const RootComponentContext = createContext(false);
/**
* Marks the single component rendered directly beneath it as the design-canvas
* root — the standalone content block being edited, which cannot be moved or
* deleted. Non-sticky: {@link DesignComponent} consumes it once and re-provides
* `false` (via {@link RootComponentResetProvider}) to its own children, so
* root-ness never propagates into nested components. No effect outside design
* mode, where the design decorators do not render.
*/
function RootComponentProvider({ children }) {
	return /* @__PURE__ */ jsx(RootComponentContext.Provider, {
		value: true,
		children
	});
}
/**
* Resets canvas-root-ness to `false` for descendants. {@link DesignComponent}
* wraps its children in this after reading {@link useIsRootComponent}, so a
* nested child of the root is never itself treated as root.
*/
function RootComponentResetProvider({ children }) {
	return /* @__PURE__ */ jsx(RootComponentContext.Provider, {
		value: false,
		children
	});
}
/**
* Whether the caller is the design-canvas root component. `false` when no
* {@link RootComponentProvider} is present, so full-page content — which the
* template never wraps — is never treated as root.
*/
function useIsRootComponent() {
	return useContext(RootComponentContext);
}

//#endregion
export { usePageDesignerMode as _, useDesignCapabilities as a, createReactAdapter as c, EmbeddedSubtreeProvider as d, useIsWithinEmbeddedSubtree as f, PageDesignerProvider as g, PageDesignerPageMetadataProvider as h, useLiveClientData as i, createReactRegionDesignDecorator as l, useRegionContext as m, RootComponentResetProvider as n, DesignContext as o, RegionContext as p, useIsRootComponent as r, useDesignContext as s, RootComponentProvider as t, createReactComponentDesignDecorator as u, useRegistry as v };
//# sourceMappingURL=core.js.map