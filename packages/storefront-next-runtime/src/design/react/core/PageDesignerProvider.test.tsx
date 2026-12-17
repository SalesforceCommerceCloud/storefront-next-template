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
import { useContext } from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, cleanup, screen, act, waitFor } from '@testing-library/react';
import { PreviewContext } from './PreviewContext';

const { notifyClientRouteChangedMock } = vi.hoisted(() => ({ notifyClientRouteChangedMock: vi.fn() }));

// Mock the lazy-loaded context modules with lightweight test doubles that
// expose the props they receive so we can assert them, and unmount cleanly
// so we can assert mount/unmount transitions.
vi.mock('../context/PreviewContext', () => ({
    PreviewProvider: vi.fn(({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) => (
        <PreviewContext.Provider
            value={{
                isPreviewMode: true,
                isConnected: false,
                notifyClientRouteChanged: notifyClientRouteChangedMock,
            }}>
            <div data-testid="preview-provider" data-props={JSON.stringify(props)}>
                {children}
            </div>
        </PreviewContext.Provider>
    )),
}));

vi.mock('../context/DesignContext', () => ({
    DesignProvider: vi.fn(({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) => (
        <div data-testid="design-provider" data-props={JSON.stringify(props)}>
            {children}
        </div>
    )),
}));

vi.mock('./modeDetection', () => ({
    isDesignModeActive: vi.fn(() => false),
    isPreviewModeActive: vi.fn(() => false),
}));

const { preserveCleanupMock } = vi.hoisted(() => ({ preserveCleanupMock: vi.fn() }));
vi.mock('./pageDesignerUrl', () => ({
    PD_TOKEN_QUERY_PARAM: 'pdToken',
    stripPageDesignerParams: (url: string) => url,
}));
vi.mock('./patchApisForPageDesignerParams', () => ({
    patchApisForPageDesignerParams: vi.fn(() => preserveCleanupMock),
}));

import { createReactAdapter } from './adapter';
import { ComponentRegistry } from '../../registry';
import { PageDesignerProvider, PageDesignerContext, usePageDesignerMode, useRegistry } from './PageDesignerProvider';
import { patchApisForPageDesignerParams } from './patchApisForPageDesignerParams';
import { isDesignModeActive, isPreviewModeActive } from './modeDetection';
import { SiteProvider } from '../../../site-context/site-context';
import type { Locale, Site } from '../../../site-context/types';

const asMock = <T,>(fn: T) => fn as unknown as ReturnType<typeof vi.fn>;

const Child = () => <div data-testid="child">child</div>;

const readContextValue = () => {
    let seen: { isDesignMode: boolean; isPreviewMode: boolean; registry: unknown } | undefined;
    const Probe = () => {
        seen = useContext(PageDesignerContext);
        return null;
    };
    return { Probe, get: () => seen };
};

const testRegistry = new ComponentRegistry<unknown, unknown>({ adapter: createReactAdapter() });
const replacementRegistry = new ComponentRegistry<unknown, unknown>({ adapter: createReactAdapter() });

describe('PageDesignerProvider', () => {
    beforeEach(() => {
        asMock(isDesignModeActive).mockReturnValue(false);
        asMock(isPreviewModeActive).mockReturnValue(false);
        notifyClientRouteChangedMock.mockClear();
    });

    afterEach(() => {
        cleanup();
        vi.clearAllMocks();
    });

    describe('no active mode', () => {
        it('renders children directly without mounting either provider', () => {
            render(
                <PageDesignerProvider clientId="test-client" targetOrigin="https://host.example.com">
                    <Child />
                </PageDesignerProvider>
            );

            expect(screen.getByTestId('child')).toBeTruthy();
            expect(screen.queryByTestId('preview-provider')).toBeNull();
            expect(screen.queryByTestId('design-provider')).toBeNull();
        });

        it('reports both modes as false via usePageDesignerMode', () => {
            let seen: { isDesignMode: boolean; isPreviewMode: boolean } | undefined;
            const Probe = () => {
                seen = usePageDesignerMode();
                return null;
            };

            render(
                <PageDesignerProvider clientId="test-client" targetOrigin="https://host.example.com">
                    <Probe />
                </PageDesignerProvider>
            );

            expect(seen).toEqual({ isDesignMode: false, isPreviewMode: false, registry: null });
        });

        it('uses the default null registry outside the provider when storefront mode renders no context', () => {
            let seen: unknown;
            const Probe = () => {
                seen = useRegistry();
                return null;
            };

            render(
                <PageDesignerProvider clientId="test-client" targetOrigin="https://host.example.com">
                    <Probe />
                </PageDesignerProvider>
            );

            expect(seen).toBeNull();
        });
    });

    describe('mode from prop', () => {
        it('mounts DesignProvider when mode="EDIT"', async () => {
            render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode="EDIT"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId('design-provider')).toBeTruthy();
            expect(screen.queryByTestId('preview-provider')).toBeNull();
        });

        it('mounts PreviewProvider when mode="PREVIEW"', async () => {
            render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode="PREVIEW"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId('preview-provider')).toBeTruthy();
            expect(screen.queryByTestId('design-provider')).toBeNull();
        });

        it.each(['EDIT', 'PREVIEW'] as const)('allows mode="%s" without a registry', async (mode) => {
            const { Probe, get } = readContextValue();
            let registryFromHook: unknown;
            const RegistryProbe = () => {
                registryFromHook = useRegistry();
                return null;
            };

            render(
                <PageDesignerProvider clientId="test-client" targetOrigin="https://host.example.com" mode={mode}>
                    <Probe />
                    <RegistryProbe />
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId(mode === 'EDIT' ? 'design-provider' : 'preview-provider')).toBeTruthy();
            expect(screen.getByTestId('child')).toBeTruthy();
            expect(get()).toEqual({ isDesignMode: mode === 'EDIT', isPreviewMode: mode === 'PREVIEW', registry: null });
            expect(registryFromHook).toBeNull();
        });

        it('exposes isDesignMode=true via context in EDIT mode', async () => {
            const { Probe, get } = readContextValue();

            render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode="EDIT"
                    registry={testRegistry}>
                    <Probe />
                </PageDesignerProvider>
            );

            await screen.findByTestId('design-provider');
            expect(get()).toEqual({ isDesignMode: true, isPreviewMode: false, registry: testRegistry });
        });

        it('exposes isPreviewMode=true via context in PREVIEW mode', async () => {
            const { Probe, get } = readContextValue();

            render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode="PREVIEW"
                    registry={testRegistry}>
                    <Probe />
                </PageDesignerProvider>
            );

            await screen.findByTestId('preview-provider');
            expect(get()).toEqual({ isDesignMode: false, isPreviewMode: true, registry: testRegistry });
        });

        it('plumbs messaging props (targetOrigin, clientId, usid, timeouts, logger) to PreviewProvider', async () => {
            const clientLogger = vi.fn();

            render(
                <PageDesignerProvider
                    clientId="probe-client"
                    targetOrigin="https://host.example.com"
                    usid="usid-123"
                    clientLogger={clientLogger}
                    clientConnectionTimeout={45_000}
                    clientConnectionInterval={500}
                    mode="PREVIEW"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            const provider = await screen.findByTestId('preview-provider');
            const props = JSON.parse(provider.getAttribute('data-props') ?? '{}');

            expect(props).toMatchObject({
                targetOrigin: 'https://host.example.com',
                clientId: 'probe-client',
                usid: 'usid-123',
                clientConnectionTimeout: 45_000,
                clientConnectionInterval: 500,
            });
            expect(props).not.toHaveProperty('registry');
        });

        it('replaces the exposed registry without changing an unchanged context identity', async () => {
            const { Probe, get } = readContextValue();
            const view = render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    registry={testRegistry}
                    mode="EDIT">
                    <Probe />
                </PageDesignerProvider>
            );

            await screen.findByTestId('design-provider');
            const first = get();
            expect(first?.registry).toBe(testRegistry);

            view.rerender(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    registry={testRegistry}
                    mode="EDIT">
                    <Probe />
                </PageDesignerProvider>
            );
            expect(get()).toBe(first);

            view.rerender(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    registry={replacementRegistry}
                    mode="EDIT">
                    <Probe />
                </PageDesignerProvider>
            );
            expect(get()?.registry).toBe(replacementRegistry);
            expect(get()).not.toBe(first);
        });
    });

    describe('mode from URL (fallback when prop is undefined)', () => {
        it('mounts DesignProvider when isDesignModeActive() returns true', async () => {
            asMock(isDesignModeActive).mockReturnValue(true);

            render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId('design-provider')).toBeTruthy();
        });

        it('mounts PreviewProvider when isPreviewModeActive() returns true', async () => {
            asMock(isPreviewModeActive).mockReturnValue(true);

            render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId('preview-provider')).toBeTruthy();
        });

        it('prefers the mode prop over the URL-derived value on initial mount', async () => {
            asMock(isPreviewModeActive).mockReturnValue(true);

            render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode="EDIT"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId('design-provider')).toBeTruthy();
            expect(screen.queryByTestId('preview-provider')).toBeNull();
        });
    });

    describe('sticky mode latch', () => {
        it('keeps PreviewProvider mounted when the mode prop becomes undefined (client-side nav dropping ?mode=)', async () => {
            const { rerender } = render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode="PREVIEW"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId('preview-provider')).toBeTruthy();

            rerender(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode={undefined}
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId('preview-provider')).toBeTruthy();
            expect(screen.queryByTestId('design-provider')).toBeNull();
        });

        it('keeps DesignProvider mounted when the mode prop becomes undefined', async () => {
            const { rerender } = render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode="EDIT"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId('design-provider')).toBeTruthy();

            rerender(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode={undefined}
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId('design-provider')).toBeTruthy();
            expect(screen.queryByTestId('preview-provider')).toBeNull();
        });

        it('does not fall back to URL detection on subsequent renders after the latch is set', async () => {
            const { rerender } = render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode="PREVIEW"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId('preview-provider')).toBeTruthy();

            // Simulate a client-side navigation where the URL now says EDIT and the prop is gone.
            // The latch must ignore both — mode is sticky for the session.
            asMock(isDesignModeActive).mockReturnValue(true);
            asMock(isPreviewModeActive).mockReturnValue(false);

            rerender(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode={undefined}
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId('preview-provider')).toBeTruthy();
            expect(screen.queryByTestId('design-provider')).toBeNull();
        });

        it('updates the latch when the mode prop changes from EDIT to PREVIEW', async () => {
            const { rerender } = render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode="EDIT"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(await screen.findByTestId('design-provider')).toBeTruthy();

            act(() => {
                rerender(
                    <PageDesignerProvider
                        clientId="test-client"
                        targetOrigin="https://host.example.com"
                        mode="PREVIEW"
                        registry={testRegistry}>
                        <Child />
                    </PageDesignerProvider>
                );
            });

            expect(await screen.findByTestId('preview-provider')).toBeTruthy();
            expect(screen.queryByTestId('design-provider')).toBeNull();
        });

        it('starts inactive when neither prop nor URL indicate a mode, then latches EDIT once the prop arrives', async () => {
            const { rerender } = render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(screen.queryByTestId('design-provider')).toBeNull();
            expect(screen.queryByTestId('preview-provider')).toBeNull();

            act(() => {
                rerender(
                    <PageDesignerProvider
                        clientId="test-client"
                        targetOrigin="https://host.example.com"
                        mode="EDIT"
                        registry={testRegistry}>
                        <Child />
                    </PageDesignerProvider>
                );
            });

            expect(await screen.findByTestId('design-provider')).toBeTruthy();
        });
    });

    describe('targetOrigin guard', () => {
        it('throws when a mode is active but targetOrigin is missing', () => {
            const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

            expect(() =>
                render(
                    <PageDesignerProvider clientId="test-client" targetOrigin="" mode="PREVIEW" registry={testRegistry}>
                        <Child />
                    </PageDesignerProvider>
                )
            ).toThrow(/targetOrigin is required/);

            spy.mockRestore();
        });

        it('does not throw when no mode is active and targetOrigin is missing', () => {
            expect(() =>
                render(
                    <PageDesignerProvider clientId="test-client" targetOrigin="" registry={testRegistry}>
                        <Child />
                    </PageDesignerProvider>
                )
            ).not.toThrow();
        });
    });

    describe('preview route reporting', () => {
        const noSiteContext = { siteId: undefined, localeId: undefined };
        let navigation = new EventTarget();
        let navigationDescriptor: PropertyDescriptor | undefined;

        beforeEach(() => {
            navigationDescriptor = Object.getOwnPropertyDescriptor(window, 'navigation');
            navigation = new EventTarget();
            Object.defineProperty(window, 'navigation', { configurable: true, value: navigation });
        });

        afterEach(() => {
            if (navigationDescriptor) {
                Object.defineProperty(window, 'navigation', navigationDescriptor);
            } else {
                Reflect.deleteProperty(window, 'navigation');
            }
        });

        it('reports the initial browser URL and subsequent Navigation API entries, preserving search and hash', () => {
            window.history.replaceState({}, '', '/shop/?mode=PREVIEW&pdToken=fake#home');
            render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode="PREVIEW"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            expect(notifyClientRouteChangedMock).toHaveBeenCalledWith(
                new URL('/shop/?mode=PREVIEW&pdToken=fake#home', window.location.origin).href,
                noSiteContext
            );

            act(() => {
                window.history.replaceState({}, '', '/shop/product/abc?color=blue#details');
                navigation.dispatchEvent(new Event('currententrychange'));
            });

            expect(notifyClientRouteChangedMock).toHaveBeenLastCalledWith(
                new URL('/shop/product/abc?color=blue#details', window.location.origin).href,
                noSiteContext
            );
            expect(notifyClientRouteChangedMock).toHaveBeenCalledTimes(2);
        });

        describe('site context', () => {
            const enGB: Locale = { id: 'en-GB', preferredCurrency: 'GBP' };
            const frFR: Locale = { id: 'fr-FR', preferredCurrency: 'EUR' };
            const makeSite = (id: string): Site => ({
                id,
                defaultCurrency: 'GBP',
                defaultLocale: 'en-GB',
                supportedCurrencies: ['GBP', 'EUR'],
                supportedLocales: [enGB, frFR],
            });

            const renderWithSite = (site: Site, locale: Locale) => (
                <SiteProvider site={site} locale={locale} language={locale.id} currency="GBP">
                    <PageDesignerProvider
                        clientId="test-client"
                        targetOrigin="https://host.example.com"
                        mode="PREVIEW"
                        registry={testRegistry}>
                        <Child />
                    </PageDesignerProvider>
                </SiteProvider>
            );

            beforeEach(() => {
                window.history.replaceState({}, '', '/site-a/?mode=PREVIEW');
            });

            it('reports the site and locale with the initial URL', () => {
                render(renderWithSite(makeSite('SiteA'), enGB));

                expect(notifyClientRouteChangedMock).toHaveBeenCalledWith(
                    new URL('/site-a/?mode=PREVIEW', window.location.origin).href,
                    { siteId: 'SiteA', localeId: 'en-GB' }
                );
            });

            it('reports the new site when only the site changes', () => {
                const { rerender } = render(renderWithSite(makeSite('SiteA'), enGB));
                notifyClientRouteChangedMock.mockClear();

                rerender(renderWithSite(makeSite('SiteB'), enGB));

                expect(notifyClientRouteChangedMock).toHaveBeenCalledTimes(1);
                expect(notifyClientRouteChangedMock).toHaveBeenCalledWith(expect.any(String), {
                    siteId: 'SiteB',
                    localeId: 'en-GB',
                });
            });

            it('reports the new locale when only the locale changes', () => {
                const site = makeSite('SiteA');
                const { rerender } = render(renderWithSite(site, enGB));
                notifyClientRouteChangedMock.mockClear();

                rerender(renderWithSite(site, frFR));

                expect(notifyClientRouteChangedMock).toHaveBeenCalledTimes(1);
                expect(notifyClientRouteChangedMock).toHaveBeenCalledWith(expect.any(String), {
                    siteId: 'SiteA',
                    localeId: 'fr-FR',
                });
            });

            it('does not report again for a new site object with the same IDs', () => {
                const { rerender } = render(renderWithSite(makeSite('SiteA'), enGB));
                notifyClientRouteChangedMock.mockClear();

                rerender(renderWithSite(makeSite('SiteA'), { ...enGB }));

                expect(notifyClientRouteChangedMock).not.toHaveBeenCalled();
            });

            it('reports the current site on navigation after a site change', () => {
                const { rerender } = render(renderWithSite(makeSite('SiteA'), enGB));
                rerender(renderWithSite(makeSite('SiteB'), enGB));
                notifyClientRouteChangedMock.mockClear();

                act(() => {
                    window.history.replaceState({}, '', '/site-b/product/abc');
                    navigation.dispatchEvent(new Event('currententrychange'));
                });

                expect(notifyClientRouteChangedMock).toHaveBeenCalledTimes(1);
                expect(notifyClientRouteChangedMock).toHaveBeenCalledWith(
                    new URL('/site-b/product/abc', window.location.origin).href,
                    { siteId: 'SiteB', localeId: 'en-GB' }
                );
            });
        });

        it('reports the initial URL in PREVIEW without a router provider', async () => {
            window.history.replaceState({}, '', '/shop/?mode=PREVIEW');

            render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode="PREVIEW"
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            await screen.findByTestId('preview-provider');
            expect(notifyClientRouteChangedMock).toHaveBeenCalledWith(
                new URL('/shop/?mode=PREVIEW', window.location.origin).href,
                noSiteContext
            );
        });

        it.each(['EDIT', 'runtime'] as const)('does not report routes in %s mode', async (mode) => {
            window.history.replaceState({}, '', '/shop/');
            render(
                <PageDesignerProvider
                    clientId="test-client"
                    targetOrigin="https://host.example.com"
                    mode={mode === 'EDIT' ? 'EDIT' : undefined}
                    registry={testRegistry}>
                    <Child />
                </PageDesignerProvider>
            );

            if (mode === 'EDIT') await screen.findByTestId('design-provider');

            act(() => {
                window.history.replaceState({}, '', '/shop/product/abc');
                navigation.dispatchEvent(new Event('currententrychange'));
            });

            expect(notifyClientRouteChangedMock).not.toHaveBeenCalled();
        });
    });

    describe('URL preservation', () => {
        it('does not install preservation for shopper traffic', () => {
            render(
                <PageDesignerProvider clientId="c" targetOrigin="https://host">
                    <Child />
                </PageDesignerProvider>
            );
            expect(patchApisForPageDesignerParams).not.toHaveBeenCalled();
        });

        it('installs preservation in Page Designer mode and removes it on unmount', async () => {
            const { unmount } = render(
                <PageDesignerProvider clientId="c" targetOrigin="https://host" mode="EDIT">
                    <Child />
                </PageDesignerProvider>
            );
            await waitFor(() =>
                expect(patchApisForPageDesignerParams).toHaveBeenCalledWith(window, { mode: 'EDIT', pdToken: null })
            );
            unmount();
            expect(preserveCleanupMock).toHaveBeenCalled();
        });

        it('does not install preservation when unmounted before the module loads', async () => {
            const { unmount } = render(
                <PageDesignerProvider clientId="c" targetOrigin="https://host" mode="EDIT">
                    <Child />
                </PageDesignerProvider>
            );
            unmount();
            await import('./patchApisForPageDesignerParams');
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(patchApisForPageDesignerParams).not.toHaveBeenCalled();
        });
    });
});
