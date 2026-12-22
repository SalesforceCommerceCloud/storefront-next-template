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
/** @sfdc-extension-file SFDC_EXT_DELIVERY_SLOTS */
import type { RouterContextProvider } from 'react-router';
import type { AppConfig } from '@/types/config';
import type { DeliverySlotProvider } from './types';
import { createBffDeliverySlotProvider } from './bff-provider.server';

export function getDeliverySlotProvider(
    config: AppConfig,
    context: RouterContextProvider | Readonly<RouterContextProvider>
): DeliverySlotProvider {
    const provider = config.deliverySlots?.provider ?? 'bff';
    switch (provider) {
        case 'bff':
        default:
            return createBffDeliverySlotProvider(context);
    }
}
