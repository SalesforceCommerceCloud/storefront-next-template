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
import type { ClientInitializedEvent, EventPayload, HostToClientConfiguration } from '@/design/messaging-api';
import { useDesignContext } from './DesignContext';

type ClientCapabilities = NonNullable<EventPayload<ClientInitializedEvent>['capabilities']>;
type HostCapabilities = NonNullable<HostToClientConfiguration['capabilities']>;

export type DesignCapabilityStatus = 'supported' | 'unsupported' | 'unresolved';

export type DesignCapabilities = {
    [TKey in keyof ClientCapabilities]: DesignCapabilityStatus;
};

const designCapabilities: (keyof DesignCapabilities)[] = ['liveCanvas'];

/**
 * Returns resolved capabilities for the whole design experience taking into
 * account the capabilities of the host.
 *
 * This hook should be the only way capabilities are consumed in the design layer.
 */
export function useDesignCapabilities(): DesignCapabilities {
    const { capabilities, pageDesignerConfig } = useDesignContext() ?? {};

    return designCapabilities.reduce((acc, capability) => {
        acc[capability] = getCapability(capability, capabilities, pageDesignerConfig?.capabilities);
        return acc;
    }, {} as DesignCapabilities);
}

function getCapability(
    capability: keyof DesignCapabilities,
    clientCapabilities?: ClientCapabilities,
    hostCapabilities?: HostCapabilities
): DesignCapabilityStatus {
    if (!clientCapabilities || !hostCapabilities) {
        return 'unresolved';
    }

    return clientCapabilities?.[capability] && hostCapabilities?.[capability] ? 'supported' : 'unsupported';
}
