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
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useFetchers, useLocation, useNavigation, useRevalidator } from 'react-router';
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
import { isCartSlotEditorLocation } from '@/lib/revalidation/routes/shared';
import { useTranslation } from 'react-i18next';
import { useCartFulfillmentTranslation } from '@/lib/cart/use-cart-fulfillment-translation';
import SelectBar from '@/components/select-bar';
import { ConfirmationDialog } from '@/components/confirmation-dialog';
import { Button } from '@/components/ui/button';
import { useAuthFetcher } from '@/hooks/use-auth-fetcher';
import { useAuth } from '@/providers/auth';
import { useBasketUpdater } from '@/providers/basket';
import { useToast } from '@/components/toast';
import { resourceRoutes } from '@/route-paths';
import type { BasketActionResponse } from '@/routes/types/action-responses';
import type { ShopperBasketsV2 } from '@/scapi';
import { getBonusProductType } from '@/lib/product/product-utils';

export interface CartSelectionProps {
    enabled: boolean;
    basket: ShopperBasketsV2.schemas['Basket'];
    /** Native amount quotes and queued per-line removal also block bulk mutations. */
    pending?: boolean;
    /** Lines rendered outside the selectable cart list. */
    excludedItemIds?: ReadonlySet<string | undefined>;
    onRemoved?: (basket: ShopperBasketsV2.schemas['Basket']) => void;
    onStarting?: (ids: readonly string[]) => void;
    onSettled?: () => void;
    renderHeader?: (trigger: ReactNode) => ReactNode;
    triggerVariant?: 'outline' | 'secondary';
    triggerClassName?: string;
    triggerIcon?: ReactNode;
    actionsInChildren?: boolean;
    children: (renderCheckbox: (itemId: string) => ReactNode, actions: ReactNode) => ReactNode;
}

/** Owns ephemeral selection; native basket responses remain the cart's source of truth. */
export default function CartSelection({
    enabled,
    basket,
    pending,
    excludedItemIds,
    onRemoved,
    onStarting,
    onSettled,
    renderHeader,
    triggerVariant,
    triggerClassName,
    triggerIcon,
    actionsInChildren = false,
    children,
}: CartSelectionProps) {
    if (!enabled)
        return (
            <>
                {renderHeader?.(null)}
                {children(() => null, null)}
            </>
        );
    return (
        <EnabledCartSelection
            basket={basket}
            pending={pending}
            excludedItemIds={excludedItemIds}
            onRemoved={onRemoved}
            onStarting={onStarting}
            onSettled={onSettled}
            renderHeader={renderHeader}
            triggerVariant={triggerVariant}
            triggerClassName={triggerClassName}
            triggerIcon={triggerIcon}
            actionsInChildren={actionsInChildren}>
            {children}
        </EnabledCartSelection>
    );
}

