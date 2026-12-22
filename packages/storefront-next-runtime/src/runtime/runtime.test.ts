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

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Runtime, getRuntime, registerRuntime } from './runtime';

afterEach(() => {
    registerRuntime(undefined);
});

describe('runtime registry', () => {
    it('defaults to MRT when nothing is registered', () => {
        expect(getRuntime()).toEqual({
            id: 'mrt',
            capabilities: { dataStore: true, renderer: 'node' },
        });
    });

    it('registerRuntime switches the active runtime', () => {
        registerRuntime(Runtime.CLOUDFLARE);
        expect(getRuntime()).toEqual({
            id: 'cloudflare',
            capabilities: {
                dataStore: false,
                renderer: 'web',
            },
        });
    });

    it('registerRuntime switches to Vercel', () => {
        registerRuntime(Runtime.VERCEL);
        expect(getRuntime()).toEqual({
            id: 'vercel',
            capabilities: {
                dataStore: false,
                renderer: 'node',
            },
        });
    });

    it('registerRuntime(undefined) restores the MRT default', () => {
        registerRuntime(Runtime.CLOUDFLARE);
        registerRuntime(undefined);
        expect(getRuntime().id).toBe('mrt');
    });

    it('rejects unknown runtime ids, including inherited object keys', () => {
        expect(() => registerRuntime('edge' as Runtime)).toThrow(/Unknown runtime "edge"/);
        expect(() => registerRuntime('toString' as Runtime)).toThrow(/Unknown runtime/);
        expect(getRuntime().id).toBe('mrt');
    });

    it('returns frozen descriptors', () => {
        const descriptor = getRuntime();
        expect(Object.isFrozen(descriptor)).toBe(true);
        expect(Object.isFrozen(descriptor.capabilities)).toBe(true);
        expect(() => {
            (descriptor.capabilities as { dataStore: boolean }).dataStore = false;
        }).toThrow(TypeError);
        expect(getRuntime().capabilities.dataStore).toBe(true);
    });

    it('the registration survives a module re-import (shared global slot)', async () => {
        registerRuntime(Runtime.CLOUDFLARE);
        vi.resetModules();
        const fresh = await import('./runtime');
        expect(fresh.getRuntime().id).toBe('cloudflare');
        fresh.registerRuntime(undefined);
        expect(getRuntime().id).toBe('mrt');
    });
});
