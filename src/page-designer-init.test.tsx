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
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { PageDesignerInit, PageDesignerRoot } from './page-designer-init';
import { usePageDesignerMode } from '@salesforce/storefront-next-runtime/design/react/core';
import { useBlocker } from 'react-router';
import { AuthContext } from '@/providers/auth';
import type { PublicSessionData } from '@/lib/api/types';

const mockCssImport = vi.fn();

vi.mock(import('@salesforce/storefront-next-runtime/design/styles.css'), () => {
    mockCssImport();

    return { default: {} };
});

const { providerProps, testRegistry } = vi.hoisted(() => ({
    providerProps: vi.fn(),
    testRegistry: { name: 'test-registry' },
}));

vi.mock('@salesforce/storefront-next-runtime/design/react/core', () => ({
    usePageDesignerMode: vi.fn(() => ({ isDesignMode: true })),
    PageDesignerProvider: ({ children, ...props }: PropsWithChildren<Record<string, unknown>>) => {
        providerProps(props);
        return <div data-testid="page-designer-provider">{children}</div>;
    },
}));

vi.mock('@/lib/page-designer/registry', () => ({ registry: testRegistry }));

vi.mock('react-router', () => ({
    href: (path: string) => path,
    useBlocker: vi.fn(),
}));

describe('Page Designer Styles Component', () => {
    beforeEach(() => {
        mockCssImport.mockClear();
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('when in design mode', () => {
        it('should import the Page Designer styles', async () => {
            render(<PageDesignerInit />);

            await waitFor(() => {
                expect(mockCssImport).toHaveBeenCalled();
            });
        });
    });

    describe('when not in design mode', () => {
        it('should not import the Page Designer styles', () => {
            (usePageDesignerMode as Mock).mockReturnValue({ isDesignMode: false });
            render(<PageDesignerInit />);

            expect(mockCssImport).not.toHaveBeenCalled();
        });
    });

    describe('navigation blocking', () => {
        it('should block navigation when in design mode', () => {
            (usePageDesignerMode as Mock).mockReturnValue({ isDesignMode: true });
            render(<PageDesignerInit />);

            expect(useBlocker).toHaveBeenCalledWith(expect.any(Function));

            const blockerFunction = (useBlocker as Mock).mock.calls[0][0];
            expect(blockerFunction()).toBe(true);
        });

        it('should not block navigation when not in design mode', () => {
            (usePageDesignerMode as Mock).mockReturnValue({ isDesignMode: false });
            render(<PageDesignerInit />);

            expect(useBlocker).toHaveBeenCalledWith(expect.any(Function));

            const blockerFunction = (useBlocker as Mock).mock.calls[0][0];
            expect(blockerFunction()).toBe(false);
        });
    });

    describe('PageDesignerRoot', () => {
        const renderWithAuth = (auth: PublicSessionData | undefined, mode?: 'EDIT' | 'PREVIEW') =>
            render(
                <AuthContext.Provider value={auth}>
                    <PageDesignerRoot mode={mode}>
                        <span>content</span>
                    </PageDesignerRoot>
                </AuthContext.Provider>
            );

        it('passes the usid from auth context, the registry and the mode to PageDesignerProvider', () => {
            renderWithAuth({ userType: 'guest', usid: 'usid-1' } as PublicSessionData, 'PREVIEW');

            expect(screen.getByText('content')).toBeTruthy();
            // PageDesignerInit is mounted inside the provider
            expect(useBlocker).toHaveBeenCalledWith(expect.any(Function));
            expect(providerProps).toHaveBeenLastCalledWith({
                clientId: 'storefront-next',
                targetOrigin: '*',
                usid: 'usid-1',
                registry: testRegistry,
                mode: 'PREVIEW',
            });
        });

        it('passes the usid once it is resolved after the first render', () => {
            const view = renderWithAuth({ userType: 'guest' } as PublicSessionData, 'PREVIEW');
            expect(providerProps).toHaveBeenLastCalledWith(expect.objectContaining({ usid: undefined }));

            view.rerender(
                <AuthContext.Provider value={{ userType: 'guest', usid: 'resolved-usid' } as PublicSessionData}>
                    <PageDesignerRoot mode="PREVIEW">
                        <span>content</span>
                    </PageDesignerRoot>
                </AuthContext.Provider>
            );

            expect(providerProps).toHaveBeenLastCalledWith(expect.objectContaining({ usid: 'resolved-usid' }));
        });

        it('passes the usid through when auth clears it again', () => {
            const renderUsid = (usid?: string) => (
                <AuthContext.Provider value={{ userType: 'guest', usid } as PublicSessionData}>
                    <PageDesignerRoot mode="EDIT">
                        <span>content</span>
                    </PageDesignerRoot>
                </AuthContext.Provider>
            );
            const view = render(renderUsid('usid-1'));

            view.rerender(renderUsid(undefined));
            expect(providerProps).toHaveBeenLastCalledWith(expect.objectContaining({ usid: undefined }));
        });

        it('renders without auth context', () => {
            renderWithAuth(undefined);

            expect(screen.getByTestId('page-designer-provider')).toBeTruthy();
            expect(providerProps).toHaveBeenLastCalledWith(
                expect.objectContaining({ usid: undefined, mode: undefined })
            );
        });
    });
});
