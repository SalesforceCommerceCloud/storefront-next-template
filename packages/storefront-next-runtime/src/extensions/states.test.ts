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
import { describe, expect, it } from 'vitest';
import {
    filterEnabledExtensionFolders,
    getEnabledExtensionKeys,
    isExtensionEnabled,
    isExtensionFolderEnabled,
    resolveExtensionStates,
    type ExtensionRegistry,
} from './states';

describe('isExtensionEnabled', () => {
    it('is on when neither enabled nor defaultOn is set', () => {
        expect(isExtensionEnabled({})).toBe(true);
    });

    it('follows defaultOn when enabled is not set', () => {
        expect(isExtensionEnabled({ defaultOn: false })).toBe(false);
        expect(isExtensionEnabled({ defaultOn: true })).toBe(true);
    });

    it('lets enabled win over defaultOn', () => {
        expect(isExtensionEnabled({ enabled: true, defaultOn: false })).toBe(true);
        expect(isExtensionEnabled({ enabled: false, defaultOn: true })).toBe(false);
    });

    it('does not mistake a missing enabled for false', () => {
        expect(isExtensionEnabled({ enabled: undefined })).toBe(true);
    });
});

describe('resolveExtensionStates', () => {
    const registry: ExtensionRegistry = {
        extensions: {
            A: { folder: 'a' },
            B: { folder: 'b', defaultOn: false },
            C: { folder: 'c', defaultOn: false, enabled: true },
            D: { folder: 'd', enabled: false },
        },
    };

    it('resolves the effective state of every registered extension', () => {
        expect(resolveExtensionStates(registry)).toEqual({ A: true, B: false, C: true, D: false });
    });

    it('lists the enabled keys in registry order', () => {
        expect(getEnabledExtensionKeys(resolveExtensionStates(registry))).toEqual(['A', 'C']);
    });

    it('resolves an empty registry to no states', () => {
        expect(resolveExtensionStates({ extensions: {} })).toEqual({});
    });
});

describe('isExtensionFolderEnabled', () => {
    const registry: ExtensionRegistry = {
        extensions: {
            ON: { folder: 'on' },
            OFF: { folder: 'off', enabled: false },
            SHARED_ON: { folder: 'shared' },
            SHARED_OFF: { folder: 'shared', enabled: false },
            NO_FOLDER: { enabled: false },
        },
    };

    it('follows the registry entry that owns the folder', () => {
        expect(isExtensionFolderEnabled(registry, 'on')).toBe(true);
        expect(isExtensionFolderEnabled(registry, 'off')).toBe(false);
    });

    it('keeps a folder enabled while any entry that owns it is enabled', () => {
        expect(isExtensionFolderEnabled(registry, 'shared')).toBe(true);
    });

    it('keeps a folder no entry owns enabled, so project-own extensions stay active', () => {
        expect(isExtensionFolderEnabled(registry, 'my-own')).toBe(true);
    });

    it('enables every folder when there is no registry', () => {
        expect(isExtensionFolderEnabled(undefined, 'anything')).toBe(true);
    });
});

describe('filterEnabledExtensionFolders', () => {
    it('keeps the folders that take part, in their order', () => {
        const registry: ExtensionRegistry = {
            extensions: { OFF: { folder: 'off', enabled: false }, ON: { folder: 'on' } },
        };
        expect(filterEnabledExtensionFolders(registry, ['on', 'off', 'mine'])).toEqual(['on', 'mine']);
        expect(filterEnabledExtensionFolders(undefined, ['off'])).toEqual(['off']);
    });
});
