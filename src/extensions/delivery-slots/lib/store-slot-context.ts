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
import { createContext, useContext } from 'react';
import type { SelectedStoreInfo } from '@/extensions/store-locator/stores/store-locator-store';

/**
 * Context provided by StoreSlotPanel in step 'stores'.
 * The vertical's store-picker component calls onStoreSelected(info) to
 * transition to the slot calendar step without closing the panel.
 */
export interface StoreSlotContextValue {
    onStoreSelected(info: SelectedStoreInfo): void;
}

export const StoreSlotContext = createContext<StoreSlotContextValue | null>(null);

export function useStoreSlotContext(): StoreSlotContextValue | null {
    return useContext(StoreSlotContext);
}
