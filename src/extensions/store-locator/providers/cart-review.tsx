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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { isStoreCartFulfillmentMode } from '@/lib/shopper-context/store-change-policy';
import { useCallback, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { useFetchers, useNavigation, useRevalidator } from 'react-router';
import { useAuthFetcher as useFetcher } from '@/hooks/use-auth-fetcher';
import {
    CartReviewContext,
    type CartReviewState,
    type CartReviewResponse,
} from '@/extensions/store-locator/providers/cart-review-context';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { buildUrl, isExcludedRoute, useSite } from '@salesforce/storefront-next-runtime/site-context';
import { isStoreCartAssessmentForBasket, type StoreCartSelection } from '@/lib/cart/store-cart/assessment';
import type { ShopperBasketsV2 } from '@/scapi';
import { resourceRoutes } from '@/route-paths';
import { useAuth } from '@/providers/auth';
import { useCurrentSiteAndLocaleRef } from '@/hooks/use-current-site-and-locale-ref';
import {
    getCommercePresentationScope,
    isStoreQualificationPending,
    useStoreCommerceState,
} from '@/extensions/store-locator/providers/context';
import { isStoreCartReviewEnabled } from '@/extensions/store-locator/lib/store-cart-review/config';

type Basket = ShopperBasketsV2.schemas['Basket'];
type Received = { tag: string; value: CartReviewResponse };
// Presentation freshness only. Basket/context changes and server checkout validation bypass this interval.
const REVIEW_FOCUS_MAX_AGE_MS = 30_000;
/** Read-only fetchers are keyed separately from the cart, so rechecking never remounts its edit controls. */
function ReadReview({ url, tag, receive }: { url: string; tag: string; receive: (value: Received) => void }) {
    const { load, reset, state, data } = useFetcher<CartReviewResponse>();
    const [settled, setSettled] = useState(false);
    useEffect(() => {
        let active = true;
        const finish = () => {
            if (active) setSettled(true);
        };
        void load(url).then(finish, finish);
        return () => {
            active = false;
            reset();
        };
    }, [load, reset, url]);
    useEffect(() => {
        if (settled && state === 'idle')
            receive({
                tag,
                value:
                    data && typeof data === 'object' && typeof data.success === 'boolean'
                        ? data
                        : { success: false, code: 'STORE_CART_UNVERIFIED' },
            });
    }, [settled, state, data, receive, tag]);
    return null;
}

/** Mount on the real cart under the same native capability switch as server checkout validation. */
export function CartReviewProvider({
    basket,
    initialReview,
    initialReviewPromise,
    basketLoading = false,
    initialReviewPending = false,
    children,
}: PropsWithChildren<{
    basket: Basket;
    initialReview?: CartReviewResponse;
    initialReviewPromise?: Promise<CartReviewResponse | undefined>;
    basketLoading?: boolean;
    initialReviewPending?: boolean;
}>) {
    const config = useConfig();
    const { currency } = useSite();
    const [settled, setSettled] = useState<{
        promise: Promise<CartReviewResponse | undefined>;
        value?: CartReviewResponse;
    }>();
    useEffect(() => {
        if (!initialReviewPromise) return;
        let active = true;
        const receive = (value: CartReviewResponse | undefined) => {
            if (active) setSettled({ promise: initialReviewPromise, value });
        };
        void initialReviewPromise.then(receive, () => receive({ success: false, code: 'STORE_CART_UNVERIFIED' }));
        return () => {
            active = false;
        };
    }, [initialReviewPromise]);
    const deferredPending = !!initialReviewPromise && settled?.promise !== initialReviewPromise;
    const deferredReview = initialReviewPromise
        ? settled?.promise === initialReviewPromise
            ? settled.value
            : undefined
        : initialReview;
    // A cold mini cart has no basket currency yet. Use the site currency so receiving
    // its first basket does not insert a new wrapper and remount the open dialog.
    if (!isStoreCartReviewEnabled(config, basket.currency ?? currency)) return children;
    return (
        <ActiveCartReview
            basket={basket}
            initialReview={deferredReview}
            basketLoading={basketLoading}
            initialReviewPending={initialReviewPending || deferredPending}>
            {children}
        </ActiveCartReview>
    );
}

function ActiveCartReview({
    basket,
    initialReview,
    basketLoading = false,
    initialReviewPending = false,
    children,
}: PropsWithChildren<{
    basket: Basket;
    initialReview?: CartReviewResponse;
    basketLoading?: boolean;
    initialReviewPending?: boolean;
}>) {
    const keep = useFetcher<{ success?: boolean; code?: string }>({ key: 'store-cart-keep-retained' });
    const resetKeep = keep.reset;
    const config = useConfig();
    const authContextVersion = useAuth()?.authContextVersion;
    const { site } = useSite();
    const { siteRef, localeRef } = useCurrentSiteAndLocaleRef();
    const commerce = useStoreCommerceState();
    const fetchers = useFetchers();
    const navigation = useNavigation();
    const revalidator = useRevalidator();
    const isMutation = (request: { state: string; formMethod?: string; formAction?: string }) => {
        if (request.state === 'idle' || !request.formMethod || request.formMethod.toUpperCase() === 'GET') return false;
        const path = new URL(request.formAction ?? '/', 'https://storefront.invalid').pathname;
        return ![resourceRoutes.wishlistAdd, resourceRoutes.wishlistRemove].some((action) => path.endsWith(action));
    };
    const mutationPending = fetchers.some(isMutation) || isMutation(navigation);
    const qualificationPending = isStoreQualificationPending(commerce);
    const pending = mutationPending || qualificationPending || revalidator.state !== 'idle';
    const basketIdentity = JSON.stringify([
        basket.basketId,
        basket.lastModified,
        basket.currency,
        basket.productItems?.map((item) => [
            item.itemId,
            item.productId,
            item.quantity,
            item.inventoryId,
            item.optionItems,
        ]),
    ]);
    // Local response association only. An edit start/end or new loader snapshot must never revive an older result.
    // The mini cart starts this read alongside its basket/products request. Adopting that
    // first snapshot does not restart the in-flight read; the native hash below must still match.
    const awaitingInitialBasket = useRef(basketLoading);
    const observed = useRef({ basket, basketIdentity, pending, revision: 0 });
    if (
        observed.current.basket !== basket ||
        observed.current.basketIdentity !== basketIdentity ||
        observed.current.pending !== pending
    ) {
        const invalidate = !awaitingInitialBasket.current || observed.current.pending !== pending;
        observed.current = {
            basket,
            basketIdentity,
            pending,
            revision: observed.current.revision + (invalidate ? 1 : 0),
        };
    }
    if (!basketLoading) awaitingInitialBasket.current = false;
    const [attempt, setAttempt] = useState(0);
    const [assessmentResult, setAssessmentResult] = useState<Received>();
    const selected = commerce?.selectedStoreInfo;
    const expected: StoreCartSelection | undefined =
        site?.id &&
        selected?.id &&
        selected.inventoryId &&
        isStoreCartFulfillmentMode(selected.fulfillmentMode) &&
        commerce?.contextRevision
            ? {
                  siteId: site.id,
                  storeId: selected.id,
                  inventoryId: selected.inventoryId,
                  fulfillmentMode: selected.fulfillmentMode,
                  contextRevision: commerce.contextRevision,
              }
            : undefined;
    const tag = JSON.stringify([
        getCommercePresentationScope(commerce),
        authContextVersion,
        site?.id,
        localeRef,
        observed.current.revision,
        attempt,
    ]);
    const currentTag = useRef(tag);
    currentTag.current = tag;
    const receiveAssessment = useCallback((result: Received) => {
        if (result.tag === currentTag.current) setAssessmentResult(result);
    }, []);
    // Initial data comes from the cart loader. It applies only to that snapshot and render scope.
    const seed = useRef({ basket, initialReview, tag });
    if (seed.current.basket !== basket || seed.current.initialReview !== initialReview)
        seed.current = { basket, initialReview, tag };
    const response =
        assessmentResult?.tag === tag
            ? assessmentResult.value
            : seed.current.tag === tag
              ? seed.current.initialReview
              : undefined;
    const freshness = useRef({ tag, response, receivedAt: Date.now() });
    if (freshness.current.tag !== tag || freshness.current.response !== response)
        freshness.current = { tag, response, receivedAt: Date.now() };
    const candidate = response?.success && 'assessment' in response ? response.assessment : undefined;
    const assessment =
        !pending && candidate && expected && isStoreCartAssessmentForBasket(candidate, basket, expected)
            ? candidate
            : undefined;
    const error: CartReviewState['error'] =
        response && !assessment
            ? !response.success && response.code !== 'STORE_CART_STALE'
                ? 'unverified'
                : 'stale'
            : undefined;
    const inventoryBlocked =
        !assessment ||
        !assessment.inventoryReady ||
        assessment.status !== 'ready' ||
        pending ||
        basketLoading ||
        initialReviewPending;
    const refresh = useCallback(() => {
        resetKeep();
        setAttempt((value) => value + 1);
    }, [resetKeep]);
    const retry = useCallback(() => {
        refresh();
        void revalidator.revalidate();
    }, [refresh, revalidator]);
    useEffect(() => {
        const onReturn = () => {
            if (document.visibilityState !== 'visible' || pending || basketLoading || initialReviewPending || !response)
                return;
            const now = Date.now();
            const age = now - freshness.current.receivedAt;
            if (age >= 0 && age < REVIEW_FOCUS_MAX_AGE_MS) return;
            // Coalesce focus + visibilitychange before React commits the invalidation.
            freshness.current.receivedAt = now;
            refresh();
        };
        window.addEventListener('focus', onReturn);
        document.addEventListener('visibilitychange', onReturn);
        return () => {
            window.removeEventListener('focus', onReturn);
            document.removeEventListener('visibilitychange', onReturn);
        };
    }, [refresh, pending, basketLoading, initialReviewPending, response]);
    const url = buildUrl({
        to: resourceRoutes.storeCartReview,
        urlConfig: isExcludedRoute(resourceRoutes.storeCartReview, config.url)
            ? { ...config.url, prefix: undefined }
            : config.url,
        params: { siteId: siteRef, localeId: localeRef },
    });
    const state: CartReviewState = {
        storeName: selected?.name ?? selected?.id ?? '',
        assessment,
        loading: !response || pending || basketLoading || initialReviewPending,
        error:
            pending || basketLoading || initialReviewPending
                ? undefined
                : keep.data?.success === false
                  ? 'unverified'
                  : error,
        inventoryBlocked,
        mutationPending: pending,
        retry,
        keepItem: (itemId: string) => {
            if (
                pending ||
                !assessment?.lines.some((line) => line.itemId === itemId && line.status === 'needs-inventory-update')
            )
                return;
            const form = new FormData();
            form.set('intent', 'keep');
            form.set('itemId', itemId);
            void keep.submit(form, {
                method: 'POST',
                action: buildUrl({
                    to: resourceRoutes.cartItemSubstitute,
                    urlConfig: isExcludedRoute(resourceRoutes.cartItemSubstitute, config.url)
                        ? { ...config.url, prefix: undefined }
                        : config.url,
                    params: { siteId: siteRef, localeId: localeRef },
                }),
            });
        },
    };
    return (
        <CartReviewContext.Provider value={state}>
            {(basketLoading || !!basket.productItems?.length) && !pending && !initialReviewPending && !response && (
                <ReadReview key={tag} url={url} tag={tag} receive={receiveAssessment} />
            )}
            {children}
        </CartReviewContext.Provider>
    );
}
