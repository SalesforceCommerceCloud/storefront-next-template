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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ShopperProducts } from '@/scapi';
import ConnectedInlineAddToCart from '@/components/inline-add-to-cart/connected';
import { useScapiFetcher } from '@/hooks/use-scapi-fetcher';
import { useProductActions } from '@/hooks/product/use-product-actions';
import { useToast } from '@/components/toast';
import { useTranslation } from 'react-i18next';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { getEffectiveStockLevel } from '@/lib/product/inventory-utils';
// @sfdc-extension-line SFDC_EXT_BOPIS
import { FULFILLMENT_OPTION_IDS } from '@/types/fulfillment';

type Product = ShopperProducts.schemas['Product'];

/** Only choice-free, single-unit products can skip the existing Quick Add dialog. */
function canAddDirectly(product: Product): boolean {
    return Boolean(
        product.type?.item &&
            !product.type?.master &&
            !product.type?.variant &&
            !product.type?.set &&
            !product.type?.bundle &&
            !product.options?.length &&
            !product.variationAttributes?.length &&
            (product.minOrderQuantity ?? 1) === 1 &&
            (product.stepQuantity ?? 1) === 1
    );
}

/** Execute interaction-driven first adds without replacing the focused quantity control. */
function CornerAddRequest({
    product,
    requestId,
    openMiniCartOnAdd,
    fromHit,
    onComplete,
    onSelect,
}: {
    product: Product;
    openMiniCartOnAdd: boolean;
    /** The product was built from a search hit, so stock is validated by the server, not the client. */
    fromHit: boolean;
    requestId: number;
    onComplete: (requestId: number) => void;
    onSelect: () => void;
}) {
    const handledRequest = useRef(0);
    const [settledRequest, setSettledRequest] = useState(0);
    const { handleAddToCart, canAddToCart, isAddingToOrUpdatingCart } = useProductActions({
        product,
        // A hit carries no stock level; the add action validates stock and returns the failure.
        skipInventoryValidation: fromHit,
        openMiniCartOnAdd,
        // The PLP opt-in always opens the mini-cart, even where the added-to-cart toast is enabled.
        preferMiniCartOverToast: openMiniCartOnAdd,
        // Explicit ship-to-home matches the quantity hook's default shipment.
        // @sfdc-extension-line SFDC_EXT_BOPIS
        initialFulfillmentSelection: { optionId: FULFILLMENT_OPTION_IDS.DELIVERY },
    });
    useEffect(() => {
        if (requestId <= handledRequest.current) return;
        handledRequest.current = requestId;
        if (canAddDirectly(product) && canAddToCart) {
            void handleAddToCart().then(
                () => setSettledRequest(requestId),
                () => setSettledRequest(requestId)
            );
        } else {
            onComplete(requestId);
            onSelect();
        }
    }, [product, requestId, canAddToCart, handleAddToCart, onComplete, onSelect]);
    useEffect(() => {
        // The hook publishes the returned basket before releasing its pending state.
        // Wait for that publication before the tile changes from Add to its stepper.
        if (settledRequest > 0 && !isAddingToOrUpdatingCart) onComplete(settledRequest);
    }, [settledRequest, isAddingToOrUpdatingCart, onComplete]);
    return null;
}

/** Shares the PDP basket control; catalog details load on the first add interaction. */
export function CornerQuickAdd({
    productId,
    productName,
    onSelect,
    openMiniCartOnAdd = false,
    requiresSelection = false,
    directAddPrice,
    disabled,
}: {
    productId: string;
    productName: string;
    /** Open the mini-cart after each confirmed Add. Default `false` (home and carousel surfaces). */
    openMiniCartOnAdd?: boolean;
    /** The search hit already shows a selection is needed: open the dialog without reading the product. */
    requiresSelection?: boolean;
    /** Add a simple item from the search hit: no product read; the server validates the add. */
    directAddPrice?: number;
    disabled?: boolean;
    onSelect: (trigger: HTMLElement | null) => void;
}) {
    const triggerRef = useRef<HTMLElement | null>(null);
    const select = useCallback(() => onSelect(triggerRef.current), [onSelect]);
    const [requestId, setRequestId] = useState(0);
    const [completedRequest, setCompletedRequest] = useState(0);
    const pending = requestId > completedRequest;
    const complete = useCallback((id: number) => setCompletedRequest(id), []);
    const { addToast } = useToast();
    const { t } = useTranslation('product');
    const { currency } = useSite();
    const productFetcher = useScapiFetcher('shopperProducts', 'getProduct', {
        params: {
            path: { id: productId },
            query: { currency, expand: ['availability', 'prices', 'variations', 'options'] },
        },
    });
    const fetcherRef = useRef(productFetcher);
    fetcherRef.current = productFetcher;
    // Minimal product for the add action: the hit proves it is a priced simple item; nothing else is read.
    const directProduct = useMemo(
        () =>
            directAddPrice !== undefined && !requiresSelection
                ? ({ id: productId, name: productName, type: { item: true }, price: directAddPrice } as Product)
                : undefined,
        [directAddPrice, requiresSelection, productId, productName]
    );
    const directProductRef = useRef(directProduct);
    directProductRef.current = directProduct;
    const add = useCallback(() => {
        triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (requiresSelection) {
            // The options dialog loads its own product, so no read is needed to decide this.
            onSelect(triggerRef.current);
            return;
        }
        setRequestId((id) => id + 1);
        if (!directProductRef.current) void fetcherRef.current.load();
    }, [requiresSelection, onSelect]);
    const capturedProduct = useRef<{ requestId: number; product?: Product }>({ requestId });
    if (capturedProduct.current.requestId !== requestId) capturedProduct.current = { requestId };
    if (pending && productFetcher.success && productFetcher.data) capturedProduct.current.product = productFetcher.data;
    // Only retain metadata for the already-requested add; the native mutation validates it again.
    const product =
        directProduct ??
        (pending ? capturedProduct.current.product : productFetcher.success ? productFetcher.data : undefined);
    const direct = !requiresSelection && (product ? canAddDirectly(product) : true);
    useEffect(() => {
        if (pending && productFetcher.state === 'idle' && productFetcher.errors) {
            complete(requestId);
            addToast(t('failedToAddProductToCart'), 'error');
        }
    }, [pending, requestId, productFetcher.state, productFetcher.errors, complete, addToast, t]);
    return (
        <>
            <ConnectedInlineAddToCart
                variant="compact"
                disabled={disabled}
                productId={direct ? productId : undefined}
                productName={productName}
                // A hit-built product has no inventory; the server bounds the quantity instead.
                stockLevel={product && direct && !directProduct ? getEffectiveStockLevel({ product }) : undefined}
                loading={pending}
                onAdd={add}
            />
            {/* Each add owns a fresh mutation fetcher, so a previous response cannot settle a new request. */}
            {pending && product && (
                <CornerAddRequest
                    key={requestId}
                    product={product}
                    requestId={productFetcher.state === 'idle' ? requestId : 0}
                    openMiniCartOnAdd={openMiniCartOnAdd}
                    fromHit={directProduct !== undefined}
                    onComplete={complete}
                    onSelect={select}
                />
            )}
        </>
    );
}
