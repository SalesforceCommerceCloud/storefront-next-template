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
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DesignContext, type DesignContextType } from './DesignContext';
import { useDesignCapabilities } from './useDesignCapabilities';

function renderCapabilities(
    capabilities: DesignContextType['capabilities'] | 'missing-client',
    hostCapabilities: { liveCanvas?: boolean } | 'missing-host' | 'missing-config'
) {
    const value = {
        isDesignMode: true,
        isConnected: false,
        clientPage: null,
        setClientPage: () => undefined,
        capabilities: capabilities === 'missing-client' ? undefined : capabilities,
        pageDesignerConfig:
            hostCapabilities === 'missing-config'
                ? null
                : {
                      components: {},
                      componentTypes: {},
                      labels: {},
                      regions: {},
                      ...(hostCapabilities === 'missing-host' ? {} : { capabilities: hostCapabilities }),
                  },
    } as DesignContextType;

    return renderHook(() => useDesignCapabilities(), {
        wrapper: ({ children }) => <DesignContext.Provider value={value}>{children}</DesignContext.Provider>,
    });
}

describe('useDesignCapabilities', () => {
    it('is unresolved outside a design context', () => {
        const { result } = renderHook(() => useDesignCapabilities());

        expect(result.current.liveCanvas).toBe('unresolved');
    });

    it.each([
        ['missing client capabilities', 'missing-client', { liveCanvas: true }],
        ['missing host capabilities', { liveCanvas: true }, 'missing-host'],
        ['missing host configuration', { liveCanvas: true }, 'missing-config'],
    ] as const)('is unresolved when %s', (_label, clientCapabilities, hostCapabilities) => {
        const { result } = renderCapabilities(clientCapabilities, hostCapabilities);

        expect(result.current.liveCanvas).toBe('unresolved');
    });

    it.each([
        [{}, {}],
        [{ liveCanvas: false }, { liveCanvas: false }],
        [{ liveCanvas: true }, { liveCanvas: false }],
        [{ liveCanvas: false }, { liveCanvas: true }],
        [{ liveCanvas: true }, {}],
    ] as const)('is unsupported for client %j and host %j', (clientCapabilities, hostCapabilities) => {
        const { result } = renderCapabilities(clientCapabilities, hostCapabilities);

        expect(result.current.liveCanvas).toBe('unsupported');
    });

    it('is supported only when both sides explicitly enable liveCanvas', () => {
        const { result } = renderCapabilities({ liveCanvas: true }, { liveCanvas: true });

        expect(result.current.liveCanvas).toBe('supported');
    });

    it('updates when the host capability changes', () => {
        const value = {
            isDesignMode: true,
            isConnected: true,
            clientPage: null,
            setClientPage: () => undefined,
            capabilities: { liveCanvas: true },
            pageDesignerConfig: {
                components: {},
                componentTypes: {},
                labels: {},
                regions: {},
                capabilities: { liveCanvas: false },
            },
        } as DesignContextType;

        const { result, rerender } = renderHook(() => useDesignCapabilities(), {
            wrapper: ({ children }) => <DesignContext.Provider value={value}>{children}</DesignContext.Provider>,
        });

        expect(result.current.liveCanvas).toBe('unsupported');

        value.pageDesignerConfig = {
            ...value.pageDesignerConfig,
            capabilities: { liveCanvas: true },
        } as DesignContextType['pageDesignerConfig'];
        rerender();

        expect(result.current.liveCanvas).toBe('supported');
    });
});
