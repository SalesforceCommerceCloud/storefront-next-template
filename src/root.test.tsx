/**
 * Copyright 2026 Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { createTestContext } from '@/lib/test-utils';
import { useContext, type PropsWithChildren } from 'react';
import { preinit } from 'react-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import {
    createRoutesStub,
    RouterContextProvider,
    UNSAFE_ErrorResponseImpl,
    useLocation,
    useNavigate,
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    Link,
    UNSAFE_FrameworkContext,
    useRouteLoaderData,
} from 'react-router';
import { AuthContext as ErrorAuthContext } from '@/providers/auth';
import { TrackingConsentProvider } from '@/providers/tracking-consent';
import { TrackingConsent } from '@/types/tracking-consent';
import type { PublicSessionData } from '@/lib/api/types';
import { trustedAgentContext } from '@/lib/auth/trusted-agent/session.server';
import { PAGE_DESIGNER_STYLESHEET_PRECEDENCE } from '@salesforce/storefront-next-runtime/design/react/preload';
import type AppComponent from './root';
import type { ErrorBoundary as RootErrorBoundary, Layout as RootLayout, loader as RootLoader } from './root';

let App: typeof AppComponent;
let ErrorBoundary: typeof RootErrorBoundary;
let Layout: typeof RootLayout;
let loader: typeof RootLoader;
let meta: Awaited<typeof import('./root')>['meta'];
let links: Awaited<typeof import('./root')>['links'];
// @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
vi.mock('@/extensions/delivery-slots/components/cart-slot-owner', () => ({
    default: () => <div data-testid="persistent-cart-owner" />,
}));
// @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
const resolvedStore = { id: 'canonical-store', name: 'Canonical Store', inventoryId: 'canonical-inventory' };
vi.mock('@/extensions/store-locator/lib/resolve-selected-store.server', () => ({
    resolveSelectedStore: vi.fn(() => Promise.resolve({ selectedStoreInfo: resolvedStore, store: null, error: null })),
}));
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
const defaultClientAuth: PublicSessionData = {
    customerId: 'test-customer',
    userType: 'registered',
};
import { mockConfig, mockBuildConfig, mockSiteObject } from '@/test-utils/config';
import serverConfig from '@/config/server';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { STORE_RECOVER_COOKIE, getStoreRecoverCookieName } from '@/extensions/store-locator/lib/late-auth-recovery';
import { getCookieNameWithSiteId } from '@/lib/cookie-utils.server';
import { StoreLocatorContext } from '@/extensions/store-locator/providers/context';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
// ErrorBoundary creates its own isolated i18next instance from errorTranslations —
// it does not use the global i18next singleton, so getTranslation() would return key strings here.
// Importing the JSON directly is the correct source of truth for the translated path assertion.
// The fallback path (no loader data) renders hardcoded inline English strings — no JSON import needed.
import itITTranslations from '@/locales/it-IT/translations.json';
const itITRouteError = itITTranslations.routeError;
import enGBTranslations from '@/locales/en-GB/translations.json';
const enGBRouteError = enGBTranslations.routeError;
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import frFRTranslations from '@/locales/fr-FR/translations.json';

const mockSite = {
    ...mockSiteObject,
    alias: mockBuildConfig.app.siteAliasMap?.[mockSiteObject.id] ?? undefined,
};

// The loader returns the resolved locale straight from site-context middleware, which
// createLoaderContext derives from the active site config. Currency therefore varies by
// vertical (RefArchGlobal is GBP; MarketStreet/BeautyStreet are USD), so the expectation
// tracks the config rather than a hardcoded currency.
const expectedLoaderLocale = serverConfig.app.commerce.sites[0].supportedLocales.find(
    (locale: { id: string }) => locale.id === 'en-GB'
) ?? { id: 'en-GB', preferredCurrency: 'GBP' };

vi.mock('@salesforce/storefront-next-runtime/i18n/client', async () => {
    const i18next = await import('i18next');
    const { initReactI18next } = await import('react-i18next');

    // Create a test i18n instance that mimics the client-side setup
    // (no resources pre-loaded, uses backend to fetch translations)
    const testInstance = i18next.default.createInstance();

    const mockBackend = {
        type: 'backend' as const,
        init: vi.fn(),
        read: vi.fn((_language: string, _namespace: string, callback: (error: any, data: any) => void) => {
            callback(null, {});
        }),
    };

    await testInstance
        .use(initReactI18next)
        .use(mockBackend)
        .init({
            lng: 'en-US',
            fallbackLng: 'en-US',
            ns: [], // Start with no namespaces loaded
            interpolation: {
                escapeValue: false,
            },
        });

    return {
        initI18next: vi.fn(() => testInstance),
    };
});

vi.mock('@/components/toast', async () => ({
    ...(await vi.importActual('@/components/toast')),
    AppToaster: () => <div data-testid="toaster">Toaster</div>,
}));

vi.mock('@/components/tracking-consent-banner', async () => ({
    ...(await vi.importActual('@/components/tracking-consent-banner')),
    TrackingConsentBanner: () => <div data-testid="tracking-consent-banner">Tracking Consent Banner</div>,
}));

// Spy on applyAttribution (the seam ErrorBoundary imports) while keeping the real useAttribution for
// the App tests. useAttribution calls its module-internal applyAttribution, not this export mock, so
// mocking here only intercepts ErrorBoundary's cross-module call — exactly the P2 #1 path we assert.
vi.mock('@/hooks/use-attribution', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/hooks/use-attribution')>()),
    applyAttribution: vi.fn(),
}));

vi.mock('@/hooks/use-history-cache-invalidation', () => ({
    useHistoryCacheInvalidation: vi.fn(),
}));

// @sfdc-extension-block-start SFDC_EXT_HYBRID_PROXY
vi.mock('@/extensions/hybrid-proxy/navigation-interceptor', () => ({
    HybridProxyNavigationInterceptor: () => <div data-testid="hybrid-proxy-interceptor">Hybrid Proxy Interceptor</div>,
}));

vi.mock('@/extensions/hybrid-proxy/config', () => ({
    isProxyPath: vi.fn(),
    HYBRID_PROXY_CONFIG: { enabled: false },
}));
// @sfdc-extension-block-end SFDC_EXT_HYBRID_PROXY

vi.mock('@salesforce/storefront-next-runtime/config', async () => {
    const actual = await vi.importActual<typeof import('@salesforce/storefront-next-runtime/config')>(
        '@salesforce/storefront-next-runtime/config'
    );

    return {
        ...actual,
        ConfigProvider: ({ children }: PropsWithChildren) => (
            <actual.ConfigProvider config={mockBuildConfig.app}>
                <div data-testid="config-provider">{children}</div>
            </actual.ConfigProvider>
        ),
    };
});

vi.mock('@/providers/auth', async () => ({
    ...(await vi.importActual('@/providers/auth')),
    default: ({ children }: PropsWithChildren) => <div data-testid="auth-provider">{children}</div>,
}));

vi.mock('@/providers/basket', async () => ({
    ...(await vi.importActual('@/providers/basket')),
    default: function MockBasketProvider({ children }: PropsWithChildren) {
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        const store = useContext(StoreLocatorContext);
        return (
            <div
                // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
                data-store-context={store ? 'present' : 'missing'}
                data-testid="basket-provider">
                {children}
            </div>
        );
    },
}));

vi.mock('@salesforce/storefront-next-runtime/design/react/core', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...(actual as object),
        PageDesignerProvider: ({ children }: PropsWithChildren) => (
            <div data-testid="page-designer-provider">{children}</div>
        ),
    };
});

vi.mock('react-router', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router')>();
    const realUseRouteLoaderData = actual.useRouteLoaderData;
    return {
        ...actual,
        // ErrorBoundary tests render outside a router context; swallow the invariant and return null.
        useHref: vi.fn(() => '/'),
        useRouteLoaderData: vi.fn((routeId: string) => {
            try {
                return realUseRouteLoaderData(routeId);
            } catch {
                return null;
            }
        }),
    };
});

vi.mock('@/middlewares/basket.server', async () => ({
    ...(await vi.importActual('@/middlewares/basket.server')),
    default: vi.fn(),
    getBasket: vi.fn(() => Promise.resolve({ current: null, snapshot: null })),
}));

vi.mock('@/middlewares/i18next', async () => {
    const i18next = await import('i18next');
    const { initReactI18next } = await import('react-i18next');
    const resources = await import('@/locales');

    // Create a test i18n instance for server-side
    const testInstance = i18next.default.createInstance();
    void testInstance.use(initReactI18next).init({
        lng: 'en-US',
        fallbackLng: 'en-US',
        resources: resources.default,
        interpolation: {
            escapeValue: false,
        },
    });

    return {
        ...(await vi.importActual('@/middlewares/i18next')),
        i18nextMiddleware: vi.fn(),
    };
});

beforeAll(async () => {
    const rootModule = await import('./root');
    App = rootModule.default;
    // Match Layout's provider ownership for isolated error rendering, without framework Scripts.
    ErrorBoundary = (props) => {
        function ErrorRoute() {
            const data = useRouteLoaderData<typeof RootLoader>('root');
            return (
                <ErrorAuthContext value={data?.clientAuth}>
                    <TrackingConsentProvider config={data?.appConfig?.engagement?.analytics?.trackingConsent}>
                        <rootModule.ErrorBoundary {...props} />
                    </TrackingConsentProvider>
                </ErrorAuthContext>
            );
        }
        const Stub = createRoutesStub([{ path: '*', Component: ErrorRoute }]);
        return <Stub />;
    };
    Layout = rootModule.Layout;
    loader = rootModule.loader;
    meta = rootModule.meta;
    links = rootModule.links;
});

function createLoaderContext(options: Parameters<typeof createTestContext>[0] = {}) {
    const context = createTestContext(options) as RouterContextProvider;
    const baseGet = context.get.bind(context);
    const authFallback = new Map() as Map<string, unknown> & { ref?: PublicSessionData };
    const authSession =
        options.authSession === null ? undefined : { ...defaultClientAuth, ...(options.authSession ?? {}) };
    authFallback.ref = authSession;

    context.get = ((key) => {
        try {
            return baseGet(key);
        } catch {
            // If additional context keys need to be shimmed in tests, handle them here.
            return authFallback;
        }
    }) as typeof context.get;

    return context;
}

function ContentComponent() {
    return <div data-testid="content">Content</div>;
}

function LayoutComponent() {
    return (
        <Layout>
            <ContentComponent />
        </Layout>
    );
}

function LayoutWithCriticalCss({ frameworkNonce }: { frameworkNonce?: string }) {
    const frameworkContext = useContext(UNSAFE_FrameworkContext);
    if (!frameworkContext) throw new Error('Expected a framework context from createRoutesStub');

    return (
        <UNSAFE_FrameworkContext.Provider
            value={{
                ...frameworkContext,
                nonce: frameworkNonce,
                criticalCss: { rel: 'stylesheet', href: '/critical.css' },
            }}>
            <LayoutComponent />
        </UNSAFE_FrameworkContext.Provider>
    );
}

// Framework mode renders App beneath Layout, which owns document-lifetime consent.
function AppWithLayout(props: Parameters<typeof App>[0]) {
    return (
        <Layout>
            <App {...props} />
        </Layout>
    );
}

function CriticalPageDesignerStyle() {
    preinit('/page-designer.css', { as: 'style', precedence: PAGE_DESIGNER_STYLESHEET_PRECEDENCE });
    return null;
}

describe('root.tsx', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('places application CSS in the precedence group before critical Page Designer CSS', () => {
        const applicationStylesheet = links().find(
            (descriptor) =>
                'rel' in descriptor &&
                descriptor.rel === 'stylesheet' &&
                'precedence' in descriptor &&
                descriptor.precedence === 'storefront'
        );
        if (!applicationStylesheet || !('href' in applicationStylesheet)) {
            throw new Error('Expected the application stylesheet to use React precedence');
        }

        const markup = renderToStaticMarkup(
            <html lang="en">
                <head>
                    <link rel="stylesheet" href={applicationStylesheet.href} precedence="storefront" />
                </head>
                <body>
                    <CriticalPageDesignerStyle />
                </body>
            </html>
        );

        expect(markup.indexOf(String(applicationStylesheet.href))).toBeLessThan(markup.indexOf('/page-designer.css'));
    });

    describe('Layout Component', () => {
        it.each([
            { phase: 'SSR', frameworkNonce: 'document-nonce' },
            { phase: 'hydration', frameworkNonce: undefined },
        ])('keeps stylesheet nonce attributes stable during $phase without changing script nonces', async ({
            frameworkNonce,
        }) => {
            const reactRouter = await import('react-router');
            vi.spyOn(reactRouter, 'useRouteLoaderData').mockReturnValue({
                appConfig: mockConfig,
                nonce: 'document-nonce',
            });
            // ServerRouter supplies a default nonce; HydratedRouter does not.
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    links: () => [{ rel: 'stylesheet', href: '/route.css' }],
                    Component: () => <LayoutWithCriticalCss frameworkNonce={frameworkNonce} />,
                },
            ]);

            render(<Stub initialEntries={['/']} />);

            const criticalCss = document.head.querySelector('link[data-react-router-critical-css]');
            const routeCss = document.head.querySelector('link[href="/route.css"]');
            expect(criticalCss).toBeInTheDocument();
            expect(routeCss).toBeInTheDocument();
            expect(criticalCss).toHaveAttribute('nonce', '');
            expect(routeCss).toHaveAttribute('nonce', '');
            const configScript = Array.from(document.head.querySelectorAll('script')).find((script) =>
                script.innerHTML.includes('window.__APP_CONFIG__')
            );
            expect(configScript).toHaveAttribute('nonce', 'document-nonce');
        });

        it('removes the old checkout registration token without changing other session storage', () => {
            sessionStorage.setItem('checkoutRegistrationTokens', 'stale-token');
            sessionStorage.setItem('unrelated', 'keep');
            const Stub = createRoutesStub([{ path: '/', Component: LayoutComponent }]);

            render(<Stub initialEntries={['/']} />);

            expect(sessionStorage.getItem('checkoutRegistrationTokens')).toBeNull();
            expect(sessionStorage.getItem('unrelated')).toBe('keep');
            sessionStorage.removeItem('unrelated');
        });

        it('renders when session storage is unavailable', () => {
            vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
                throw new DOMException('Storage unavailable', 'SecurityError');
            });
            const Stub = createRoutesStub([{ path: '/', Component: LayoutComponent }]);

            expect(render(<Stub initialEntries={['/']} />).getByTestId('content')).toBeInTheDocument();
        });

        it('should render html structure with meta tags', () => {
            const Stub = createRoutesStub([
                {
                    path: '/',
                    Component: LayoutComponent,
                },
            ]);

            const { getByTestId } = render(<Stub initialEntries={['/']} />);
            expect(getByTestId('content')).toBeInTheDocument();
            expect(getByTestId('toaster')).toBeInTheDocument();

            const html = document.querySelector('html');
            expect(html).toBeInTheDocument();
            expect(html).toHaveAttribute('lang', 'en-US');

            const charset = document.head.querySelector('meta[charset="utf-8"]');
            const viewport = document.head.querySelector('meta[name="viewport"]');
            expect(charset).toBeInTheDocument();
            expect(viewport).toBeInTheDocument();
            expect(viewport).toHaveAttribute('content', 'width=device-width, initial-scale=1');

            const favicon = document.querySelector('link[rel="icon"]');
            expect(favicon).toBeInTheDocument();
            expect(favicon).toHaveAttribute('type', 'image/x-icon');
        });

        it('should render preconnect links from config', async () => {
            // Mock useRouteLoaderData to return appConfig in the root route data
            const reactRouter = await import('react-router');
            const useRouteLoaderDataSpy = vi.spyOn(reactRouter, 'useRouteLoaderData').mockReturnValue({
                appConfig: mockConfig,
            } as any);

            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: LayoutComponent,
                },
            ]);

            render(<Stub initialEntries={['/']} />);

            await waitFor(() => {
                const preconnectLinks = document.querySelectorAll('link[rel="preconnect"]');
                expect(preconnectLinks.length).toBeGreaterThan(0);
                expect(preconnectLinks[0]).toHaveAttribute('href', 'https://edge.disstg.commercecloud.salesforce.com');
            });

            useRouteLoaderDataSpy.mockRestore();
        });

        // Guards the inline `__APP_CONFIG__` script against HTML breakout: a config
        // value containing `</script>` or U+2028/U+2029 would otherwise close the
        // script tag (or terminate the JS string literal). CSP-with-nonce does NOT
        // protect against breakout from inside an already-nonce'd script — the
        // escape is the only line of defense, so a regression here is silent and
        // exploitable. See packages/template/src/root.tsx Layout()
        // for the matching escape logic.
        it('escapes <, >, &, U+2028, and U+2029 in the inline __APP_CONFIG__ script', async () => {
            const reactRouter = await import('react-router');
            // Inject every char our escape covers: `<`, `>`, `&`, U+2028, U+2029.
            // Piggy-back on a simple string field (`defaultSiteId`) — the value
            // is not interpreted at render, just stringified into the inline
            // script body.
            const dangerousValue = 'inject </script><x> & sep     done';
            const dangerousConfig = {
                ...mockConfig,
                defaultSiteId: dangerousValue,
            };
            const useRouteLoaderDataSpy = vi.spyOn(reactRouter, 'useRouteLoaderData').mockReturnValue({
                appConfig: dangerousConfig,
            } as any);

            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: LayoutComponent,
                },
            ]);
            render(<Stub initialEntries={['/']} />);

            await waitFor(() => {
                const scripts = Array.from(document.head.querySelectorAll('script'));
                const inline = scripts.find((s) => s.innerHTML.includes('window.__APP_CONFIG__'));
                if (!inline) throw new Error('Inline __APP_CONFIG__ script not found');
                const html = inline.innerHTML;
                // Each problematic char must be replaced with its \uXXXX escape
                // (the JS engine reconstructs the char inside the string literal,
                // which is harmless — but the HTML parser never sees it raw).
                expect(html).not.toMatch(/<\/script/i);
                expect(html).not.toContain(' ');
                expect(html).not.toContain(' ');
                expect(html).toContain('\\u003c'); // <
                expect(html).toContain('\\u003e'); // >
                expect(html).toContain('\\u0026'); // &
                expect(html).toContain('\\u2028');
                expect(html).toContain('\\u2029');
            });

            useRouteLoaderDataSpy.mockRestore();
        });

        // Guards the wiring from `loader → loader-return → Layout → <script nonce={...}>`.
        // Without a CSP nonce on the inline __APP_CONFIG__ script, a strict CSP blocks
        // hydration. Regression coverage for the loader→Layout nonce contract.
        it('forwards the loader-supplied nonce to the inline __APP_CONFIG__ script', async () => {
            const reactRouter = await import('react-router');
            const useRouteLoaderDataSpy = vi.spyOn(reactRouter, 'useRouteLoaderData').mockReturnValue({
                appConfig: mockConfig,
                nonce: 'test-nonce-123',
            } as any);

            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: LayoutComponent,
                },
            ]);
            render(<Stub initialEntries={['/']} />);

            await waitFor(() => {
                const scripts = Array.from(document.head.querySelectorAll('script'));
                const inline = scripts.find((s) => s.innerHTML.includes('window.__APP_CONFIG__'));
                if (!inline) throw new Error('Inline __APP_CONFIG__ script not found');
                expect(inline.getAttribute('nonce')).toBe('test-nonce-123');
            });

            useRouteLoaderDataSpy.mockRestore();
        });

        // When the root loader throws, useRouteLoaderData('root') returns
        // undefined → data?.nonce is undefined → Layout would render inline
        // scripts without a nonce → strict CSP blocks them → blank/dead error
        // page. The NonceContext fallback (populated by entry.server.tsx
        // BEFORE the loader runs) is what keeps the error path nonced.
        it('falls back to NonceContext when loader data is unavailable (error path)', async () => {
            const reactRouter = await import('react-router');
            // Simulate root loader throw: useRouteLoaderData returns undefined.
            const useRouteLoaderDataSpy = vi.spyOn(reactRouter, 'useRouteLoaderData').mockReturnValue(undefined as any);

            const { NonceContext } = await import('@salesforce/storefront-next-runtime/security/react');

            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: () => (
                        <NonceContext.Provider value="ctx-nonce-456">
                            <LayoutComponent />
                        </NonceContext.Provider>
                    ),
                },
            ]);
            render(<Stub initialEntries={['/']} />);

            await waitFor(() => {
                // Without appConfig the inline body is empty, but the <script>
                // tag still renders and its nonce attribute must be set so the
                // CSP doesn't block any other inline scripts in this tree.
                const scripts = Array.from(document.head.querySelectorAll('script'));
                const tagged = scripts.find((s) => s.getAttribute('nonce') === 'ctx-nonce-456');
                if (!tagged) {
                    throw new Error(
                        `No <script nonce="ctx-nonce-456"> found. Layout must fall back to NonceContext on the error path.`
                    );
                }
            });

            useRouteLoaderDataSpy.mockRestore();
        });
    });

    describe('ErrorBoundary Component', () => {
        const stackText = 'Error: Test error with stack';

        it('uses the router deployment homepage when middleware failed before the root loader', async () => {
            const reactRouter = await import('react-router');
            vi.mocked(reactRouter.useRouteLoaderData).mockReturnValue(undefined);
            vi.mocked(reactRouter.useHref).mockReturnValue('/site-a/');
            try {
                const { findByRole } = render(<ErrorBoundary error={new Error('Early middleware failure')} />);
                expect(await findByRole('link', { name: 'Go to Homepage' })).toHaveAttribute('href', '/site-a/');
                expect(reactRouter.useHref).toHaveBeenCalledWith('/');
            } finally {
                vi.mocked(reactRouter.useHref).mockReturnValue('/');
            }
        });

        describe('production mode', () => {
            beforeEach(async () => {
                vi.stubEnv('DEV', false);
                const reactRouter = await import('react-router');
                vi.mocked(reactRouter.useRouteLoaderData).mockReturnValue({
                    errorTranslations: enGBRouteError,
                    appConfig: { i18n: { fallbackLng: 'en-GB' } },
                    locale: { id: 'en-GB' },
                    site: mockSite,
                } as any);
            });

            afterEach(() => {
                vi.unstubAllEnvs();
            });

            it('does not render the stack trace', () => {
                const error = new Error('Test error');
                error.stack = stackText;

                const { getByText, queryByText, queryByRole } = render(<ErrorBoundary error={error} />);

                expect(getByText(enGBRouteError.defaultTitle)).toBeInTheDocument();
                expect(queryByText(stackText)).not.toBeInTheDocument();
                expect(queryByRole('heading', { name: 'Stack Trace' })).not.toBeInTheDocument();
            });

            it('does not render thrown string errors', () => {
                const { queryByText } = render(<ErrorBoundary error={'secret internal detail' as any} />);

                expect(queryByText('secret internal detail')).not.toBeInTheDocument();
            });
        });

        describe('development mode', () => {
            beforeEach(async () => {
                const reactRouter = await import('react-router');
                vi.mocked(reactRouter.useRouteLoaderData).mockReturnValue({
                    errorTranslations: enGBRouteError,
                    appConfig: { i18n: { fallbackLng: 'en-GB' } },
                    locale: { id: 'en-GB' },
                    site: mockSite,
                } as any);
            });

            it('should render normal error with message', () => {
                const error = new Error('Test error');
                error.stack = stackText;

                const { getByText } = render(<ErrorBoundary error={error} />);

                expect(getByText(enGBRouteError.defaultTitle)).toBeInTheDocument();
                expect(getByText('Error: Test error')).toBeInTheDocument();

                const stackElement = getByText(stackText);
                expect(stackElement).toBeInTheDocument();
                expect(stackElement.closest('pre')).toBeInTheDocument();
            });

            it('should render normal error without message', () => {
                const error = new Error('');
                error.stack = stackText;

                const { getByText } = render(<ErrorBoundary error={error} />);

                expect(getByText(enGBRouteError.defaultTitle)).toBeInTheDocument();

                const stackElement = getByText(stackText);
                expect(stackElement).toBeInTheDocument();
                expect(stackElement.closest('pre')).toBeInTheDocument();
            });

            // a11y: the error page renders through Layout, but root `meta` returns [] without
            // loaderData, so <Meta/> emits no <title> on the error path. React 19 hoists this
            // <title> to <head>; without it, axe's document-title rule fails (as it did on the
            // 07-31 nightly homepage scan, which hit this error page during a backend flake).
            it('sets a non-empty <title> so the error page satisfies document-title', () => {
                const error = new Error('Test error');
                error.stack = stackText;

                render(<ErrorBoundary error={error} />);

                const title = document.head.querySelector('title');
                expect(title).toBeInTheDocument();
                expect(title?.textContent?.trim()).toBe(enGBRouteError.defaultTitle);
            });

            // a11y: the stack-trace <pre> is scrollable (overflow-auto max-h-80). Without
            // tabIndex it is not keyboard-reachable, failing axe's scrollable-region-focusable
            // rule (the second 07-31 finding).
            it('makes the scrollable stack-trace <pre> keyboard-focusable', () => {
                const error = new Error('Test error');
                error.stack = stackText;

                const { getByText } = render(<ErrorBoundary error={error} />);

                const pre = getByText(stackText).closest('pre');
                expect(pre).toHaveAttribute('tabindex', '0');
            });

            // Verticals that resize the logo (e.g. footwear's stacked wordmark) target it via
            // `[data-testid='header-logo'] img` in their theme CSS. The error page renders its
            // own header markup rather than the shared one, so it needs the same test id or a
            // vertical's logo-sizing override silently misses this page.
            it('marks the logo link with the header-logo test id used by vertical theme overrides', () => {
                const error = new Error('Test error');
                error.stack = stackText;

                const { getByTestId } = render(<ErrorBoundary error={error} />);

                expect(getByTestId('header-logo').tagName).toBe('A');
            });

            // The error page renders in place of App, so it mounts Page Designer itself. Otherwise its
            // plain home and logo links drop the mode inside the Page Designer frame.
            it('renders the error page inside the Page Designer provider', () => {
                const error = { status: 404, statusText: 'Not Found', data: {}, internal: false };

                const { getByTestId } = render(<ErrorBoundary error={error} />);

                expect(getByTestId('page-designer-provider')).toContainElement(getByTestId('error-page'));
            });

            it('should render predefined 404 error message for route errors with 404 status', () => {
                const error = {
                    status: 404,
                    statusText: 'Not Found',
                    data: {},
                    internal: false,
                };
                const { container, getByText } = render(<ErrorBoundary error={error} />);

                expect(getByText('404')).toBeInTheDocument();
                expect(getByText(enGBRouteError['404'].title)).toBeInTheDocument();
                expect(getByText(enGBRouteError['404'].details)).toBeInTheDocument();
                expect(container.querySelector('pre')).not.toBeInTheDocument();
                expect(container.querySelector('code')).not.toBeInTheDocument();
            });

            it('should render custom status text for non-404 route errors', () => {
                const error = {
                    status: 500,
                    statusText: 'Internal Server Error',
                    data: {},
                    internal: false,
                };
                const { container, getByText } = render(<ErrorBoundary error={error} />);

                expect(getByText('500')).toBeInTheDocument();
                expect(getByText(enGBRouteError['500'].title)).toBeInTheDocument();
                // 500 errors show friendly translated message instead of statusText
                expect(getByText(enGBRouteError['500'].message)).toBeInTheDocument();
                expect(container.querySelector('pre')).not.toBeInTheDocument();
                expect(container.querySelector('code')).not.toBeInTheDocument();
            });
        });

        describe('production mode', () => {
            let originalEnv = import.meta.env.DEV;

            beforeEach(async () => {
                originalEnv = import.meta.env.DEV;
                import.meta.env.DEV = false;
                const reactRouter = await import('react-router');
                vi.mocked(reactRouter.useRouteLoaderData).mockReturnValue({
                    errorTranslations: enGBRouteError,
                    appConfig: { i18n: { fallbackLng: 'en-GB' } },
                    locale: { id: 'en-GB' },
                    site: mockSite,
                } as any);
            });

            afterEach(() => {
                import.meta.env.DEV = originalEnv;
            });

            it('should render normal error with message', () => {
                const error = new Error('Test error');
                error.stack = undefined;
                const { getByText } = render(<ErrorBoundary error={error} />);

                expect(getByText(enGBRouteError.defaultTitle)).toBeInTheDocument();
                expect(getByText('Error: Test error')).toBeInTheDocument();
            });

            it('should render normal error without message', () => {
                const error = new Error('');
                const { getByText } = render(<ErrorBoundary error={error} />);

                expect(getByText(enGBRouteError.defaultTitle)).toBeInTheDocument();
            });

            it('should render predefined 404 error message for route errors with 404 status', () => {
                const error = {
                    status: 404,
                    statusText: 'Not Found',
                    data: {},
                    internal: false,
                };
                const { container, getByText } = render(<ErrorBoundary error={error} />);

                expect(getByText('404')).toBeInTheDocument();
                expect(getByText(enGBRouteError['404'].title)).toBeInTheDocument();
                expect(getByText(enGBRouteError['404'].details)).toBeInTheDocument();
                expect(container.querySelector('pre')).not.toBeInTheDocument();
                expect(container.querySelector('code')).not.toBeInTheDocument();
            });

            it('should render custom status text for non-404 route errors', () => {
                const error = {
                    status: 500,
                    statusText: 'Internal Server Error',
                    data: {},
                    internal: false,
                };
                const { container, getByText } = render(<ErrorBoundary error={error} />);

                expect(getByText('500')).toBeInTheDocument();
                expect(getByText(enGBRouteError['500'].title)).toBeInTheDocument();
                // 500 errors show friendly translated message instead of statusText
                expect(getByText(enGBRouteError['500'].message)).toBeInTheDocument();
                expect(container.querySelector('pre')).not.toBeInTheDocument();
                expect(container.querySelector('code')).not.toBeInTheDocument();
            });
        });

        describe('translation source', () => {
            afterEach(async () => {
                // Reset so the mock's try/catch default behaviour is restored for other tests.
                const reactRouter = await import('react-router');
                vi.mocked(reactRouter.useRouteLoaderData).mockRestore();
            });

            it('should use errorTranslations from rootData when available', async () => {
                const reactRouter = await import('react-router');
                vi.mocked(reactRouter.useRouteLoaderData).mockReturnValue({
                    errorTranslations: itITRouteError,
                    appConfig: { i18n: { fallbackLng: 'en-GB' } },
                    locale: { id: 'it-IT' },
                    site: mockSite,
                } as any);

                const error = { status: 404, statusText: 'Not Found', data: {}, internal: false };
                const { getByText } = render(<ErrorBoundary error={error} />);

                expect(getByText('404')).toBeInTheDocument();
                expect(getByText(itITRouteError['404'].title)).toBeInTheDocument();
            });

            it('should render hardcoded English fallback when no errorTranslations are available', () => {
                // useRouteLoaderData returns null (outside router context — default mock behaviour).
                // ErrorBoundary skips i18next entirely and renders hardcoded inline English strings.
                const error = { status: 404, statusText: 'Not Found', data: {}, internal: false };
                const { getByText } = render(<ErrorBoundary error={error} />);

                expect(getByText('404')).toBeInTheDocument();
                expect(getByText('Page not found')).toBeInTheDocument();
            });

            it('renders a stable skip-link label when reconciliation prevents the root loader', () => {
                const { getByRole, getByTestId, queryByText } = render(
                    <ErrorBoundary
                        error={{
                            status: 502,
                            statusText: '',
                            data: { code: 'STORE_CONTEXT_UNAVAILABLE' },
                            internal: false,
                        }}
                    />
                );

                expect(getByRole('link', { name: 'Skip to main content' })).toHaveAttribute('href', '#main-content');
                expect(getByTestId('error-page')).toBeInTheDocument();
                expect(queryByText('STORE_CONTEXT_UNAVAILABLE')).not.toBeInTheDocument();
            });

            it.each([
                [409, 'STORE_CHANGE_CONFIRMATION_REQUIRED', 'Store confirmation required'],
                [503, 'STORE_CHANGE_WRITE_PROTECTION_UNAVAILABLE', 'Your shopping session needs attention'],
            ])('offers safe recovery for a %s commerce failure before the root loader', (status, code, title) => {
                const { getByRole, getByText, queryByText } = render(
                    <ErrorBoundary
                        error={{
                            status,
                            statusText: '',
                            internal: false,
                            data: {
                                code,
                                recovery: {
                                    retryUrl: '/MarketStreet/en-US/login',
                                    logoutAction: '/MarketStreet/en-US/logout',
                                },
                            },
                        }}
                    />
                );
                expect(getByRole('heading', { name: title })).toBeInTheDocument();
                expect(getByRole('link', { name: 'Try again' })).toHaveAttribute('href', '/MarketStreet/en-US/login');
                const form = getByRole('button', { name: 'Sign out' }).closest('form');
                expect(form).toHaveAttribute('method', 'post');
                expect(form).toHaveAttribute('action', '/MarketStreet/en-US/logout');
                expect(getByText(/Signing out clears your current basket/)).toBeInTheDocument();
                expect(queryByText(code)).not.toBeInTheDocument();
            });

            // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
            it.each([
                ['en-GB', enGBRouteError],
                ['fr-FR', frFRTranslations.routeError],
            ] as const)('offers cart recovery with fallback labels in %s', (locale, translations) => {
                vi.mocked(useRouteLoaderData).mockReturnValue({
                    errorTranslations: translations,
                    appConfig: { ...mockConfig, i18n: { fallbackLng: locale } },
                    locale: { id: locale },
                    site: mockSite,
                } as any);
                const { getByRole, queryByText } = render(
                    <ErrorBoundary
                        error={{
                            status: 409,
                            statusText: '',
                            internal: false,
                            data: { code: 'STORE_CART_REVIEW_REQUIRED', detail: 'private native error' },
                        }}
                    />
                );
                expect(getByRole('heading', { name: enGBRouteError.storeCartReview.title })).toBeInTheDocument();
                expect(getByRole('link', { name: enGBRouteError.storeCartReview.returnToCart })).toHaveAttribute(
                    'href',
                    expect.stringContaining('/cart')
                );
                expect(getByRole('link', { name: enGBRouteError.storeCartReview.skipToContent })).toHaveAttribute(
                    'href',
                    '#main-content'
                );
                expect(queryByText('private native error')).not.toBeInTheDocument();
            });
            it.each([
                'STORE_CART_STALE',
                'STORE_CART_UNVERIFIED',
                'STORE_CART_NO_BASKET',
            ])('offers cart recovery for %s before root data exists', (code) => {
                vi.mocked(useRouteLoaderData).mockReturnValue(undefined);
                const { getByRole } = render(
                    <ErrorBoundary error={{ status: 503, statusText: '', internal: false, data: { code } }} />
                );
                expect(getByRole('heading', { name: 'Review your cart before checkout' })).toBeInTheDocument();
                expect(getByRole('link', { name: 'Return to cart' })).toBeInTheDocument();
            });
            // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

            it('rejects external recovery destinations', () => {
                const { queryByRole } = render(
                    <ErrorBoundary
                        error={{
                            status: 409,
                            statusText: '',
                            internal: false,
                            data: { recovery: { retryUrl: '//example.org', logoutAction: '/logout' } },
                        }}
                    />
                );
                expect(queryByRole('link', { name: 'Try again' })).not.toBeInTheDocument();
                expect(queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
            });

            it('renders the styled session-update card when auth recovery is pending and the root loader never ran', async () => {
                const recovery = await import('@/lib/auth/recovery');
                const destination = '/global/en-GB/login/agent?returnUrl=%2Fglobal%2Fen-GB%2Fc%2Ftops';
                vi.spyOn(recovery, 'getAuthRecovery').mockReturnValue({
                    url: destination,
                    code: 'TAOB_REAUTH_REQUIRED',
                });

                const { getByRole, getByText } = render(<ErrorBoundary error={new Error('401')} />);

                expect(getByRole('heading', { name: 'Session update required' })).toHaveClass(
                    'text-2xl',
                    'font-semibold'
                );
                expect(getByText(/Your last action will not be resubmitted/)).toBeInTheDocument();
                expect(getByRole('link', { name: 'Continue' })).toHaveAttribute('href', destination);
                expect(getByRole('link', { name: 'Continue' })).toHaveClass('underline');
                vi.mocked(recovery.getAuthRecovery).mockRestore();
            });
        });

        // W-23493124: a campaign link landing directly on a 404/route error renders ErrorBoundary
        // instead of App, so the App-tree AttributionCapture never runs. ErrorBoundary must capture
        // first touch itself, resolving the cookie domain from loader data (no Site/Config providers
        // on this path) with the same per-site-over-global precedence useAttribution uses.
        describe('attribution capture', () => {
            afterEach(async () => {
                const reactRouter = await import('react-router');
                vi.mocked(reactRouter.useRouteLoaderData).mockRestore();
            });

            it('captures attribution using the per-site cookie domain from loader data', async () => {
                const reactRouter = await import('react-router');
                vi.mocked(reactRouter.useRouteLoaderData).mockReturnValue({
                    errorTranslations: enGBRouteError,
                    appConfig: { i18n: { fallbackLng: 'en-GB' }, cookies: { domain: '.global.example.com' } },
                    locale: { id: 'en-GB' },
                    site: { ...mockSite, cookies: { domain: '.site.example.com' } },
                } as any);

                const { applyAttribution } = await import('@/hooks/use-attribution');
                const error = { status: 404, statusText: 'Not Found', data: {}, internal: false };
                render(<ErrorBoundary error={error} />);

                // Per-site domain wins over the global app default.
                await waitFor(() => {
                    expect(vi.mocked(applyAttribution)).toHaveBeenCalledWith('.site.example.com', undefined);
                });
            });

            it('passes effective denial to attribution cleanup even when a consent cookie may be stale', async () => {
                vi.mocked(useRouteLoaderData).mockReturnValue({
                    errorTranslations: enGBRouteError,
                    appConfig: { ...mockConfig, cookies: { domain: '.global.example.com' } },
                    clientAuth: { trackingConsent: TrackingConsent.Declined },
                    locale: { id: 'en-GB' },
                    site: mockSite,
                } as any);
                const { applyAttribution } = await import('@/hooks/use-attribution');
                render(<ErrorBoundary error={{ status: 404, statusText: 'Not Found', data: {}, internal: false }} />);
                await waitFor(() => {
                    expect(vi.mocked(applyAttribution)).toHaveBeenCalledWith(
                        '.global.example.com',
                        TrackingConsent.Declined
                    );
                });
            });

            it('falls back to the global app cookie domain when the site has none', async () => {
                const reactRouter = await import('react-router');
                vi.mocked(reactRouter.useRouteLoaderData).mockReturnValue({
                    errorTranslations: enGBRouteError,
                    appConfig: { i18n: { fallbackLng: 'en-GB' }, cookies: { domain: '.global.example.com' } },
                    locale: { id: 'en-GB' },
                    site: mockSite,
                } as any);

                const { applyAttribution } = await import('@/hooks/use-attribution');
                const error = { status: 404, statusText: 'Not Found', data: {}, internal: false };
                render(<ErrorBoundary error={error} />);

                await waitFor(() => {
                    expect(vi.mocked(applyAttribution)).toHaveBeenCalledWith('.global.example.com', undefined);
                });
            });

            it('still captures (host-only) when loader data is unavailable (root loader threw)', async () => {
                // useRouteLoaderData returns null → no domain resolvable → capture host-only rather
                // than skip. The capture must never itself depend on loader data being present.
                const { applyAttribution } = await import('@/hooks/use-attribution');
                const error = { status: 404, statusText: 'Not Found', data: {}, internal: false };
                render(<ErrorBoundary error={error} />);

                await waitFor(() => {
                    expect(vi.mocked(applyAttribution)).toHaveBeenCalledWith(undefined, undefined);
                });
            });
        });
    });

    describe('App Component', () => {
        it('restores the banner on storefront and direct login navigation and hides it again on back', async () => {
            const i18next = await import('i18next');
            const { initReactI18next } = await import('react-i18next');
            const instance = i18next.default.createInstance();
            await instance.use(initReactI18next).init({ lng: 'en-US', resources: { en: { translation: {} } } });
            const cookieBefore = document.cookie;
            function Navigation() {
                const navigate = useNavigate();
                const location = useLocation();
                return (
                    <>
                        <span data-testid="path">{location.pathname + location.search}</span>
                        <button onClick={() => void navigate('/store')}>Store</button>
                        <button onClick={() => void navigate('/login')}>Direct login</button>
                        <button onClick={() => void navigate(-1)}>Back</button>
                    </>
                );
            }
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: AppWithLayout,
                    loader: () => ({
                        clientAuth: { userType: 'guest' },
                        basketSnapshot: null,
                        appConfig: mockConfig,
                        locale: 'en-US',
                        currency: 'USD',
                        site: mockSite,
                        getI18next: () => instance,
                    }),
                    children: [
                        {
                            id: 'routes/_empty.login',
                            path: 'login',
                            loader: ({ request }) => ({
                                oauth: new URL(request.url).searchParams.has('oauth') ? { appName: 'Client' } : null,
                            }),
                            Component: Navigation,
                        },
                        { id: 'routes/_app.index', path: 'store', Component: Navigation },
                    ],
                },
            ]);
            const view = render(<Stub initialEntries={['/login?oauth=1']} />);
            await waitFor(() => expect(view.getByText('Store')).toBeInTheDocument());
            expect(view.queryByTestId('tracking-consent-banner')).not.toBeInTheDocument();
            fireEvent.click(view.getByText('Store'));
            await waitFor(() => expect(view.getByTestId('tracking-consent-banner')).toBeInTheDocument());
            fireEvent.click(view.getByText('Direct login'));
            await waitFor(() => expect(view.getByTestId('path')).toHaveTextContent('/login'));
            expect(view.getByTestId('tracking-consent-banner')).toBeInTheDocument();
            fireEvent.click(view.getByText('Back'));
            await waitFor(() => expect(view.getByTestId('path')).toHaveTextContent('/store'));
            fireEvent.click(view.getByText('Back'));
            await waitFor(() => expect(view.queryByTestId('tracking-consent-banner')).not.toBeInTheDocument());
            expect(document.cookie).toBe(cookieBefore);
        });
        it.each([
            ['routes/_empty.login', { oauth: { appName: 'Client' } }, false],
            ['routes/_empty.signup', { oauth: true }, false],
            ['routes/_empty.signup', { oauth: false }, true],
            ['routes/_empty.forgot-password', { oauth: true }, false],
            ['routes/_empty.forgot-password', { oauth: false }, true],
            ['routes/_empty.reset-password', { oauth: true }, false],
            ['routes/_empty.reset-password', {}, true],
            ['routes/_empty.login', { oauth: null }, true],
            ['routes/_empty.login', {}, true],
            ['routes/_app.index', { oauth: { appName: 'Client' } }, true],
        ])('uses only validated login data for banner visibility (%s, %o)', async (routeId, data, visible) => {
            const i18next = await import('i18next');
            const { initReactI18next } = await import('react-i18next');
            const instance = i18next.default.createInstance();
            await instance.use(initReactI18next).init({ lng: 'en-US', resources: { en: { translation: {} } } });
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: AppWithLayout,
                    loader: () => ({
                        clientAuth: { userType: 'guest' },
                        basketSnapshot: null,
                        appConfig: mockConfig,
                        locale: 'en-US',
                        currency: 'USD',
                        site: mockSite,
                        getI18next: () => instance,
                    }),
                    children: [
                        { id: routeId, path: 'login', loader: () => data, Component: () => <div>Login page</div> },
                    ],
                },
            ]);
            const view = render(<Stub initialEntries={['/login']} />);
            await waitFor(() => expect(view.getByText('Login page')).toBeInTheDocument());
            expect(Boolean(view.queryByTestId('tracking-consent-banner'))).toBe(visible);
        });
        it('renders lifecycle pages without commerce, consent, or Page Designer effects and omits launch SEO', async () => {
            const context = createLoaderContext();
            context.set(trustedAgentContext, {
                lifecycle: { mode: 'none' },
                lifecycleRoute: true,
                dirty: false,
                clearOrdinary: false,
            });
            const request = new Request('https://example.com/login/agent?loginId=private-shopper@example.com');
            const result = await loader({ context, request, params: {}, pattern: '/', url: new URL(request.url) });
            result.appConfig = mockConfig;
            expect(result.agentLifecycle).toBe(true);
            expect(result.seoMeta).toEqual([]);
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: AppWithLayout,
                    loader: () => result,
                    children: [{ index: true, Component: () => <div>Private authorization</div> }],
                },
            ]);
            const view = render(<Stub initialEntries={['/']} />);
            await waitFor(() => expect(view.getByText('Private authorization')).toBeInTheDocument());
            expect(view.queryByTestId('page-designer-provider')).not.toBeInTheDocument();
            expect(view.queryByTestId('tracking-consent-banner')).not.toBeInTheDocument();
        });
        // Note: Each test creates its own i18next instance because it must be passed to
        // the loader's getI18next function. A shared beforeEach setup wouldn't work here
        // since each test's route stub needs its own instance reference.

        // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
        it('loads the cart owner only after visiting the cart and retains it at checkout', async () => {
            const i18next = await import('i18next');
            const instance = i18next.default.createInstance();
            await instance.init({ lng: 'en-US', fallbackLng: 'en-US', resources: { 'en-US': { translation: {} } } });
            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: AppWithLayout,
                    loader: () => ({
                        clientAuth: { customerId: 'test-customer', userType: 'registered' },
                        basketSnapshot: null,
                        appConfig: mockConfig,
                        locale: 'en-US',
                        currency: 'USD',
                        site: mockSite,
                        getI18next: () => instance,
                    }),
                    children: [
                        { index: true, Component: () => <Link to="/GroceryNext/en-US/cart">Visit cart</Link> },
                        {
                            path: 'GroceryNext/en-US/cart',
                            Component: () => <Link to="/GroceryNext/en-US/checkout">Visit checkout</Link>,
                        },
                        { path: 'GroceryNext/en-US/checkout', Component: () => <p>Checkout page</p> },
                    ],
                },
            ]);
            const view = render(<Stub initialEntries={['/']} />);
            expect(view.queryByTestId('persistent-cart-owner')).not.toBeInTheDocument();
            fireEvent.click(await view.findByRole('link', { name: 'Visit cart' }));
            const owner = await view.findByTestId('persistent-cart-owner');
            fireEvent.click(await view.findByRole('link', { name: 'Visit checkout' }));
            expect(await view.findByText('Checkout page')).toBeInTheDocument();
            expect(view.getByTestId('persistent-cart-owner')).toBe(owner);
        });
        // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

        it('should render html structure with provider components', async () => {
            // Create i18next instance for this test's loader
            const i18next = await import('i18next');
            const { initReactI18next } = await import('react-i18next');
            const testI18nInstance = i18next.default.createInstance();
            await testI18nInstance.use(initReactI18next).init({
                lng: 'en-US',
                fallbackLng: 'en-US',
                resources: { en: { translation: {} } },
            });

            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: AppWithLayout,
                    loader: () => ({
                        clientAuth: {
                            customerId: 'test-customer',
                            userType: 'registered',
                        },
                        basketSnapshot: null,
                        appConfig: mockConfig,
                        locale: 'en-US',
                        currency: 'USD',
                        site: mockSite,
                        getI18next: () => testI18nInstance,
                    }),
                },
            ]);

            const { getByTestId } = render(<Stub initialEntries={['/']} />);

            await waitFor(() => {
                expect(getByTestId('page-designer-provider')).toBeInTheDocument(); // <-- part of the conditional App content
                expect(getByTestId('config-provider')).toBeInTheDocument(); // <-- always there
                expect(getByTestId('auth-provider')).toBeInTheDocument(); // <-- always there
                expect(getByTestId('basket-provider')).toBeInTheDocument();
                // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
                expect(getByTestId('basket-provider')).toHaveAttribute('data-store-context', 'present');
            });
        });

        it.skip('should fall back to AuthContext default value when clientAuth is undefined', async () => {
            const { AuthContext } = await import('@/providers/auth');

            const mockInitialAuth: PublicSessionData = {
                customerId: 'initial-customer',
                userType: 'guest',
            };

            // Simulate the context having a default value
            // In tests, we can wrap with a provider to override the default
            const TestApp = (props: any) => (
                <AuthContext.Provider value={mockInitialAuth}>
                    <App {...props} />
                </AuthContext.Provider>
            );

            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: TestApp,
                    loader: () => ({
                        clientAuth: undefined, // No auth from loader, should fall back to context default
                        basketSnapshot: null,
                        appConfig: mockConfig,
                        site: mockSite,
                    }),
                },
            ]);

            const { getByTestId } = render(<Stub initialEntries={['/']} />);

            await waitFor(() => {
                expect(getByTestId('auth-provider')).toBeInTheDocument();
            });
        });

        it('should use window.__APP_CONFIG__ when serverData.appConfig is not available', async () => {
            // Set window.__APP_CONFIG__ as fallback
            (window as any).__APP_CONFIG__ = mockConfig;

            // Create i18next instance for this test's loader
            const i18next = await import('i18next');
            const { initReactI18next } = await import('react-i18next');
            const testI18nInstance = i18next.default.createInstance();
            await testI18nInstance.use(initReactI18next).init({
                lng: 'en-US',
                fallbackLng: 'en-US',
                resources: { en: { translation: {} } },
            });

            const Stub = createRoutesStub([
                {
                    id: 'root',
                    path: '/',
                    Component: AppWithLayout,
                    loader: () => ({
                        clientAuth: {
                            customerId: 'test-customer',
                            userType: 'registered',
                        },
                        basketSnapshot: null,
                        locale: 'en-US',
                        currency: 'USD',
                        site: mockSite,
                        getI18next: () => testI18nInstance,
                        // appConfig not in loader data
                    }),
                },
            ]);

            const { getByTestId } = render(<Stub initialEntries={['/']} />);

            await waitFor(() => {
                expect(getByTestId('config-provider')).toBeInTheDocument();
            });

            // Cleanup
            delete (window as any).__APP_CONFIG__;
        });

        describe('BackNavigationRevalidator', () => {
            it('calls revalidate once when hybrid is enabled and navigation type is back_forward', async () => {
                const revalidateMock = vi.fn();
                const reactRouter = await import('react-router');
                vi.spyOn(reactRouter, 'useRevalidator').mockReturnValue({
                    state: 'idle',
                    revalidate: revalidateMock,
                } as ReturnType<typeof reactRouter.useRevalidator>);

                vi.stubGlobal('performance', {
                    getEntriesByType: (type: string) => (type === 'navigation' ? [{ type: 'back_forward' }] : []),
                } as unknown as Performance);

                const i18next = await import('i18next');
                const { initReactI18next } = await import('react-i18next');
                const testI18nInstance = i18next.default.createInstance();
                await testI18nInstance.use(initReactI18next).init({
                    lng: 'en-US',
                    fallbackLng: 'en-US',
                    resources: { 'en-US': { translation: {} } },
                });

                const appConfigWithHybrid = { ...mockConfig, hybrid: { enabled: true } };

                const Stub = createRoutesStub([
                    {
                        id: 'root',
                        path: '/',
                        Component: AppWithLayout,
                        loader: () => ({
                            auth: () => ({
                                access_token: 'test-token',
                                customer_id: 'test-customer',
                                userType: 'registered',
                            }),
                            basket: { basketId: 'test-basket', productItems: [] },
                            appConfig: appConfigWithHybrid,
                            locale: 'en-US',
                            currency: 'USD',
                            site: mockSite,
                            getI18next: () => testI18nInstance,
                        }),
                    },
                ]);

                render(<Stub initialEntries={['/']} />);

                await waitFor(() => {
                    expect(revalidateMock).toHaveBeenCalledTimes(1);
                });

                vi.unstubAllGlobals();
                vi.restoreAllMocks();
            });

            it('does not call revalidate when navigation type is not back_forward', async () => {
                const revalidateMock = vi.fn();
                const reactRouter = await import('react-router');
                vi.spyOn(reactRouter, 'useRevalidator').mockReturnValue({
                    state: 'idle',
                    revalidate: revalidateMock,
                } as ReturnType<typeof reactRouter.useRevalidator>);

                vi.stubGlobal('performance', {
                    getEntriesByType: (type: string) => (type === 'navigation' ? [{ type: 'navigate' }] : []),
                } as unknown as Performance);

                const i18next = await import('i18next');
                const { initReactI18next } = await import('react-i18next');
                const testI18nInstance = i18next.default.createInstance();
                await testI18nInstance.use(initReactI18next).init({
                    lng: 'en-US',
                    fallbackLng: 'en-US',
                    resources: { 'en-US': { translation: {} } },
                });

                const appConfigWithHybrid = { ...mockConfig, hybrid: { enabled: true } };

                const Stub = createRoutesStub([
                    {
                        id: 'root',
                        path: '/',
                        Component: AppWithLayout,
                        loader: () => ({
                            auth: () => ({
                                access_token: 'test-token',
                                customer_id: 'test-customer',
                                userType: 'registered',
                            }),
                            basket: { basketId: 'test-basket', productItems: [] },
                            appConfig: appConfigWithHybrid,
                            locale: 'en-US',
                            currency: 'USD',
                            site: mockSite,
                            getI18next: () => testI18nInstance,
                        }),
                    },
                ]);

                const { getByTestId } = render(<Stub initialEntries={['/']} />);

                await waitFor(() => {
                    expect(getByTestId('page-designer-provider')).toBeInTheDocument();
                });

                expect(revalidateMock).not.toHaveBeenCalled();

                vi.unstubAllGlobals();
                vi.restoreAllMocks();
            });

            it('does not call revalidate when hybrid is disabled', async () => {
                const revalidateMock = vi.fn();
                const reactRouter = await import('react-router');
                vi.spyOn(reactRouter, 'useRevalidator').mockReturnValue({
                    state: 'idle',
                    revalidate: revalidateMock,
                } as ReturnType<typeof reactRouter.useRevalidator>);

                vi.stubGlobal('performance', {
                    getEntriesByType: (type: string) => (type === 'navigation' ? [{ type: 'back_forward' }] : []),
                } as unknown as Performance);

                const i18next = await import('i18next');
                const { initReactI18next } = await import('react-i18next');
                const testI18nInstance = i18next.default.createInstance();
                await testI18nInstance.use(initReactI18next).init({
                    lng: 'en-US',
                    fallbackLng: 'en-US',
                    resources: { 'en-US': { translation: {} } },
                });

                const Stub = createRoutesStub([
                    {
                        id: 'root',
                        path: '/',
                        Component: AppWithLayout,
                        loader: () => ({
                            auth: () => ({
                                access_token: 'test-token',
                                customer_id: 'test-customer',
                                userType: 'registered',
                            }),
                            basket: { basketId: 'test-basket', productItems: [] },
                            appConfig: mockConfig,
                            locale: 'en-US',
                            currency: 'USD',
                            site: mockSite,
                            getI18next: () => testI18nInstance,
                        }),
                    },
                ]);

                const { getByTestId } = render(<Stub initialEntries={['/']} />);

                await waitFor(() => {
                    expect(getByTestId('page-designer-provider')).toBeInTheDocument();
                });

                expect(revalidateMock).not.toHaveBeenCalled();

                vi.unstubAllGlobals();
                vi.restoreAllMocks();
            });
        });
    });

    describe('loader function', () => {
        // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
        it('returns shell data while the selected-store profile read is held', async () => {
            const { resolveSelectedStore } = await import(
                '@/extensions/store-locator/lib/resolve-selected-store.server'
            );
            let release!: (value: Awaited<ReturnType<typeof resolveSelectedStore>>) => void;
            vi.mocked(resolveSelectedStore).mockReturnValueOnce(
                new Promise((resolve) => {
                    release = resolve;
                })
            );
            let returned = false;
            const pending = loader({
                context: createLoaderContext(),
                request: new Request('http://localhost/'),
                url: new URL('http://localhost/'),
                params: {},
                pattern: '/',
            }).then((result) => {
                returned = true;
                return result;
            });
            try {
                await new Promise((resolve) => setTimeout(resolve, 25));
                expect(returned).toBe(true);
            } finally {
                release({ selectedStoreInfo: resolvedStore, store: null, error: null });
                await pending;
            }
        });

        describe('late-401 recover flag', () => {
            // Holds the selected-store read, runs the loader with the given recover cookie, and reports whether
            // the loader returned (true) or kept awaiting the read (false) before the read was released.
            async function loaderReturnsWhileReadHeld(cookie: string): Promise<boolean> {
                const { resolveSelectedStore } = await import(
                    '@/extensions/store-locator/lib/resolve-selected-store.server'
                );
                let release!: (value: Awaited<ReturnType<typeof resolveSelectedStore>>) => void;
                vi.mocked(resolveSelectedStore).mockReturnValueOnce(
                    new Promise((resolve) => {
                        release = resolve;
                    })
                );
                let returned = false;
                const pending = loader({
                    context: createLoaderContext(),
                    request: new Request('http://localhost/', { headers: { cookie } }),
                    url: new URL('http://localhost/'),
                    params: {},
                    pattern: '/',
                }).then((result) => {
                    returned = true;
                    return result;
                });
                try {
                    await new Promise((resolve) => setTimeout(resolve, 25));
                    return returned;
                } finally {
                    release({ selectedStoreInfo: resolvedStore, store: null, error: null });
                    await pending;
                }
            }

            it('uses the cookie name the server resolves for the active site', () => {
                expect(getStoreRecoverCookieName(mockSiteObject.id)).toBe(
                    getCookieNameWithSiteId(STORE_RECOVER_COOKIE, createLoaderContext())
                );
            });

            it('awaits the selected-store read when the flag is set for the active site', async () => {
                expect(await loaderReturnsWhileReadHeld(`${getStoreRecoverCookieName(mockSiteObject.id)}=1`)).toBe(
                    false
                );
            });

            it('does not await the read for a flag set by another site on the same host', async () => {
                expect(await loaderReturnsWhileReadHeld(`${getStoreRecoverCookieName('OtherSite')}=1`)).toBe(true);
            });

            it('does not await the read for the legacy unsuffixed flag', async () => {
                expect(await loaderReturnsWhileReadHeld(`${STORE_RECOVER_COOKIE}=1`)).toBe(true);
            });
        });
        // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
        it('should return clientAuth and other loader data', async () => {
            const { mockI18nContext } = await import('@salesforce/storefront-next-runtime/i18n');
            const i18next = await import('i18next');
            const { initReactI18next } = await import('react-i18next');
            const resources = await import('@/locales');

            // Set up i18next context
            const testInstance = i18next.default.createInstance();
            await testInstance.use(initReactI18next).init({
                lng: 'en-US',
                fallbackLng: 'en-US',
                resources: resources.default,
                interpolation: {
                    escapeValue: false,
                },
            });

            const context = createLoaderContext();
            mockI18nContext(context, { locale: 'en-US', instance: testInstance });

            const result = (await loader({
                context,
                request: new Request('http://localhost'),
                url: new URL('http://localhost'),
                params: {},
                pattern: '/',
            })) as any;

            expect(result).toHaveProperty('basketSnapshot', null);

            // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
            expect(await result.selectedStoreResolution).toMatchObject({
                selectedStoreInfo: resolvedStore,
            });
            // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
            expect(result).toHaveProperty('clientAuth');
            expect(result).toHaveProperty('appConfig');
            expect(result).toHaveProperty('locale');
            expect(result.homeStorePromptDismissed).toBe(false); /** @sfdc-extension-line SFDC_EXT_STORE_LOCATOR */
            expect(result).toHaveProperty('getI18next');
            expect(typeof result.clientAuth).toBe('object');
            expect(typeof result.getI18next).toBe('function');
            expect(result.locale).toEqual(expectedLoaderLocale);
        });

        it('should return clientAuth with non-sensitive session data', async () => {
            const { mockI18nContext } = await import('@salesforce/storefront-next-runtime/i18n');
            const i18next = await import('i18next');
            const { initReactI18next } = await import('react-i18next');
            const resources = await import('@/locales');

            const mockClientAuth: PublicSessionData = {
                customerId: 'test-customer',
                userType: 'registered',
            };

            // Set up i18next context
            const testInstance = i18next.default.createInstance();
            await testInstance.use(initReactI18next).init({
                lng: 'en-US',
                fallbackLng: 'en-US',
                resources: resources.default,
                interpolation: {
                    escapeValue: false,
                },
            });

            const context = createLoaderContext({ authSession: mockClientAuth });
            // This test covers public serialization, independently of the selected auth middleware's storage.
            const authServer = await import('@/middlewares/auth.server');
            vi.spyOn(authServer, 'getAuth').mockReturnValue({ ...mockClientAuth, accessToken: 'private-token' });
            mockI18nContext(context, { locale: 'en-US', instance: testInstance });

            const result = (await loader({
                context,
                request: new Request('http://localhost'),
                url: new URL('http://localhost'),
                params: {},
                pattern: '/',
            })) as any;

            // clientAuth should contain only non-sensitive fields
            expect(result.clientAuth).toEqual(expect.objectContaining(mockClientAuth));
            expect(result.clientAuth).not.toHaveProperty('accessToken');
            expect(result.clientAuth).not.toHaveProperty('refreshToken');
            expect(result.appConfig).toBeDefined();
            expect(result.locale).toEqual(expectedLoaderLocale);
            expect(typeof result.getI18next).toBe('function');
        });

        it('should throw error when i18next data is not found in context', async () => {
            const context = createLoaderContext({ skipI18next: true });
            // Simulate server environment so getTranslation() checks context instead of falling back to global i18next
            const savedWindow = global.window;
            // @ts-expect-error — simulate server
            delete global.window;

            await expect(
                loader({
                    context,
                    request: new Request('http://localhost'),
                    params: {},
                    pattern: '/',
                    url: new URL('http://localhost'),
                })
            ).rejects.toThrow('i18next data not found in context. Ensure i18next middleware runs before loaders.');

            global.window = savedWindow;
        });

        it('should return pageDesignerMode as EDIT when mode=EDIT is in URL', async () => {
            const { mockI18nContext } = await import('@salesforce/storefront-next-runtime/i18n');
            const i18next = await import('i18next');
            const { initReactI18next } = await import('react-i18next');
            const resources = await import('@/locales');

            const testInstance = i18next.default.createInstance();
            void testInstance.use(initReactI18next).init({
                lng: 'en',
                fallbackLng: 'en',
                resources: resources.default,
                interpolation: {
                    escapeValue: false,
                },
            });

            const context = createLoaderContext();
            mockI18nContext(context, { locale: 'en', instance: testInstance });

            const result = (await loader({
                context,
                request: new Request('http://localhost?mode=EDIT'),
                url: new URL('http://localhost?mode=EDIT'),
                params: {},
                pattern: '/',
            })) as any;

            expect(result.pageDesignerMode).toBe('EDIT');
        });

        it('should return pageDesignerMode as PREVIEW when mode=PREVIEW is in URL', async () => {
            const { mockI18nContext } = await import('@salesforce/storefront-next-runtime/i18n');
            const i18next = await import('i18next');
            const { initReactI18next } = await import('react-i18next');
            const resources = await import('@/locales');

            const testInstance = i18next.default.createInstance();
            void testInstance.use(initReactI18next).init({
                lng: 'en',
                fallbackLng: 'en',
                resources: resources.default,
                interpolation: {
                    escapeValue: false,
                },
            });

            const context = createLoaderContext();
            mockI18nContext(context, { locale: 'en', instance: testInstance });

            const result = (await loader({
                context,
                request: new Request('http://localhost?mode=PREVIEW'),
                url: new URL('http://localhost?mode=PREVIEW'),
                params: {},
                pattern: '/',
            })) as any;

            expect(result.pageDesignerMode).toBe('PREVIEW');
        });

        it('should return pageDesignerMode as undefined when no mode parameter is in URL', async () => {
            const { mockI18nContext } = await import('@salesforce/storefront-next-runtime/i18n');
            const i18next = await import('i18next');
            const { initReactI18next } = await import('react-i18next');
            const resources = await import('@/locales');

            const testInstance = i18next.default.createInstance();
            void testInstance.use(initReactI18next).init({
                lng: 'en',
                fallbackLng: 'en',
                resources: resources.default,
                interpolation: {
                    escapeValue: false,
                },
            });

            const context = createLoaderContext();
            mockI18nContext(context, { locale: 'en', instance: testInstance });

            const result = (await loader({
                context,
                request: new Request('http://localhost'),
                url: new URL('http://localhost'),
                params: {},
                pattern: '/',
            })) as any;

            expect(result.pageDesignerMode).toBeUndefined();
        });
    });

    describe('middleware exports', () => {
        // @sfdc-extension-block-start SFDC_EXT_AUTH_SESSIONS
        it('isolates session cookies after app config and before cookie readers', async () => {
            const { middleware } = await import('./root');
            const { sitesMiddlewareLazy } = await import('@salesforce/storefront-next-runtime/data-store');
            const { default: sessionGuard } = await import('@/extensions/auth-sessions/lib/session-guard.server');
            const { appConfigMiddlewareServer } = await import('@/middlewares/app-config.server');
            const { default: auth } = await import('@/middlewares/auth.server');
            const { siteContextMiddleware } = await import('@/middlewares/site-context.server');

            const config = middleware.indexOf(appConfigMiddlewareServer);
            const guard = middleware.indexOf(sessionGuard);
            expect(config).toBeGreaterThanOrEqual(0);
            expect(guard).toBeGreaterThan(config);
            expect(middleware.indexOf(sitesMiddlewareLazy)).toBeGreaterThan(guard);
            expect(middleware.indexOf(siteContextMiddleware)).toBeGreaterThan(guard);
            expect(middleware.indexOf(auth)).toBeGreaterThan(guard);
        });
        // @sfdc-extension-block-end SFDC_EXT_AUTH_SESSIONS

        it('should export server middleware array', async () => {
            const { middleware } = await import('./root');
            expect(Array.isArray(middleware)).toBe(true);
            expect(middleware.length).toBeGreaterThan(0);
        });

        it('should export client middleware array', async () => {
            const { clientMiddleware } = await import('./root');
            expect(Array.isArray(clientMiddleware)).toBe(true);
            expect(clientMiddleware.length).toBeGreaterThan(0);
        });
    });

    describe('shouldRevalidate export', () => {
        // The policy itself is covered by src/lib/revalidation/routes/root.test.ts. Here we only
        // assert root wires up that exact function, so the behavior isn't re-tested at the route.
        it('re-exports the shared root revalidation policy', async () => {
            const { shouldRevalidate } = await import('./root');
            const { shouldRevalidate: shouldRevalidateRoot } = await import('@/lib/revalidation/routes/root');
            expect(shouldRevalidate).toBe(shouldRevalidateRoot);
        });
    });

    describe('meta function', () => {
        function buildMetaArgs(loaderData: any, error?: unknown) {
            return {
                data: loaderData,
                loaderData,
                error,
                location: { pathname: '/', search: '', hash: '', state: null, key: 'default' },
                matches: [] as any,
                params: {},
            } as Parameters<typeof meta>[0];
        }

        it('returns seoMeta from loaderData when present', () => {
            const seoMeta = [{ tagName: 'link', rel: 'canonical', href: 'https://example.com/' }];
            const result = meta(buildMetaArgs({ seoMeta }));
            expect(result).toEqual(seoMeta);
        });

        it('returns empty array when loaderData is undefined', () => {
            const result = meta(buildMetaArgs(undefined));
            expect(result).toEqual([]);
        });

        it('returns empty array when seoMeta is not in loaderData', () => {
            const result = meta(buildMetaArgs({}));
            expect(result).toEqual([]);
        });

        it.each([403, 404, 410])('returns noindex,nofollow without canonical/hreflang for a %i error', (status) => {
            const seoMeta = [{ tagName: 'link', rel: 'canonical', href: 'https://example.com/missing' }];
            const result = meta(buildMetaArgs({ seoMeta }, new UNSAFE_ErrorResponseImpl(status, 'Error', null)));
            expect(result).toEqual([{ name: 'robots', content: 'noindex,nofollow' }]);
        });

        it.each([400, 401, 429, 500, 503])('keeps seoMeta and stays indexable for a %i error', (status) => {
            const seoMeta = [{ tagName: 'link', rel: 'canonical', href: 'https://example.com/' }];
            const result = meta(buildMetaArgs({ seoMeta }, new UNSAFE_ErrorResponseImpl(status, 'Error', null)));
            expect(result).toEqual(seoMeta);
        });

        it('keeps seoMeta for a thrown non-response error', () => {
            const seoMeta = [{ tagName: 'link', rel: 'canonical', href: 'https://example.com/' }];
            expect(meta(buildMetaArgs({ seoMeta }, new Error('boom')))).toEqual(seoMeta);
        });
    });
});
