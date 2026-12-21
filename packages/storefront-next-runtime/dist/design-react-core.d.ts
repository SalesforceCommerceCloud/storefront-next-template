import "./types.js";
import "./logger2.js";
import { r as ShopperExperience } from "./types3.js";
import { i as FrameworkAdapter, n as ComponentRegistry, r as ComponentModule } from "./index.js";
import "./index2.js";
import { T as ClientInitializedEvent, g as IsomorphicConfiguration, l as EventPayload, r as ClientApi } from "./index3.js";
import { i as RegionDecoratorProps, n as ComponentDecoratorProps, t as useDesignContext } from "./DesignContext.js";
import React$1, { JSX, PropsWithChildren } from "react";
import * as react_jsx_runtime3 from "react/jsx-runtime";

//#region src/design/react/core/PageDesignerProvider.d.ts

type PageDesignerContextType = {
  isDesignMode: boolean;
  isPreviewMode: boolean;
  registry: ComponentRegistry<unknown, unknown> | null;
};
declare const usePageDesignerMode: () => PageDesignerContextType;
declare const useRegistry: <TProps, TFramework>() => ComponentRegistry<TProps, TFramework> | null;
type PageDesignerProviderProps = {
  children: React.ReactNode;
  clientId: string;
  targetOrigin: string;
  registry?: ComponentRegistry<unknown, unknown> | null;
  usid?: string;
  clientLogger?: IsomorphicConfiguration['logger'];
  clientConnectionTimeout?: number;
  clientConnectionInterval?: number;
  mode?: 'EDIT' | 'PREVIEW';
};
declare const PageDesignerProvider: ({
  children,
  targetOrigin,
  clientId,
  usid,
  clientLogger,
  clientConnectionTimeout,
  clientConnectionInterval,
  registry,
  mode
}: PageDesignerProviderProps) => JSX.Element;
//#endregion
//#region src/design/react/core/PageDesignerPageMetadataProvider.d.ts
/**
 * Provides the page metadata for Page Designer.
 */
declare function PageDesignerPageMetadataProvider({
  page,
  children
}: React.PropsWithChildren<{
  page: ShopperExperience.schemas['Page'];
}>): react_jsx_runtime3.JSX.Element;
//#endregion
//#region src/design/react/core/RegionContext.d.ts
interface RegionContextType {
  regionId: string;
  contentLinkUuids: string[];
}
declare const useRegionContext: () => RegionContextType | null;
//#endregion
//#region src/design/react/core/EmbeddedSubtreeContext.d.ts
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
declare function EmbeddedSubtreeProvider({
  embedded,
  children
}: {
  embedded: boolean;
  children: React$1.ReactNode;
}): React$1.JSX.Element;
/**
 * Whether the caller is rendered within an {@link EmbeddedSubtreeProvider} that
 * was told the subtree is embedded. `false` when no provider is present, so
 * page content — which the template never wraps — is never treated as embedded.
 */
declare function useIsWithinEmbeddedSubtree(): boolean;
//#endregion
//#region src/design/react/core/ComponentDecorator.d.ts
/**
 * Creates a higher-order component that wraps React components with design-time functionality.
 * In design mode, adds visual indicators, selection handling, and host communication.
 * In normal mode, renders the component unchanged for optimal performance.
 *
 * @template TProps - The props type of the component being decorated
 * @param Component - The React component to wrap with design functionality
 * @returns A new component with design-time capabilities
 */
declare function createReactComponentDesignDecorator<TProps>(Component: React.ComponentType<TProps>): (props: ComponentDecoratorProps<TProps>) => React.JSX.Element;
//#endregion
//#region src/design/react/core/RegionDecorator.d.ts
declare function createReactRegionDesignDecorator<TProps>(Region: React.ComponentType<TProps>): (props: RegionDecoratorProps<TProps>) => React.JSX.Element;
//#endregion
//#region src/design/react/core/adapter.d.ts
type ReactComponentModule<TProps> = ComponentModule<TProps, ReactDesignComponentType<TProps>>;
/**
 * A React component that optionally accepts design metadata.
 * Any component returned from the registry could potentially accept design metadata.
 * This includes both regular components and lazy components with their React-specific properties.
 */
