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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, Link, Outlet, RouterProvider, useLoaderData } from 'react-router';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import ContextDegradedBanner from '@/extensions/store-locator/components/context-degraded-banner';
import { useContextDegraded } from '@/hooks/use-context-degraded';
import { shouldRevalidate } from '@/lib/revalidation/routes/root';
import type { PublicContextReadiness } from '@/lib/auth/context-readiness.server';

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: () => ({ features: { shopperContext: { enabled: true, storeSelectionEnabled: true } } }),
}));

/** Stands in for the header: its search suggestions are off while `useContextDegraded()` is true. */
function SuggestionsProbe() {
    return <p data-testid="suggestions">{useContextDegraded() ? 'suggestions off' : 'suggestions on'}</p>;
}

function Shell() {
    const { contextReadiness } = useLoaderData() as { contextReadiness: PublicContextReadiness };
    return (
        <>
            <SuggestionsProbe />
            {contextReadiness.status === 'degraded' && <ContextDegradedBanner />}
            <Link to="/p/shirt">product</Link> <Link to="/search">search</Link>
            <Outlet />
        </>
    );
}

describe('degraded readiness across client navigation', () => {
    it('follows ready → degraded → recovered without a document reload', async () => {
        // The page the server renders for each URL decides readiness, as a real `.data` request would.
        const readinessByPath: Record<string, PublicContextReadiness> = {
            '/': { status: 'ready' },
            '/p/shirt': { status: 'degraded', kind: 'transient' },
            '/search': { status: 'ready' },
        };
        let pathname = '/';
        const router = createMemoryRouter(
            [
                {
                    id: 'root',
                    path: '/',
                    loader: () => ({ contextReadiness: readinessByPath[pathname] }),
                    shouldRevalidate: (args) => {
                        pathname = args.nextUrl.pathname;
                        return shouldRevalidate(args);
                    },
                    Component: Shell,
                    children: [
                        { index: true, element: <p>home</p> },
                        { path: 'p/shirt', element: <p>product</p> },
                        { path: 'search', element: <p>search results</p> },
                    ],
                },
            ],
            { initialEntries: ['/'] }
        );
        render(
            <AllProvidersWrapper>
                <RouterProvider router={router} />
            </AllProvidersWrapper>
        );

        expect(await screen.findByTestId('suggestions')).toHaveTextContent('suggestions on');
        expect(screen.queryByRole('region')).not.toBeInTheDocument();

        await router.navigate('/p/shirt');
        expect(await screen.findByRole('region', { name: 'Store-specific information is unavailable.' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
        expect(screen.getByTestId('suggestions')).toHaveTextContent('suggestions off');

        await router.navigate('/search');
        await vi.waitFor(() => expect(screen.queryByRole('region')).not.toBeInTheDocument());
        expect(screen.getByTestId('suggestions')).toHaveTextContent('suggestions on');
    });
});
