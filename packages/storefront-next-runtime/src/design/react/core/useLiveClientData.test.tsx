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
import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShopperExperience } from '@/scapi-client';
import { collectClientComponentData } from '../../registry';
import { DesignContext, type DesignContextType } from './DesignContext';
import { PageDesignerContext } from './PageDesignerProvider';
import { useLiveClientData } from './useLiveClientData';

vi.mock('../../registry', () => ({
    collectClientComponentData: vi.fn(),
}));

const region = {
    id: 'main',
    components: [{ id: 'hero-1', typeId: 'hero' }],
} as unknown as ShopperExperience.schemas['Region'];

const otherRegion = {
    id: 'other',
    components: [{ id: 'category-1', typeId: 'category' }],
} as unknown as ShopperExperience.schemas['Region'];

const page = {
    id: 'live-page',
    typeId: 'page',
    regions: [region, otherRegion],
} as unknown as ShopperExperience.schemas['Page'];

const anotherPage = { ...page, id: 'another-page' };
const defaultRegistry = { id: 'registry' };

type LiveDataOptions = {
    isRoot: boolean;
    regionId?: string;
    liveCanvas?: 'supported' | 'unsupported' | 'unresolved';
    configPage?: ShopperExperience.schemas['Page'] | null;
    locale?: string;
    registry?: object | null;
    omitConfig?: boolean;
};

function renderLiveData(initialOptions: LiveDataOptions) {
    let options = {
        regionId: 'main',
        liveCanvas: 'supported' as const,
        configPage: page,
        locale: 'en-US',
        registry: defaultRegistry,
        omitConfig: false,
        ...initialOptions,
    };

    const { result, rerender } = renderHook(
        () => useLiveClientData({ regionId: options.regionId, isRoot: options.isRoot }),
        {
            wrapper: ({ children }: { children: ReactNode }) => (
                <PageDesignerContext.Provider
                    value={
                        {
                            isDesignMode: true,
                            isPreviewMode: false,
                            registry: options.registry,
                        } as React.ContextType<typeof PageDesignerContext>
                    }>
                    <DesignContext.Provider
                        value={
                            {
                                capabilities: options.liveCanvas === 'unresolved' ? undefined : { liveCanvas: true },
                                pageDesignerConfig: options.omitConfig
                                    ? null
                                    : {
                                          page: options.configPage,
                                          locale: options.locale,
                                          capabilities:
                                              options.liveCanvas === 'unsupported'
                                                  ? { liveCanvas: false }
                                                  : { liveCanvas: true },
                                      },
                            } as unknown as DesignContextType
                        }>
                        {children}
                    </DesignContext.Provider>
                </PageDesignerContext.Provider>
            ),
        }
    );

    return {
        result,
        rerender,
        update: (updates: Partial<LiveDataOptions>) => {
            options = { ...options, ...updates };
            rerender();
        },
    };
}