type ReactDesignComponentType<TProps> = React$1.ComponentType<TProps> | React$1.LazyExoticComponent<React$1.ComponentType<TProps>>;
/**
 * React framework adapter that implements React-specific behavior
 * for the framework-agnostic component registry.
 */
declare class ReactAdapter<TProps> implements FrameworkAdapter<TProps, ReactDesignComponentType<TProps>> {
  private readonly decoratedComponents;
  /**
   * Creates a React lazy component from an importer function.
   */
  createLazyComponent(importer: () => Promise<ReactComponentModule<TProps>>): ReactDesignComponentType<TProps>;
  /**
   * Decorates a React component with design-time capabilities.
   * Uses the React-specific design decorator directly.
   */
  decorateComponent(component: ReactDesignComponentType<TProps>): ReactDesignComponentType<TProps>;
}
/**
 * Creates a React adapter instance with optional configuration.
 */
declare function createReactAdapter<TProps>(): ReactAdapter<TProps>;
//#endregion
//#region src/design/react/core/useDesignCapabilities.d.ts
type ClientCapabilities = NonNullable<EventPayload<ClientInitializedEvent>['capabilities']>;
type DesignCapabilityStatus = 'supported' | 'unsupported' | 'unresolved';
type DesignCapabilities = { [TKey in keyof ClientCapabilities]: DesignCapabilityStatus };
/**
 * Returns resolved capabilities for the whole design experience taking into
 * account the capabilities of the host.
 *
 * This hook should be the only way capabilities are consumed in the design layer.
 */
declare function useDesignCapabilities(): DesignCapabilities;
//#endregion
//#region src/design/react/core/useLiveClientData.d.ts
declare function useLiveClientData({
  regionId,
  isRoot
}: {
  regionId: string;
  isRoot: boolean;
}): {
  page: ShopperExperience.schemas['Page'] | null;
  data: Record<string, Promise<unknown>> | null;
};
//#endregion
//#region src/design/react/core/RootComponentContext.d.ts
/**
 * Marks the single component rendered directly beneath it as the design-canvas
 * root — the standalone content block being edited, which cannot be moved or
 * deleted. Non-sticky: {@link DesignComponent} consumes it once and re-provides
 * `false` (via {@link RootComponentResetProvider}) to its own children, so
 * root-ness never propagates into nested components. No effect outside design
 * mode, where the design decorators do not render.
 */
declare function RootComponentProvider({
  children
}: PropsWithChildren): JSX.Element;
/**
 * Whether the caller is the design-canvas root component. `false` when no
 * {@link RootComponentProvider} is present, so full-page content — which the
 * template never wraps — is never treated as root.
 */
declare function useIsRootComponent(): boolean;
//#endregion
//#region src/design/react/core/PreviewContext.d.ts
/**
 * Tokens for the Preview Context. Kept in `core/` so lightweight consumers
 * (`usePreviewContext`) can be imported by the shopper-facing template without
 * dragging `PreviewProvider` — and its `createClientApi` dependency — into the
 * main bundle. The runtime provider lives in `../context/PreviewContext`.
 */
interface PreviewContextType {
  /** Whether preview mode is currently active */
  isPreviewMode: boolean;
  /** Client API for host communication. Undefined until the provider has mounted. */
  clientApi?: ClientApi;
  /** Whether the client is connected to the host. */
  isConnected: boolean;
  /**
   * Emits a `ClientRouteChanged` event to the host with the current URL and,
   * when known, the site and locale the storefront is rendering.
   * A no-op outside a `PreviewProvider`. Mirrors `setClientPage` on
   * `DesignContext`, which fires `ClientPageChanged`.
   */
  notifyClientRouteChanged: (url: string, siteContext?: {
    siteId?: string;
    localeId?: string;
  }) => void;
}
declare const usePreviewContext: () => PreviewContextType;
//#endregion
export { EmbeddedSubtreeProvider, PageDesignerPageMetadataProvider, PageDesignerProvider, type PreviewContextType, type ReactDesignComponentType, RootComponentProvider, createReactAdapter, createReactComponentDesignDecorator, createReactRegionDesignDecorator, useDesignCapabilities, useDesignContext, useIsRootComponent, useIsWithinEmbeddedSubtree, useLiveClientData, usePageDesignerMode, usePreviewContext, useRegionContext, useRegistry };
//# sourceMappingURL=design-react-core.d.ts.map