function EnabledCartSelection({
    basket,
    pending: externalPending = false,
    excludedItemIds,
    onRemoved,
    onStarting,
    onSettled,
    renderHeader,
    triggerVariant,
    triggerClassName,
    triggerIcon,
    actionsInChildren = false,
    children,
}: Omit<CartSelectionProps, 'enabled'>) {
    const { t } = useTranslation('cart');
    const tCartDetails = useCartFulfillmentTranslation();
    const { addToast } = useToast();
    const [active, setActive] = useState(false);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [confirmIds, setConfirmIds] = useState<string[]>([]);
    const removeButtonRef = useRef<HTMLButtonElement>(null);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [failed, setFailed] = useState(false);
    const [readbackPending, setReadbackPending] = useState(false);
    const [readbackConfirmed, setReadbackConfirmed] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const currentBasket = useRef(basket);
    currentBasket.current = basket;
    const failedBasket = useRef<ShopperBasketsV2.schemas['Basket'] | null>(null);
    const readbackGeneration = useRef(0);
    const fetcher = useAuthFetcher<BasketActionResponse>();
    const authVersion = useAuth()?.authContextVersion;
    const location = useLocation();
    const locationOwner = useRef({ location, key: location.key });
    if (locationOwner.current.location.key !== location.key) {
        const slotEditorTransition = Boolean(
            // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
            isCartSlotEditorLocation(locationOwner.current.location, location)
            // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
        );
        locationOwner.current = {
            location,
            key: slotEditorTransition ? locationOwner.current.key : location.key,
        };
    }
    const owner = JSON.stringify([basket.basketId, authVersion, locationOwner.current.key]);
    const currentOwner = useRef(owner);
    currentOwner.current = owner;
    const previousOwner = useRef(owner);
    const submission = useRef<{ owner: string; previousData: BasketActionResponse | undefined; count: number } | null>(
        null
    );
    const navigation = useNavigation();
    const slotEditorNavigation = Boolean(
        // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
        navigation.location && !navigation.formMethod && isCartSlotEditorLocation(location, navigation.location)
        // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    );
    const revalidator = useRevalidator();
    const otherMutationsPending = useFetchers().some(
        (request) => request.state !== 'idle' && request.formMethod && request.formMethod.toUpperCase() !== 'GET'
    );
    const updateBasket = useBasketUpdater();
    const items = useMemo(
        () =>
            (basket.productItems ?? []).flatMap((item) =>
                item.itemId &&
                !excludedItemIds?.has(item.itemId) &&
                getBonusProductType(item, basket.bonusDiscountLineItems) !== 'auto'
                    ? [{ id: item.itemId, label: item.productName ?? item.productId ?? item.itemId }]
                    : []
            ),
        [basket.productItems, basket.bonusDiscountLineItems, excludedItemIds]
    );
    useEffect(() => {
        const valid = new Set(items.map((item) => item.id));
        setSelectedIds((previous) => {
            const next = previous.filter((id) => valid.has(id));
            return next.length === previous.length ? previous : next;
        });
    }, [items]);
    const selectItemLabel = useCallback((label: string) => t('selection.item', { name: label }), [t]);
    const validConfirmIds = useMemo(
        () => confirmIds.filter((id) => items.some((item) => item.id === id)),
        [confirmIds, items]
    );

    useEffect(() => {
        if (previousOwner.current === owner) return;
        previousOwner.current = owner;
        onSettled?.();
        submission.current = null;
        readbackGeneration.current += 1;
        failedBasket.current = null;
        setActive(false);
        setConfirmOpen(false);
        setSelectedIds([]);
        setSubmitting(false);
        setFailed(false);
        setReadbackPending(false);
        setReadbackConfirmed(false);
    }, [onSettled, owner]);

    useEffect(() => {
        if ((navigation.state !== 'idle' && !slotEditorNavigation) || items.length === 0) {
            if (navigation.state !== 'idle') onSettled?.();
            submission.current = null;
            setSubmitting(false);
            setActive(false);
            setConfirmOpen(false);
            setSelectedIds([]);
        }
    }, [navigation.state, slotEditorNavigation, items.length, onSettled]);

    useEffect(() => {
        if (readbackPending && readbackConfirmed && revalidator.state === 'idle' && basket !== failedBasket.current) {
            setReadbackPending(false);
        }
    }, [basket, readbackPending, readbackConfirmed, revalidator.state]);

    const refreshBasket = useCallback(() => {
        const generation = ++readbackGeneration.current;
        setReadbackConfirmed(false);
        void revalidator.revalidate().then(
            () => {
                if (generation === readbackGeneration.current) setReadbackConfirmed(true);
            },
            () => {
                if (generation === readbackGeneration.current) setReadbackConfirmed(false);
            }
        );
    }, [revalidator]);

    const recoverBasket = useCallback(() => {
        onSettled?.();
        setSubmitting(false);
        setFailed(true);
        failedBasket.current = currentBasket.current;
        setReadbackPending(true);
        // A lost response can follow a committed write. Read current state before another attempt.
        refreshBasket();
    }, [onSettled, refreshBasket]);

    useEffect(() => {
        const pending = submission.current;
        const result = fetcher.data;
        if (
            !pending ||
            pending.owner !== owner ||
            navigation.state !== 'idle' ||
            fetcher.state === 'submitting' ||
            !result ||
            result === pending.previousData
        ) {
            return;
        }
        // A fast action can finish between renders without an observed submitting/loading state.
        // Attribute each new response to the submission that was made in this basket/context.
        submission.current = null;
        setSubmitting(false);
        if (!result.success || !result.basket || result.basket.basketId !== basket.basketId) {
            recoverBasket();
            return;
        }
        onRemoved?.(result.basket);
        updateBasket(result.basket);
        if (result.basket.productItems?.length) addToast(t('selection.removed', { count: pending.count }), 'success');
        setActive(false);
        setSelectedIds([]);
        setFailed(false);
    }, [
        addToast,
        basket.basketId,
        fetcher.data,
        fetcher.state,
        navigation.state,
        onRemoved,
        onSettled,
        owner,
        recoverBasket,
        t,
        updateBasket,
    ]);

    const pending =
        externalPending || submitting || fetcher.state !== 'idle' || readbackPending || otherMutationsPending;

    return (
        <div className="[&_[data-slot=select-bar-actions]]:bottom-[calc(var(--cart-mobile-summary-spacer,0px)+var(--tab-bar-height,0px))] lg:[&_[data-slot=select-bar-actions]]:bottom-0">
            {failed && (
                <div role="alert" className="mb-3 text-destructive">
                    <p>{tCartDetails('selection.failed')}</p>
                    {readbackPending && (
                        <Button type="button" variant="link" onClick={refreshBasket}>
                            {tCartDetails('selection.refresh')}
                        </Button>
                    )}
                </div>
            )}
            <SelectBar
                actionsInChildren={actionsInChildren}
                renderHeader={renderHeader}
                triggerVariant={triggerVariant}
                triggerClassName={triggerClassName}
                triggerIcon={triggerIcon}
                items={items}
                active={active}
                selectedIds={selectedIds}
                pending={pending}
                labels={{
                    select: tCartDetails('selection.select'),
                    cancel: tCartDetails('selection.cancel'),
                    selectAll: tCartDetails('selection.all'),
                    action: tCartDetails('selection.remove'),
                    selectedCount: (count) => t('selection.count', { count }),
                    selectItem: selectItemLabel,
                }}
                onActiveChange={setActive}
                onSelectionChange={setSelectedIds}
                actionRef={removeButtonRef}
                onAction={(ids) => {
                    setConfirmIds(ids);
                    setConfirmOpen(true);
                }}>
                {children}
            </SelectBar>
            <ConfirmationDialog
                open={confirmOpen}
                onOpenChange={setConfirmOpen}
                onCloseAutoFocus={(event) => {
                    if (!submission.current && removeButtonRef.current) {
                        event.preventDefault();
                        removeButtonRef.current.focus();
                    }
                }}
                title={tCartDetails('selection.confirmTitle')}
                description={t('selection.confirmDescription', { count: validConfirmIds.length })}
                cancelButtonText={tCartDetails('selection.confirmCancel')}
                confirmButtonText={tCartDetails('selection.confirmAction')}
                confirmButtonDisabled={pending || validConfirmIds.length === 0}
                onCancel={() => setConfirmOpen(false)}
                onConfirm={() => {
                    setConfirmOpen(false);
                    const ids = validConfirmIds;
                    if (pending || submission.current) return;
                    const attempt = { owner, previousData: fetcher.data, count: ids.length };
                    submission.current = attempt;
                    onStarting?.(ids);
                    setSubmitting(true);
                    const formData = new FormData();
                    ids.forEach((id) => formData.append('itemId', id));
                    const onRejected = () => {
                        if (submission.current !== attempt || currentOwner.current !== attempt.owner) return;
                        submission.current = null;
                        recoverBasket();
                    };
                    try {
                        void Promise.resolve(
                            fetcher.submit(formData, { method: 'POST', action: resourceRoutes.cartItemsRemove })
                        ).catch(onRejected);
                    } catch {
                        onRejected();
                    }
                }}
            />
        </div>
    );
}
