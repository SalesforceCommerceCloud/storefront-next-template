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
import { useContext, useEffect, useRef } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createHostApi,
    type ClientEventNameMapping,
    type HostApi,
    type HostEventNameMapping,
    type HostToClientConfiguration,
    type MessageEmitter,
} from '../../messaging-api';
import { DesignProvider } from './DesignContext';
import { DesignContext as DesignContextValue, type DesignContextType } from '../core/DesignContext';
import { DesignStateContext } from './DesignStateContext';
import { PageDesignerContext } from '../core/PageDesignerProvider';
import { useComponentProps } from '../hooks/useComponentProps';
import { useComponentVisibility } from '../hooks/useComponentVisibility';

type HostMessageHandler = Parameters<
    MessageEmitter<HostEventNameMapping, ClientEventNameMapping>['addEventListener']
>[0];

const hostMessageHandlers = new Set<HostMessageHandler>();
let hostApi: HostApi | undefined;
const configurationObservations: Array<{ liveCanvas: boolean | undefined; componentUpdates: unknown }> = [];

const disabledConfig: HostToClientConfiguration = {
    capabilities: { liveCanvas: false },
    components: {},
    componentTypes: {},
    labels: {},
    regions: {},
};

const enabledConfig: HostToClientConfiguration = {
    capabilities: { liveCanvas: true },
    components: {
        'comp-1': {
            id: 'comp-1',
            type: 'commerce.test',
            name: 'Hero',
            properties: { headline: 'From host' },
            visibility: 'hidden',
        },
    },
    componentTypes: {},
    labels: {},
    regions: {},
};

const ConfigurationProbe = () => {
    const context = useContext(DesignContextValue) as DesignContextType | null;
    const designState = useContext(DesignStateContext);
    const liveCanvas = context?.pageDesignerConfig?.capabilities?.liveCanvas;
    const componentUpdates = designState.componentUpdates;
    const props = useComponentProps('comp-1', { headline: 'Base' });
    const visibility = useComponentVisibility('comp-1', true);
    const sawEnablingEventBeforeContext = useRef(false);

    useEffect(() => {
        return context?.clientApi?.on('ClientConfigurationChanged', (event) => {
            if (
                event.capabilities?.liveCanvas === true &&
                context.pageDesignerConfig?.capabilities?.liveCanvas !== true
            ) {
                sawEnablingEventBeforeContext.current = true;
            }
            configurationObservations.push({
                liveCanvas: context.pageDesignerConfig?.capabilities?.liveCanvas,
                componentUpdates,
            });
        });
    }, [componentUpdates, context?.clientApi, context?.pageDesignerConfig, liveCanvas]);

    return (
        <output data-testid="configuration-state">
            {JSON.stringify({
                configured: context?.pageDesignerConfig !== null,
                liveCanvas,
                componentUpdates,
                props,
                visibility,
                sawEnablingEventBeforeContext: sawEnablingEventBeforeContext.current,
            })}
        </output>
    );
};

function readState() {
    return JSON.parse(screen.getByTestId('configuration-state').textContent ?? '{}') as {
        configured: boolean;
        liveCanvas: boolean | undefined;
        componentUpdates: Record<string, { name?: string; properties?: Record<string, unknown>; visibility?: string }>;
        props: Record<string, unknown>;
        visibility: string;
        sawEnablingEventBeforeContext: boolean;
    };
}

describe('configuration capability integration', () => {
    afterEach(() => {
        cleanup();
        hostApi?.disconnect();
        hostApi = undefined;
        hostMessageHandlers.clear();
        configurationObservations.length = 0;
        vi.restoreAllMocks();
    });

    it('applies an enabling configuration before context updates, then clears gated overrides on disable', async () => {
        let hostConnected = false;
        hostApi = createHostApi({
            id: 'test-host',
            emitter: {
                postMessage: (message) => {
                    window.dispatchEvent(new MessageEvent('message', { data: message }));
                },
                addEventListener: (handler) => {
                    hostMessageHandlers.add(handler);
                    return () => {
                        hostMessageHandlers.delete(handler);
                    };
                },
            },
        });
        hostApi.connect({
            configFactory: () => Promise.resolve(disabledConfig),
            onClientConnected: () => {
                hostConnected = true;
            },
        });

        vi.spyOn(window.parent, 'postMessage').mockImplementation((message) => {
            for (const handler of hostMessageHandlers) {
                handler(message as Parameters<HostMessageHandler>[0]);
            }
        });

        render(
            <PageDesignerContext.Provider value={{ isDesignMode: true, isPreviewMode: false, registry: null }}>
                <DesignProvider targetOrigin="*" clientId="test-client" clientConnectionInterval={60_000}>
                    <ConfigurationProbe />
                </DesignProvider>
            </PageDesignerContext.Provider>
        );

        await waitFor(() => expect(hostConnected).toBe(true));
        await waitFor(() => expect(readState().configured).toBe(true));
        expect(readState().liveCanvas).toBe(false);
        expect(readState().componentUpdates).toEqual({});

        hostApi.setClientConfiguration({ ...enabledConfig, changeType: 'replace' });

        await waitFor(() => {
            expect(readState()).toEqual(
                expect.objectContaining({
                    liveCanvas: true,
                    sawEnablingEventBeforeContext: true,
                    componentUpdates: {
                        'comp-1': {
                            name: 'Hero',
                            properties: { headline: 'From host' },
                            visibility: 'hidden',
                        },
                    },
                    props: { headline: 'From host' },
                    visibility: 'hidden',
                })
            );
        });
        expect(configurationObservations.at(-1)).toEqual({
            liveCanvas: false,
            componentUpdates: {},
        });

        hostApi.setClientConfiguration({
            ...enabledConfig,
            capabilities: { liveCanvas: false },
            changeType: 'reconcile',
            components: {
                'comp-1': {
                    id: 'comp-1',
                    type: 'commerce.test',
                    name: 'Host name',
                    properties: { headline: 'Host again' },
                    visibility: 'visible',
                },
            },
        });

        await waitFor(() => {
            expect(readState()).toEqual(
                expect.objectContaining({
                    liveCanvas: false,
                    componentUpdates: { 'comp-1': { name: 'Hero' } },
                    props: { headline: 'Base' },
                    visibility: 'visible',
                })
            );
        });

        hostApi.setClientConfiguration({ ...enabledConfig, changeType: 'reconcile' });

        await waitFor(() => {
            expect(readState().componentUpdates['comp-1']).toEqual({
                name: 'Hero',
                properties: { headline: 'From host' },
                visibility: 'hidden',
            });
        });
        expect(readState().props).toEqual({ headline: 'From host' });
        expect(readState().componentUpdates['comp-1']?.properties).not.toEqual({ headline: 'Host again' });
    });
});
