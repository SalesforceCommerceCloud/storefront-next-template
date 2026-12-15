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
import { lazy, Suspense, useRef, useState, useEffect, useCallback } from 'react';
import { useFetchers, useNavigation, useRevalidator } from 'react-router';
import { useTranslation } from 'react-i18next';
import { buildUrl, isExcludedRoute, useSite } from '@salesforce/storefront-next-runtime/site-context';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { isStoreCartReviewEnabled } from '@/lib/shopper-context/store-change-policy';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle, SheetTrigger, SheetHeader, SheetDescription } from '@/components/ui/sheet';
import { useAuth } from '@/providers/auth';
import { useToast } from '@/components/toast';
import { cn } from '@/lib/utils';
import { isCartSwapRefreshPending } from '@/hooks/use-cart-swap-pending';
import { useAuthFetcher } from '@/hooks/use-auth-fetcher';
import { useCurrentSiteAndLocaleRef } from '@/hooks/use-current-site-and-locale-ref';
import { needsCartSubstitution } from '@/lib/cart/substitution-policy';
import { resourceRoutes } from '@/route-paths';
import type { BasketActionResponse } from '@/routes/types/action-responses';
import type {
    CartSubstituteChoices,
    CartSubstitutionButtonProps,
    CartSubstituteResponse,
} from '@/lib/cart/substitutes';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { useCartReview } from '@/extensions/store-locator/providers/cart-review-context';
import { getCommercePresentationScope, useStoreCommerceState } from '@/extensions/store-locator/providers/context';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
const loadPicker = () => import('@/components/cart/substitution-picker');
const Picker = lazy(loadPicker);
type ChoicesResult = { key: string; value: CartSubstituteResponse };
/** Supported cart lines can be replaced independently of coordinated store switching. */
export default function CartSubstitutionButton({ basket, product }: CartSubstitutionButtonProps) {
    const { t } = useTranslation('cart');
    const { addToast } = useToast();
    const revalidator = useRevalidator();
    const auth = useAuth();
    const site = useSite();
    const config = useConfig();
    const { siteRef, localeRef } = useCurrentSiteAndLocaleRef();
    const mutationKey = `cart-substitute:${basket.basketId}:${product.itemId}`;
    const mutation = useAuthFetcher<BasketActionResponse>({ key: mutationKey });
    const submitted = useRef(false);
    const submittedIdentity = useRef<string | undefined>(undefined);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const applying = mutation.state !== 'idle' || isCartSwapRefreshPending(mutation.data, basket);
    const fetchers = useFetchers(),
        navigation = useNavigation();
    const selection: { scope?: string; pending?: boolean; inventoryId?: string; retained?: boolean } = {};
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    const commerce = useStoreCommerceState();
    const review = useCartReview();
    selection.retained =
        review?.assessment?.lines.some(
            (line) =>
                line.itemId === product.itemId &&
                !line.inventoryMatches &&
                ['unavailable', 'insufficient-quantity'].includes(line.status)
        ) ?? false;
    selection.inventoryId = isStoreCartReviewEnabled(config, basket?.currency)
        ? commerce?.selectedStoreInfo?.inventoryId
        : undefined;
    selection.scope = JSON.stringify([
        getCommercePresentationScope(commerce),
        commerce?.selectedStoreInfo?.id,
        commerce?.selectedStoreInfo?.inventoryId,
        commerce?.selectedStoreInfo?.fulfillmentMode,
    ]);
    selection.pending = !!commerce && (commerce.selectionPending || commerce.selectionError === 'outcome_unknown');
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    const isMutation = (request: { state: string; formMethod?: string }) =>
        request.state !== 'idle' && !!request.formMethod && request.formMethod.toUpperCase() !== 'GET';
    const busy =
        selection.pending ||
        fetchers.some((fetcher) => fetcher.key !== mutationKey && isMutation(fetcher)) ||
        isMutation(navigation);
    const source = basket.productItems?.find((item) => item.itemId === product.itemId);
    const needed =
        config.pages.cart.enableSubstitutions === true &&
        needsCartSubstitution(basket, source, product, selection.inventoryId, selection.retained);
    const identity = JSON.stringify([
        basket.basketId,
        auth?.authContextVersion,
        site.site.id,
        site.locale.id,
        site.currency,
        selection.scope,
    ]);
    useEffect(() => {
        if (
            submitted.current &&
            submittedIdentity.current === identity &&
            !applying &&
            mutation.data?.success === true
        ) {
            submitted.current = false;
            addToast(t('substitutes.applied'), 'success');
        }
    }, [identity, applying, mutation.data, addToast, t]);
    // Keep the current mutation visible while its assessment is invalidated; identity/context changes still close it.
    const neededForUI = needed || (applying && submittedIdentity.current === identity);
    const scope = JSON.stringify([
        basket.basketId,
        basket.lastModified,
        basket.currency,
        source?.productId,
        source?.quantity,
        source?.inventoryId,
        source?.optionItems,
        product.itemId,
        auth?.authContextVersion,
        site.site.id,
        site.locale.id,
        site.currency,
        selection.scope,
        busy,
        neededForUI,
        product.inventory,
        product.inventories,
        product.c_localInventoryId,
    ]);
    const observed = useRef({ scope, revision: 0 });
    if (observed.current.scope !== scope) observed.current = { scope, revision: observed.current.revision + 1 };
    const [openedAt, setOpenedAt] = useState<number>();
    const open = openedAt === observed.current.revision && !busy;
    const [choicesRequest, setChoicesRequest] = useState<{ revision: number; attempt: number }>();
    const [choicesResult, setChoicesResult] = useState<ChoicesResult>();
    const choicesKey =
        choicesRequest?.revision === observed.current.revision
            ? `${choicesRequest.revision}:${choicesRequest.attempt}`
            : undefined;
    const currentChoicesKey = useRef(choicesKey);
    currentChoicesKey.current = choicesKey;
    const choicesSequence = useRef(0);
    const receiveChoices = useCallback((result: ChoicesResult) => {
        if (result.key === currentChoicesKey.current) setChoicesResult(result);
    }, []);
    const warmChoices = () => {
        if (busy || applying || !needed) return;
        const revision = observed.current.revision;
        // Candidate discovery starts only when the picker opens or the shopper retries.
        void loadPicker().catch(() => undefined);
        const next = { revision, attempt: ++choicesSequence.current };
        setChoicesRequest((previous) => (previous?.revision === revision ? previous : next));
    };
    const response = choicesKey && choicesResult?.key === choicesKey ? choicesResult.value : undefined;
    const choicesUrl = buildUrl({
        to: `${resourceRoutes.cartSubstitutes}?${new URLSearchParams({ itemId: product.itemId ?? '' })}`,
        urlConfig: isExcludedRoute(resourceRoutes.cartSubstitutes, config.url)
            ? { ...config.url, prefix: undefined }
            : config.url,
        params: { siteId: siteRef, localeId: localeRef },
    });
    if (!neededForUI) return null;
    return (
        <Sheet
            open={open}
            onOpenChange={(value) => {
                if (applying) return;
                if (value) {
                    mutation.reset();
                    submitted.current = false;
                    warmChoices();
                }
                if (!value) {
                    setChoicesRequest(undefined);
                }
                setOpenedAt(value ? observed.current.revision : undefined);
            }}>
            {choicesKey && (
                <LoadSubstitutionChoices
                    key={choicesKey}
                    requestKey={choicesKey}
                    url={choicesUrl}
                    receive={receiveChoices}
                />
            )}
            <SheetTrigger asChild data-slot="cart-substitution-trigger">
                <Button
                    ref={triggerRef}
                    onPointerEnter={() => {
                        void loadPicker().catch(() => undefined);
                    }}
                    onFocus={() => {
                        void loadPicker().catch(() => undefined);
                    }}
                    variant="default"
                    size="sm"
                    className="px-3"
                    disabled={!!busy || applying}
                    aria-label={t('substitutes.findFor', {
                        name: product.productName || product.name || product.productId,
                    })}>
                    {t('substitutes.find')}
                </Button>
            </SheetTrigger>
            {open && (
                <SheetContent
                    onCloseAutoFocus={(event) => {
                        if (!triggerRef.current || triggerRef.current.closest('[hidden]')) {
                            const heading =
                                document.querySelector<HTMLElement>('[data-mini-cart-heading]') ??
                                document.querySelector<HTMLElement>('[data-cart-heading]');
                            if (heading) {
                                event.preventDefault();
                                heading.focus();
                            }
                        }
                    }}
                    side="right"
                    className={cn(
                        'w-full gap-0 overflow-hidden p-0 sm:w-[min(32rem,100vw)] sm:max-w-none',
                        applying && '[&>button]:hidden'
                    )}
                    data-slot="cart-substitution-sheet"
                    data-swap-pending={applying || undefined}
                    onEscapeKeyDown={(event) => {
                        if (applying) event.preventDefault();
                    }}
                    onInteractOutside={(event) => {
                        if (applying) event.preventDefault();
                    }}>
                    <SheetHeader className="shrink-0 px-5 pb-4 pt-7 pr-12 text-left sm:px-6 sm:pr-12">
                        <SheetTitle className="text-2xl font-extrabold tracking-tight sm:text-3xl">
                            {t('substitutes.swapTitle', {
                                name: product.productName || product.name || product.productId,
                            })}
                        </SheetTitle>
                        <SheetDescription className="text-base leading-relaxed">
                            {t('substitutes.swapDescription', {
                                name: product.productName || product.name || product.productId,
                            })}
                        </SheetDescription>
                    </SheetHeader>
                    <Suspense
                        fallback={
                            <p role="status" className="p-5">
                                {t('substitutes.loading')}
                            </p>
                        }>
                        <Picker
                            basket={basket}
                            product={product}
                            onClose={() => {
                                if (!applying) {
                                    setChoicesRequest(undefined);
                                    setOpenedAt(undefined);
                                }
                            }}
                            response={response}
                            loading={!response}
                            onRetry={() => {
                                // Retry is a fresh read, never an automatic repeat of an uncertain PATCH.
                                if (mutation.data?.success === false) void revalidator.revalidate();
                                mutation.reset();
                                submitted.current = false;
                                setChoicesRequest({
                                    revision: observed.current.revision,
                                    attempt: ++choicesSequence.current,
                                });
                            }}
                            applying={applying}
                            failed={mutation.data?.success === false}
                            onApply={(choices: CartSubstituteChoices, productId: string) => {
                                if (submitted.current || busy) return;
                                submitted.current = true;
                                submittedIdentity.current = identity;
                                const action = buildUrl({
                                    to: resourceRoutes.cartItemSubstitute,
                                    urlConfig: isExcludedRoute(resourceRoutes.cartItemSubstitute, config.url)
                                        ? { ...config.url, prefix: undefined }
                                        : config.url,
                                    params: { siteId: siteRef, localeId: localeRef },
                                });
                                void mutation.submit(
                                    {
                                        itemId: choices.itemId,
                                        productId,
                                        sourceProductId: choices.productId,
                                        basketLastModified: choices.basketLastModified,
                                        storeId: choices.storeId ?? '',
                                    },
                                    { method: 'POST', action }
                                );
                            }}
                        />
                    </Suspense>
                </SheetContent>
            )}
        </Sheet>
    );
}

/** One intent-scoped read; unmount/reset aborts it when identity, basket or selection changes. */
function LoadSubstitutionChoices({
    requestKey,
    url,
    receive,
}: {
    requestKey: string;
    url: string;
    receive: (result: ChoicesResult) => void;
}) {
    const { load, reset, data, state } = useAuthFetcher<CartSubstituteResponse>();
    useEffect(() => {
        void load(url);
        return () => reset();
    }, [load, reset, url]);
    useEffect(() => {
        if (state === 'idle' && data) receive({ key: requestKey, value: data });
    }, [data, state, requestKey, receive]);
    return null;
}