describe('useLiveClientData', () => {
    beforeEach(() => {
        vi.mocked(collectClientComponentData).mockReset();
        vi.mocked(collectClientComponentData).mockImplementation((_ctx, _regions, map) => {
            map['hero-1'] = Promise.resolve({ title: 'Live' });
        });
    });

    it('returns null page and data outside a design context', () => {
        const { result } = renderHook(() => useLiveClientData({ regionId: 'main', isRoot: true }));

        expect(result.current).toEqual({ page: null, data: null });
        expect(collectClientComponentData).not.toHaveBeenCalled();
    });

    it('collects the selected region and keeps the promise map identity stable', () => {
        const { result, rerender } = renderLiveData({ isRoot: true });
        const first = result.current;

        expect(first.page).toBe(page);
        expect(first.data).toEqual({ 'hero-1': expect.any(Promise) });
        expect(collectClientComponentData).toHaveBeenCalledTimes(1);
        expect(collectClientComponentData).toHaveBeenCalledWith(
            { registry: { id: 'registry' }, locale: 'en-US' },
            [region],
            first.data
        );

        rerender();

        expect(result.current).toBe(first);
        expect(result.current.data?.['hero-1']).toBe(first.data?.['hero-1']);
        expect(collectClientComponentData).toHaveBeenCalledTimes(1);
    });

    it('returns the live page with null data when the registry is absent', () => {
        const { result, rerender } = renderLiveData({ isRoot: true, registry: null });
        const first = result.current;

        expect(first).toEqual({ page, data: null });
        expect(collectClientComponentData).not.toHaveBeenCalled();

        rerender();

        expect(result.current).toBe(first);
    });

    it.each([
        { name: 'component region', isRoot: false, liveCanvas: 'supported' as const },
        { name: 'unsupported capability', isRoot: true, liveCanvas: 'unsupported' as const },
        { name: 'unresolved capability', isRoot: true, liveCanvas: 'unresolved' as const },
    ])('does not select a live page for a $name', ({ isRoot, liveCanvas }) => {
        const { result } = renderLiveData({ isRoot, liveCanvas });

        expect(result.current).toEqual({ page: null, data: null });
        expect(collectClientComponentData).not.toHaveBeenCalled();
    });

    it('returns null data when the live page has no matching region', () => {
        const { result } = renderLiveData({ isRoot: true, regionId: 'missing' });

        expect(result.current.page).toBe(page);
        expect(result.current.data).toBeNull();
        expect(collectClientComponentData).not.toHaveBeenCalled();
    });

    it('returns an empty map for a matching region with no collected components', () => {
        vi.mocked(collectClientComponentData).mockImplementation(() => undefined);
        const { result } = renderLiveData({ isRoot: true, configPage: { ...page, regions: [{ id: 'main' }] } });

        expect(result.current.data).toEqual({});
    });

    it('returns null data when the host configuration or live page is absent', () => {
        expect(renderLiveData({ isRoot: true, omitConfig: true }).result.current).toEqual({ page: null, data: null });
        expect(renderLiveData({ isRoot: true, configPage: null }).result.current).toEqual({ page: null, data: null });
        expect(collectClientComponentData).not.toHaveBeenCalled();
    });

    it('recollects when the registry changes and uses its exact loader promise', () => {
        const replacementRegistry = { id: 'replacement' };
        const originalPromise = Promise.resolve({ title: 'Original' });
        const replacementPromise = Promise.resolve({ title: 'Replacement' });
        const promisesByRegistry = new Map<unknown, Promise<unknown>>([
            [defaultRegistry, originalPromise],
            [replacementRegistry, replacementPromise],
        ]);
        vi.mocked(collectClientComponentData).mockImplementation((ctx, _regions, map) => {
            const promise = promisesByRegistry.get(ctx.registry);
            if (promise) map['hero-1'] = promise;
        });
        const { result, update } = renderLiveData({ isRoot: true });
        const firstData = result.current.data;

        update({ registry: replacementRegistry });

        expect(collectClientComponentData).toHaveBeenCalledTimes(2);
        expect(collectClientComponentData).toHaveBeenLastCalledWith(
            { registry: replacementRegistry, locale: 'en-US' },
            [region],
            result.current.data
        );
        expect(result.current.data).not.toBe(firstData);
        expect(result.current.data?.['hero-1']).toBe(replacementPromise);
        expect(result.current.data?.['hero-1']).not.toBe(originalPromise);
    });

    const dependencyChanges: Array<{
        dependency: string;
        updates: Partial<LiveDataOptions>;
        expectedPage: ShopperExperience.schemas['Page'];
        expectedRegion: ShopperExperience.schemas['Region'];
    }> = [
        {
            dependency: 'page reference',
            updates: { configPage: anotherPage },
            expectedPage: anotherPage,
            expectedRegion: region,
        },
        {
            dependency: 'region id',
            updates: { regionId: 'other' },
            expectedPage: page,
            expectedRegion: otherRegion,
        },
        { dependency: 'locale', updates: { locale: 'fr-FR' }, expectedPage: page, expectedRegion: region },
    ];

    it.each(dependencyChanges)('recollects when the $dependency changes', ({
        updates,
        expectedPage,
        expectedRegion,
    }) => {
        const { result, update } = renderLiveData({ isRoot: true });
        const firstData = result.current.data;

        update(updates);

        expect(result.current.page).toBe(expectedPage);
        expect(result.current.data).not.toBe(firstData);
        expect(collectClientComponentData).toHaveBeenCalledTimes(2);
        expect(collectClientComponentData).toHaveBeenLastCalledWith(
            { registry: defaultRegistry, locale: updates.locale ?? 'en-US' },
            [expectedRegion],
            result.current.data
        );
    });
});
