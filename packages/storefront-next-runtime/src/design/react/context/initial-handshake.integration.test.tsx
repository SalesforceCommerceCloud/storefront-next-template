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
import { useContext, useEffect } from 'react';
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

type HostMessageHandler = Parameters<
    MessageEmitter<HostEventNameMapping, ClientEventNameMapping>['addEventListener']
>[0];

const hostMessageHandlers = new Set<HostMessageHandler>();
let hostApi: HostApi | undefined;
let acknowledgementSawUnresolvedHostConfig: boolean | undefined;

const hostConfig: HostToClientConfiguration = {
    capabilities: { liveCanvas: true },
    components: {
        'comp-1': {
            id: 'comp-1',
            type: 'commerce.test',
            name: 'Hero',
            properties: { headline: 'Hi' },
            visibility: 'hidden',
        },
    },
    componentTypes: {},
    labels: {},
    regions: {},
};

const InitialHandshakeProbe = () => {
    const context = useContext(DesignContextValue) as DesignContextType | null;
    const designState = useContext(DesignStateContext);

    useEffect(() => {
        return context?.clientApi?.on('ClientAcknowledged', () => {
            acknowledgementSawUnresolvedHostConfig = context.pageDesignerConfig === null;
        });
    }, [context?.clientApi, context?.pageDesignerConfig]);

    return (
        <output data-testid="handshake-state">
            {JSON.stringify({
                configured: context?.pageDesignerConfig !== null,
                componentUpdates: designState.componentUpdates,
            })}
        </output>
    );
};

describe('initial design handshake integration', () => {
    afterEach(() => {
        cleanup();
        hostApi?.disconnect();
        hostApi = undefined;
        hostMessageHandlers.clear();
        acknowledgementSawUnresolvedHostConfig = undefined;
        vi.restoreAllMocks();
    });

    it('seeds host component state from acknowledgement before host config reaches context', async () => {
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
            configFactory: () => Promise.resolve(hostConfig),
            onClientConnected: () => {
                hostConnected = true;
            },
        });

        const postMessage = vi.spyOn(window.parent, 'postMessage').mockImplementation((message) => {
            for (const handler of hostMessageHandlers) {
                handler(message as Parameters<HostMessageHandler>[0]);
            }
        });

        render(
            <PageDesignerContext.Provider value={{ isDesignMode: true, isPreviewMode: false, registry: null }}>
                <DesignProvider targetOrigin="*" clientId="test-client" clientConnectionInterval={60_000}>
                    <InitialHandshakeProbe />
                </DesignProvider>
            </PageDesignerContext.Provider>
        );

        await waitFor(() => expect(hostConnected).toBe(true));
        await waitFor(() => {
            expect(JSON.parse(screen.getByTestId('handshake-state').textContent ?? '{}')).toEqual({
                configured: true,
                componentUpdates: {
                    'comp-1': {
                        name: 'Hero',
                        properties: { headline: 'Hi' },
                        visibility: 'hidden',
                    },
                },
            });
        });

        expect(acknowledgementSawUnresolvedHostConfig).toBe(true);
        expect(postMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                eventType: 'ClientInitialized',
                capabilities: { liveCanvas: true },
            }),
            '*'
        );
    });
});
