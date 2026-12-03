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
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { collectClientComponentData } from './collectComponentData';
import type { ShopperExperience } from '@/scapi-client';
import { ComponentRegistry } from './registry';

const getLoaderNames = vi.fn();
const callLoader = vi.fn();
const mockedRegistry = {
    getLoaderNames,
    callLoader,
} as unknown as ComponentRegistry<unknown, unknown>;

const createComponent = (id: string, typeId: string, regions: unknown[] = []) =>
    ({
        id,
        typeId,
        regions,
    }) as unknown as ShopperExperience.schemas['Component'];

const createRegion = (components: unknown[], id = 'region') =>
    ({ id, components }) as unknown as ShopperExperience.schemas['Region'];

describe('collectClientComponentData', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    test('does nothing when regions are undefined or contain no components', () => {
        const map: Record<string, Promise<unknown>> = {};

        collectClientComponentData({ registry: mockedRegistry }, undefined, map);
        collectClientComponentData({ registry: mockedRegistry }, [createRegion([])], map);

        expect(map).toEqual({});
        expect(getLoaderNames).not.toHaveBeenCalled();
        expect(callLoader).not.toHaveBeenCalled();
    });

    test('ignores components without a client loader', () => {
        getLoaderNames.mockReturnValue({ loader: 'loader' });
        const map: Record<string, Promise<unknown>> = {};

        collectClientComponentData(
            { registry: mockedRegistry },
            [createRegion([createComponent('hero-1', 'hero')])],
            map
        );

        expect(map).toEqual({});
        expect(callLoader).not.toHaveBeenCalled();
    });

    test('stores client loader promises and passes the component and locale', async () => {
        const component = createComponent('hero-1', 'hero');
        const expected = { title: 'Hero' };
        const promise = Promise.resolve(expected);
        getLoaderNames.mockReturnValue({ clientLoader: 'clientLoader' });
        callLoader.mockReturnValue(promise);
        const map: Record<string, Promise<unknown>> = {};

        collectClientComponentData({ registry: mockedRegistry, locale: 'fr-FR' }, [createRegion([component])], map);

        expect(map['hero-1']).toBe(promise);
        await expect(map['hero-1']).resolves.toEqual(expected);
        expect(callLoader).toHaveBeenCalledWith('hero', { componentData: component, locale: 'fr-FR' }, 'clientLoader');
    });

    test('recursively collects nested components even when their parent has no client loader', () => {
        const nested = createComponent('nested-1', 'nested');
        const parent = createComponent('parent-1', 'parent', [createRegion([nested])]);
        const promise = Promise.resolve({ id: 'nested' });
        getLoaderNames.mockReturnValueOnce(undefined).mockReturnValueOnce({ clientLoader: 'clientLoader' });
        callLoader.mockReturnValue(promise);
        const map: Record<string, Promise<unknown>> = {};

        collectClientComponentData({ registry: mockedRegistry }, [createRegion([parent])], map);

        expect(map).toEqual({ 'nested-1': promise });
        expect(callLoader).toHaveBeenCalledTimes(1);
    });

    test('preserves existing map entries and retains rejected loader promises', async () => {
        const existing = Promise.resolve({ id: 'existing' });
        const error = new Error('Loader failed');
        const rejected = Promise.reject(error);
        getLoaderNames.mockReturnValue({ clientLoader: 'clientLoader' });
        callLoader.mockReturnValue(rejected);
        const map: Record<string, Promise<unknown>> = { existing };

        expect(() =>
            collectClientComponentData(
                { registry: mockedRegistry },
                [createRegion([createComponent('failing-1', 'hero')])],
                map
            )
        ).not.toThrow();

        expect(map.existing).toBe(existing);
        expect(map['failing-1']).toBe(rejected);
        await expect(map['failing-1']).rejects.toThrow('Loader failed');
    });

    test('contains synchronous loader discovery errors to the failing component', async () => {
        const error = new Error('Loader discovery failed');
        getLoaderNames.mockImplementation((typeId) => {
            if (typeId === 'failing') throw error;
            return { clientLoader: 'clientLoader' };
        });
        callLoader.mockImplementation((typeId) => Promise.resolve({ id: typeId }));
        const nested = createComponent('nested-1', 'nested');
        const healthy = createComponent('healthy-1', 'healthy', [createRegion([nested])]);
        const failing = createComponent('failing-1', 'failing');
        const map: Record<string, Promise<unknown>> = {};

        collectClientComponentData({ registry: mockedRegistry }, [createRegion([failing, healthy])], map);

        await expect(map['failing-1']).rejects.toBe(error);
        await expect(map['healthy-1']).resolves.toEqual({ id: 'healthy' });
        await expect(map['nested-1']).resolves.toEqual({ id: 'nested' });
        expect(callLoader).toHaveBeenCalledTimes(2);
    });

    test('contains synchronous loader invocation errors to the failing component', async () => {
        const error = new Error('Loader invocation failed');
        getLoaderNames.mockReturnValue({ clientLoader: 'clientLoader' });
        callLoader.mockImplementation((typeId) => {
            if (typeId === 'failing') throw error;
            return Promise.resolve({ id: typeId });
        });
        const nested = createComponent('nested-1', 'nested');
        const healthy = createComponent('healthy-1', 'healthy', [createRegion([nested])]);
        const failing = createComponent('failing-1', 'failing');
        const map: Record<string, Promise<unknown>> = {};

        collectClientComponentData({ registry: mockedRegistry }, [createRegion([failing, healthy])], map);

        await expect(map['failing-1']).rejects.toBe(error);
        await expect(map['healthy-1']).resolves.toEqual({ id: 'healthy' });
        await expect(map['nested-1']).resolves.toEqual({ id: 'nested' });
        expect(callLoader).toHaveBeenCalledTimes(3);
    });

    test('skips omitted component lists and overwrites a duplicate component id', () => {
        const first = Promise.resolve({ order: 1 });
        const second = Promise.resolve({ order: 2 });
        getLoaderNames.mockReturnValue({ clientLoader: 'clientLoader' });
        callLoader.mockReturnValueOnce(first).mockReturnValueOnce(second);
        const map: Record<string, Promise<unknown>> = {};

        collectClientComponentData(
            { registry: mockedRegistry },
            [createRegion([createComponent('shared', 'hero'), createComponent('shared', 'hero')])],
            map
        );
        collectClientComponentData(
            { registry: mockedRegistry },
            [{ id: 'empty-components' } as unknown as ShopperExperience.schemas['Region']],
            map
        );

        expect(map.shared).toBe(second);
        expect(callLoader).toHaveBeenCalledTimes(2);
    });

    test('uses only the registry supplied for that call', () => {
        const otherGetLoaderNames = vi.fn(() => ({ clientLoader: 'clientLoader' }));
        const otherCallLoader = vi.fn(() => Promise.resolve({ isolated: true }));
        const otherRegistry = {
            getLoaderNames: otherGetLoaderNames,
            callLoader: otherCallLoader,
        } as unknown as ComponentRegistry<unknown, unknown>;
        getLoaderNames.mockReturnValue({ clientLoader: 'clientLoader' });
        const map: Record<string, Promise<unknown>> = {};

        collectClientComponentData(
            { registry: otherRegistry },
            [createRegion([createComponent('hero-1', 'hero')])],
            map
        );

        expect(otherCallLoader).toHaveBeenCalledTimes(1);
        expect(callLoader).not.toHaveBeenCalled();
    });
});
