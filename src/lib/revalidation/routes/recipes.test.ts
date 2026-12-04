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
import { describe, expect, test, vi } from 'vitest';
import { createMemoryRouter } from 'react-router';
import { resourceRoutes } from '@/route-paths';
import { shouldRevalidate } from './recipes';

describe('recipes shouldRevalidate', () => {
    test('GET nav from /recipes to /recipes/abc returns true (pathname changed)', async () => {
        const loader = vi.fn(() => ({}));
        const router = createMemoryRouter(
            [
                { id: 'page', path: '/recipes', loader, shouldRevalidate, Component: () => null },
                { path: '/recipes/abc', loader, shouldRevalidate, Component: () => null },
            ],
            { initialEntries: ['/recipes'] }
        );
        try {
            await vi.waitFor(() => expect(router.state.initialized).toBe(true));
            const before = loader.mock.calls.length;
            await router.navigate('/recipes/abc');
            expect(loader.mock.calls.length).toBeGreaterThan(before);
        } finally {
            router.dispose();
        }
    });

    test('GET nav within /recipes/abc with ?collection=italian returns false (same pathname)', async () => {
        const loader = vi.fn(() => ({}));
        const router = createMemoryRouter(
            [{ id: 'page', path: '/recipes/abc', loader, shouldRevalidate, Component: () => null }],
            { initialEntries: ['/recipes/abc'] }
        );
        try {
            await vi.waitFor(() => expect(router.state.initialized).toBe(true));
            const before = loader.mock.calls.length;
            await router.navigate('/recipes/abc?collection=italian');
            expect(loader.mock.calls.length).toBe(before);
        } finally {
            router.dispose();
        }
    });

    test('cart mutation action returns false', async () => {
        const loader = vi.fn(() => ({}));
        const router = createMemoryRouter(
            [
                { id: 'page', path: '/recipes', loader, shouldRevalidate, Component: () => null },
                { path: resourceRoutes.cartItemAdd, action: () => ({ success: true }) },
            ],
            { initialEntries: ['/recipes'] }
        );
        try {
            await vi.waitFor(() => expect(router.state.initialized).toBe(true));
            const before = loader.mock.calls.length;
            await router.fetch('mutation', 'page', resourceRoutes.cartItemAdd, {
                formMethod: 'POST',
                formData: new FormData(),
            });
            expect(loader.mock.calls.length).toBe(before);
        } finally {
            router.dispose();
        }
    });

    test('ambient mutation (currency) returns true', async () => {
        const loader = vi.fn(() => ({}));
        const router = createMemoryRouter(
            [
                { id: 'page', path: '/recipes', loader, shouldRevalidate, Component: () => null },
                { path: resourceRoutes.setSiteContext, action: () => ({ success: true }) },
            ],
            { initialEntries: ['/recipes'] }
        );
        try {
            await vi.waitFor(() => expect(router.state.initialized).toBe(true));
            const before = loader.mock.calls.length;
            await router.fetch('mutation', 'page', resourceRoutes.setSiteContext, {
                formMethod: 'POST',
                formData: new FormData(),
            });
            expect(loader.mock.calls.length).toBe(before + 1);
        } finally {
            router.dispose();
        }
    });

    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    test('store qualification mutation (committed native context) returns true', async () => {
        const loader = vi.fn(() => ({}));
        const router = createMemoryRouter(
            [
                { id: 'page', path: '/recipes', loader, shouldRevalidate, Component: () => null },
                {
                    path: resourceRoutes.setSelectedStore,
                    action: () =>
                        Response.json({
                            success: true,
                            effects: { storeSelection: 'committed', nativeContext: 'committed' },
                        }),
                },
            ],
            { initialEntries: ['/recipes'] }
        );
        try {
            await vi.waitFor(() => expect(router.state.initialized).toBe(true));
            const before = loader.mock.calls.length;
            await router.fetch('mutation', 'page', resourceRoutes.setSelectedStore, {
                formMethod: 'POST',
                formData: new FormData(),
            });
            expect(loader.mock.calls.length).toBe(before + 1);
        } finally {
            router.dispose();
        }
    });
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
});
