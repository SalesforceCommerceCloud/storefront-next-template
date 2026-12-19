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
import { useEffect, useMemo } from 'react';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { useTranslation } from 'react-i18next';
import { createFulfillmentSelection, type SelectedFulfillmentOption } from '@/components/fulfillment/types';
import { SelectedStoreBoundary, useStoreLocator } from '@/extensions/store-locator/providers/store-locator';
import StoreSelectionSummary from '@/extensions/store-locator/components/store-selection-summary';
import { hasStoreEntrySelection } from '@/extensions/store-locator/lib/store-entry-selection';
import type { StoreEntryConfig } from '@/extensions/store-locator/lib/store-entry';
import type { SelectedStoreInfo } from '@/extensions/store-locator/stores/store-locator-store';
// @sfdc-extension-line SFDC_EXT_BOPIS
import { usePickup } from '@/extensions/bopis/context/pickup-context';

interface ProductStoreSelectionProps {
    productId: string;
    className?: string;
    onSelectionChange?: (selection: SelectedFulfillmentOption | undefined) => void;
}

/** Product adds inherit the committed whole-basket selection; changes use the shared chooser. */
export default function ProductStoreSelection(props: ProductStoreSelectionProps) {
    const entry = useConfig().features?.storeEntry;
    const { t } = useTranslation('extStoreLocator');
    if (!entry?.enabled) return null;
    return (
        <div className={props.className}>
            <SelectedStoreBoundary
                fallback={
                    <div className="min-h-24 border border-border p-4 text-sm" role="status">
                        {t('storeLocator.entry.loadingSelection')}
                    </div>
                }>
                {(selection) => <ProductStoreSelectionContent {...props} selection={selection} entry={entry} />}
            </SelectedStoreBoundary>
        </div>
    );
}

function ProductStoreSelectionContent({
    // @sfdc-extension-line SFDC_EXT_BOPIS
    productId,
    onSelectionChange,
    selection,
    entry,
}: ProductStoreSelectionProps & { selection?: SelectedStoreInfo | null; entry: StoreEntryConfig }) {
    const current = useStoreLocator((state) => state.selectedStoreInfo);
    const committed = selection === undefined ? current : selection;
    const complete = hasStoreEntrySelection(committed, entry);
    const mode = complete ? committed?.fulfillmentMode : undefined;
    const storeId = complete ? committed?.id : undefined;
    const inventoryId = complete ? committed?.inventoryId : undefined;
    const inherited = useMemo(
        () =>
            mode
                ? createFulfillmentSelection(
                      mode,
                      mode === 'pickup' && storeId && inventoryId ? { storeId, inventoryId } : undefined
                  )
                : undefined,
        [mode, storeId, inventoryId]
    );
    useEffect(() => {
        onSelectionChange?.(inherited);
    }, [inherited, onSelectionChange]);

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    // Keep PDP/quick-add stock checks aligned with the inherited pickup inventory.
    const pickup = usePickup();
    const addItem = pickup?.addItem;
    const removeItem = pickup?.removeItem;
    useEffect(() => {
        if (mode === 'pickup' && storeId && inventoryId) addItem?.(productId, inventoryId, storeId);
        else removeItem?.(productId);
    }, [addItem, removeItem, productId, mode, storeId, inventoryId]);
    // @sfdc-extension-block-end SFDC_EXT_BOPIS

    return <StoreSelectionSummary selection={committed} entry={entry} slot="product-store-selection" />;
}
