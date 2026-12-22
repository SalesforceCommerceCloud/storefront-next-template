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
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useOptionalStoreLocatorApi, useSelectedStoreSource } from '@/extensions/store-locator/providers/store-locator';

const noSubscribe = () => () => undefined;
const noSnapshot = () => null;
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

/** Only a settled, error-free store selection can authorize a store-bound slot. */
export function useAuthoritativeSlotStore(): string | null {
    let storeId: string | null = null;
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    const api = useOptionalStoreLocatorApi();
    const source = useSelectedStoreSource();
    const state = useSyncExternalStore(
        api?.subscribe ?? noSubscribe,
        api?.getState ?? noSnapshot,
        api?.getState ?? noSnapshot
    );
    const [resolution, setResolution] = useState<{ source: typeof source; valid: boolean } | null>(null);
    useEffect(() => {
        if (!source) return;
        let active = true;
        void source.promise.then(
            (result) => {
                if (active) setResolution({ source, valid: !result.error && !result.authError });
            },
            () => {
                if (active) setResolution({ source, valid: false });
            }
        );
        return () => {
            active = false;
        };
    }, [source]);
    if (state && !state.selectionPending && !state.selectionError && state.selectedStoreInfo?.id) {
        const validSource =
            !source ||
            (source.scope === state.identityScope &&
                source.generation === state.generation &&
                (state.selectionRevision !== source.revision || (resolution?.source === source && resolution.valid)));
        if (validSource) storeId = state.selectedStoreInfo.id;
    }
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    return storeId;
}
