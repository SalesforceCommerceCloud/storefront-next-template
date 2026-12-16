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
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { loader } from './loaders';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockFetchCarouselProducts = vi.fn();
vi.mock('@/components/product-carousel/loaders', () => ({
    fetchCarouselProducts: (...args: unknown[]) => mockFetchCarouselProducts(...args),
}));

vi.mock('@salesforce/storefront-next-runtime/site-context', () => ({
    siteContext: Symbol('siteContext'),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Import after mock so the Symbol identity lines up with what loaders.ts sees.
async function makeContext() {
    const { siteContext } = await import('@salesforce/storefront-next-runtime/site-context');
    return {
        get: (key: symbol) => (key === siteContext ? { currency: 'USD' } : undefined),
    } as unknown as Parameters<typeof loader>[0]['context'];
}

function makeComponentData(data: Record<string, unknown>) {
    return { data } as unknown as Parameters<typeof loader>[0]['componentData'];
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('loader', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    test('returns null when brandCategoryId is missing', async () => {
        const context = await makeContext();
        const result = await loader({ componentData: makeComponentData({}), context });
        expect(result).toBeNull();
        expect(mockFetchCarouselProducts).not.toHaveBeenCalled();
    });

    test('calls fetchCarouselProducts with correct args using default limit', async () => {
        const context = await makeContext();
        mockFetchCarouselProducts.mockResolvedValue({ hits: [] });

        await loader({ componentData: makeComponentData({ brandCategoryId: 'brand-cat' }), context });

        expect(mockFetchCarouselProducts).toHaveBeenCalledWith(context, {
            categoryId: 'brand-cat',
            limit: 8,
            currency: 'USD',
        });
    });

    test('passes custom limit from componentData', async () => {
        const context = await makeContext();
        mockFetchCarouselProducts.mockResolvedValue({ hits: [] });

        await loader({ componentData: makeComponentData({ brandCategoryId: 'brand-cat', limit: 5 }), context });

        expect(mockFetchCarouselProducts).toHaveBeenCalledWith(context, {
            categoryId: 'brand-cat',
            limit: 5,
            currency: 'USD',
        });
    });
});
