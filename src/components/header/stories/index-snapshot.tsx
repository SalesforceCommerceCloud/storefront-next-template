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
import { vi, expect, test, describe, afterEach } from 'vitest';
import type { ReactNode } from 'react';

const mockNavigationRoot = {
    id: 'root',
    categories: [
        { id: 'offers', name: 'Offers', slug: 'offers', c_showInMenu: true },
        { id: 'fruit-veg', name: 'Fruit & Veg', slug: 'fruit-veg', c_showInMenu: true },
        { id: 'bakery', name: 'Bakery', slug: 'bakery', c_showInMenu: true },
        { id: 'recipes', name: 'Recipes', slug: 'recipes', c_showInMenu: true },
    ],
};

type MockFormProps = React.PropsWithChildren<Record<string, unknown>>;
type MockLinkProps = React.PropsWithChildren<{ to?: string; href?: string; [key: string]: unknown }>;

const fetcherMock = {
    data: null,
    state: 'idle',

    submit: () => {},
    Form: (props: MockFormProps) => <form {...props}>{props.children}</form>,
};

vi.mock('react-router', async () => ({
    // Real context so hooks that read router state (useContextDegraded) work without a data router.
    UNSAFE_DataRouterStateContext: (await vi.importActual<typeof import('react-router')>('react-router'))
        .UNSAFE_DataRouterStateContext,
    UNSAFE_DataRouterContext: (await import('react')).createContext({}),
    href: (path: string) => path,
    createContext: vi.fn().mockImplementation(() => ({})),
    createCookie: vi.fn().mockImplementation((name) => ({ name, parse: vi.fn(), serialize: vi.fn() })),
    useFetcher: () => fetcherMock,
    useFormAction: () => '.',
    useFetchers: () => [],
    useMatches: () => [{ id: 'root', pathname: '/', params: {}, handle: {} }],

    // Navigation categories for verticals whose header reads the `_app` layout data (grocery department bar).
    useRouteLoaderData: (routeId: string) => (routeId === 'routes/_app' ? { root: mockNavigationRoot } : undefined),
    useNavigate: () => () => {},
    useLocation: () => ({ pathname: '/', search: '', hash: '', state: null, key: 'test' }),
    useNavigation: () => ({
        state: 'idle',
        location: { pathname: '/', search: '', hash: '', state: null, key: 'test' },
    }),
    useSearchParams: () => [new URLSearchParams(), vi.fn()],
    // Add missing Form component
    Form: (props: MockFormProps) => <form {...props}>{props.children}</form>,
    // Add missing createMemoryRouter
    createMemoryRouter: vi.fn().mockImplementation(() => ({
        navigate: vi.fn(),
        state: { location: { pathname: '/', search: '', hash: '', state: null } },
    })),
    Link: (props: MockLinkProps) => {
        const { to, href, children, ...rest } = props ?? {};
        return (
            <a href={to ?? href} {...rest}>
                {children}
            </a>
        );
    },
    NavLink: (props: MockLinkProps) => {
        const { to, href, children, end: _end, caseSensitive: _caseSensitive, ...rest } = props ?? {};
        return (
            <a href={to ?? href} {...rest}>
                {children}
            </a>
        );
    },
    // Synthesize Await's resolved value so the snapshot captures the settled state instead of the suspended
    // fallback. A plain-object `resolve` (the mocked navigation root) passes through; real promises resolve to [].
    Await: ({ resolve, children }: { resolve: unknown; children: (data: unknown) => ReactNode }) =>
        children(resolve && typeof (resolve as Promise<unknown>).then !== 'function' ? resolve : []),
}));
vi.mock('@/components/toast', () => ({
    useToast: () => ({
        addToast: () => {},
    }),
}));
vi.mock('@/extensions/store-locator/providers/store-locator', () => ({
    SelectedStoreBoundary: ({ children }: { children: () => ReactNode }) => children(),
    useStoreLocator: (selector: (store: unknown) => unknown) => {
        const mockStore = {
            selectedStoreInfo: null,
            setSelectedStoreInfo: vi.fn(),
            homeStorePromptDismissed: false,
            setHomeStorePromptDismissed: vi.fn(),
            isOpen: false,
            open: vi.fn(),
            openSelectedStore: vi.fn(),
            config: { radiusUnit: 'km' },
        };
        return selector(mockStore);
    },
    default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@salesforce/storefront-next-runtime/site-context', async (importOriginal) => {
    const actual = await importOriginal<object>();
    return {
        ...actual,
        useSite: vi.fn(() => ({
            site: {
                id: mockSiteObject.id,
                defaultLocale: mockSiteObject.defaultLocale,
                defaultCurrency: mockSiteObject.defaultCurrency,
                supportedLocales: [
                    { id: mockSiteObject.defaultLocale, preferredCurrency: mockSiteObject.defaultCurrency },
                ],
                supportedCurrencies: mockSiteObject.supportedCurrencies,
            },
            locale: mockLocale,
            language: mockSiteObject.defaultLocale,
            currency: mockSiteObject.defaultCurrency,
        })),
    };
});

import { composeStories } from '@storybook/react-vite';

import * as HeaderStories from '@/components/header/stories/index.stories';
import { render, cleanup } from '@testing-library/react';
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { mockConfig, mockLocale, mockSiteObject } from '@/test-utils/config';

const composed = composeStories(HeaderStories);

async function renderStory(Story: React.ComponentType) {
    const content = <ConfigProvider config={mockConfig}><Story /></ConfigProvider>;
    return render(content);
}

afterEach(() => {
    cleanup();
});

describe('Header stories snapshot', () => {
    const snapshotStories = Object.entries(composed).filter(
        ([, Story]) => Story?.parameters?.snapshot !== false
    );

    if (snapshotStories.length === 0) {
        // Every story opted out (e.g., they mount a Suspense/Await tree the harness's
        // vi.mock can't pass through). Vitest fails an empty suite, so register one
        // no-op assertion. Interaction + a11y suites cover these stories.
        test('all stories opt out of snapshot (covered by interaction/a11y)', () => {
            expect(snapshotStories).toEqual([]);
        });
        return;
    }

    for (const [storyName, Story] of snapshotStories) {
        test(`${storyName} story renders and matches snapshot`, async () => {
            const { container } = await renderStory(Story);
            expect(container.firstChild).toMatchSnapshot();
        });
    }
});
