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
import React from 'react';
import { vi, expect, test, describe, afterEach } from 'vitest';
import { composeStories } from '@storybook/react-vite';
import * as ProductViewStories from './product-view.stories';
import { render, cleanup, within } from '@testing-library/react';

function normalizeReactIds(element: Element): Element {
    const clone = element.cloneNode(true) as Element;
    for (const element of [clone, ...clone.querySelectorAll('*')]) {
        for (const attribute of element.getAttributeNames()) {
            const value = element.getAttribute(attribute);
            if (value) element.setAttribute(attribute, value.replace(/_r_[a-z0-9]+_/g, '__react-id__'));
        }
    }
    return clone;
}

// Mock useItemFetcher
vi.mock('@/hooks/use-item-fetcher', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/hooks/use-item-fetcher')>()),
    useItemFetcherLoading: () => false,
    useItemFetcher: () => ({ Form: (props: any) => <form {...props} />, state: 'idle', submit: vi.fn() }),
}));

// Mock ExpressPayments to avoid Suspense fallback in snapshots
vi.mock('@/components/checkout/components/express-payments', () => ({
    default: () => null, // Don't render ExpressPayments in snapshots
}));

// Mock react-router for useFetcher called directly in useProductActions
const fetcherMock = {
    data: null,
    state: 'idle',
    submit: vi.fn(),
    Form: (props: any) => <form {...props} />,
    load: vi.fn(),
};

vi.mock('react-router', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router')>();
    return {
        ...actual,
        useFetcher: () => fetcherMock,
        useFormAction: () => '.',
        useFetchers: () => [],
        useNavigate: () => vi.fn(),
        useLocation: () => ({ pathname: '/', search: '', hash: '', state: null, key: 'test' }),
        useNavigation: () => ({
            state: 'idle',
            location: { pathname: '/', search: '', hash: '', state: null, key: 'test' },
        }),
        useSearchParams: () => [new URLSearchParams(), vi.fn()],
        useResolvedPath: () => ({ pathname: '/', search: '', hash: '' }),
        useHref: () => '/',
        useRouteLoaderData: () => undefined,
        Link: ({
            to,
            children,
            preventScrollReset: _preventScrollReset,
            relative: _relative,
            replace: _replace,
            state: _state,
            viewTransition: _viewTransition,
            ...rest
        }: any) => (
            <a href={to} {...rest}>
                {children}
            </a>
        ),
        NavLink: ({
            to,
            children,
            preventScrollReset: _preventScrollReset,
            relative: _relative,
            replace: _replace,
            state: _state,
            viewTransition: _viewTransition,
            ...rest
        }: any) => (
            <a href={to} {...rest}>
                {children}
            </a>
        ),
    };
});

// BOPIS contributors use selector-based store access. Keep the selected values
// stable so the contributor registration effects do not re-register on render.
const { storeLocatorState } = vi.hoisted(() => ({
    storeLocatorState: {
        isOpen: false,
        open: () => {},
        selectedStoreInfo: null,
    },
}));

vi.mock('@/extensions/store-locator/providers/store-locator', () => ({
    useOptionalStoreLocatorApi: () => undefined,
    useSelectedStoreSource: () => null,
    useLateAuthRecovery: () => () => {},
    useStoreLocator: (selector: (state: typeof storeLocatorState) => unknown) => selector(storeLocatorState),
}));

// Mock useWishlistActions, useIsInWishlist, and useWishlistLoader
vi.mock('@/providers/wishlist', () => ({
    useWishlistActions: () => ({
        addItem: vi.fn(),
        removeItem: vi.fn(),
    }),
    useIsInWishlist: () => false,
    useWishlistLoader: () => vi.fn(),
}));

const composed = composeStories(ProductViewStories);

afterEach(() => {
    cleanup();
});

describe('ProductView stories snapshot', () => {
    for (const [storyName, Story] of Object.entries(composed)) {
        test(`${storyName} story renders and matches snapshot`, async () => {
            const { container } = render(<Story />);
            // A vertical may lazy-load its product view; snapshot the loaded product, not its skeleton.
            await within(container).findByRole('heading', { level: 1 });
            const snapshotElement = normalizeReactIds(container.firstElementChild as Element);
            expect(snapshotElement).toMatchSnapshot();
        });
    }
});
