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
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
    type MouseEvent,
    type ReactNode,
} from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import type { CartBookedSlot } from '@/components/cart/slot-card';
import type { CartFulfillmentContext } from '@/components/cart/cart-fulfillment-summary';
import { getPreConfirmedCache, readPreSelectedSlot } from '@/extensions/delivery-slots/lib/pre-selected-slot-cookie';
import { CART_SLOT_QUERY_PARAM, projectCartSlot, projectConfirmedCartSlot } from '@/lib/cart/cart-slot-context';
import type { AppConfig } from '@/types/config';
import { useAuthoritativeSlotStore } from '@/extensions/delivery-slots/lib/use-authoritative-slot-store';
import { setCartSlotPanel } from '@/extensions/delivery-slots/components/cart-slot-owner-context';
import { useAuth } from '@/providers/auth';
import { useNavigate } from '@/hooks/use-navigate';
import { routes } from '@/route-paths';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { useStoreLocator } from '@/extensions/store-locator/providers/store-locator';

const BOOKED_EVENT = 'sfcc:delivery-slot-booked';
const CLEARED_EVENT = 'sfcc:delivery-slot-cleared';
const OPEN_QUERY_VALUE = 'change';

interface CartSlotBridgeProps {
    initialSlot?: CartBookedSlot | null;
    basketId?: string;
    postalCode?: string;
    shippingMethodId?: string;
    children: (context?: CartFulfillmentContext) => ReactNode;
}

/** Display and dialog composition only; the delivery-slot extension owns all booking mutations. */
export default function CartSlotBridge(props: CartSlotBridgeProps) {
    const config = useConfig() as AppConfig;
    const enabled = config.deliverySlots?.enabled === true && config.deliverySlots.mode === 'store';
    if (!enabled) return <>{props.children(undefined)}</>;
    const scope = JSON.stringify([enabled, props.basketId, props.postalCode, props.shippingMethodId]);
    return <CartSlotBridgeContent {...props} enabled={enabled} scope={scope} />;
}

function CartSlotBridgeContent({
    initialSlot,
    basketId,
    postalCode,
    shippingMethodId,
    children,
    enabled,
    scope,
}: CartSlotBridgeProps & { enabled: boolean; scope: string }) {
    const authoritativeStoreId = useAuthoritativeSlotStore();
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    const selectedStoreInfo = useStoreLocator((state) => state.selectedStoreInfo);
    const [requireStoreSelection, setRequireStoreSelection] = useState(false);
    const [searchParams, setSearchParams] = useSearchParams();
    const location = useLocation();
    const navigate = useNavigate();
    const auth = useAuth();
    const registered = auth?.userType === 'registered';
    const openRequested = enabled && searchParams.get(CART_SLOT_QUERY_PARAM) === OPEN_QUERY_VALUE;
    const open = openRequested && registered;
    useEffect(() => {
        if (openRequested && !registered) {
            void navigate(`${routes.login}?returnUrl=${encodeURIComponent(location.pathname + location.search)}`, {
                replace: true,
            });
        }
    }, [openRequested, registered, navigate, location.pathname, location.search]);
    const panelMounted = useRef(open);
    if (open) panelMounted.current = true;
    const wasOpen = useRef(open);
    const returnFocusTarget = useRef<HTMLElement | null>(null);
    const active = useRef(true);
    // A new token on every context transition prevents stale callbacks from becoming
    // valid again if the shopper later returns to the same basket and shipping method.
    const scopeToken = useMemo(() => ({ scope }), [scope]);
    const currentScope = useRef(scopeToken);
    // Each open session owns its async callbacks, even when the basket scope is unchanged.
    const pickerSession = useMemo(() => ({ open, scopeToken }), [open, scopeToken]);
    const currentSession = useRef(pickerSession);
    useLayoutEffect(() => {
        currentSession.current = pickerSession;
    }, [pickerSession]);
    useLayoutEffect(() => {
        if (currentScope.current !== scopeToken) {
            currentScope.current = scopeToken;
            returnFocusTarget.current = null;
        }
    }, [scopeToken]);
    useEffect(() => {
        active.current = true;
        return () => {
            active.current = false;
        };
    }, []);
    useEffect(() => {
        if (open) {
            wasOpen.current = true;
            return;
        }
        if (!wasOpen.current) return;
        wasOpen.current = false;
        const target = returnFocusTarget.current;
        returnFocusTarget.current = null;
        if (!target) return;
        // The controlled owner sheet has no SheetTrigger; restore after its focus-scope cleanup.
        const timer = window.setTimeout(() => {
            if (active.current && currentScope.current === scopeToken && target.isConnected)
                target.focus({ preventScroll: true });
        }, 0);
        return () => window.clearTimeout(timer);
    }, [open, scopeToken]);

    const subscribe = useCallback((notify: () => void) => {
        window.addEventListener(BOOKED_EVENT, notify);
        window.addEventListener(CLEARED_EVENT, notify);
        return () => {
            window.removeEventListener(BOOKED_EVENT, notify);
            window.removeEventListener(CLEARED_EVENT, notify);
        };
    }, []);
    const getSnapshot = useCallback(() => {
        if (!enabled) return 'null';
        try {
            return JSON.stringify(
                (() => {
                    const held = readPreSelectedSlot();
                    const confirmed = getPreConfirmedCache();
                    return {
                        slot: projectCartSlot(held) ?? projectConfirmedCartSlot(confirmed),
                        storeId: held?.storeId ?? confirmed?.storeId,
                    };
                })()
            );
        } catch {
            // A malformed display cookie does not establish a booking.
            return 'null';
        }
    }, [enabled]);
    // The request cookie can reserve space, but cannot authorize a booked store.
    // React uses this same neutral snapshot for the initial hydration render.
    const serverSnapshot = useMemo(
        () => (initialSlot ? JSON.stringify({ slot: initialSlot, verifying: true }) : 'null'),
        [initialSlot]
    );
    const getServerSnapshot = useCallback(() => serverSnapshot, [serverSnapshot]);
    const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
    const current = useMemo(
        () => JSON.parse(snapshot) as { slot: CartBookedSlot | null; storeId?: string; verifying?: boolean } | null,
        [snapshot]
    );
    const slot = current?.slot ?? null;
    const needsRebooking = Boolean(
        slot && (!authoritativeStoreId || !current?.storeId || current.storeId !== authoritativeStoreId)
    );
    const staleSelectedStore = Boolean(current?.storeId && current.storeId !== authoritativeStoreId);
    useEffect(() => {
        if (open) setRequireStoreSelection(staleSelectedStore);
        // Sample the authoritative store only when an editor session opens.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);
    let preferredMode: 'delivery' | 'pickup' | undefined;
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    if (authoritativeStoreId && selectedStoreInfo?.id === authoritativeStoreId) {
        const mode = selectedStoreInfo.fulfillmentMode;
        if (mode === 'delivery' || mode === 'pickup') preferredMode = mode;
    }
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    const openContext = useCallback(
        (event?: MouseEvent<HTMLElement>) => {
            if (!enabled || !active.current || currentScope.current !== scopeToken || open) return;
            if (!registered) {
                const next = new URLSearchParams(location.search);
                next.set(CART_SLOT_QUERY_PARAM, OPEN_QUERY_VALUE);
                void navigate(`${routes.login}?returnUrl=${encodeURIComponent(`${location.pathname}?${next}`)}`);
                return;
            }
            setRequireStoreSelection(false);
            // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
            // A booking for another store must be reconciled through the normal
            // store chooser before the shopper can reserve a new slot.
            try {
                const bookedStore = (readPreSelectedSlot() ?? getPreConfirmedCache())?.storeId;
                setRequireStoreSelection(Boolean(bookedStore && bookedStore !== selectedStoreInfo?.id));
            } catch {
                setRequireStoreSelection(true);
            }
            // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
            const target = event?.currentTarget ?? document.activeElement;
            returnFocusTarget.current = target instanceof HTMLElement && target !== document.body ? target : null;
            setSearchParams(
                (previous) => {
                    const next = new URLSearchParams(previous);
                    next.set(CART_SLOT_QUERY_PARAM, OPEN_QUERY_VALUE);
                    return next;
                },
                { preventScrollReset: true }
            );
        },
        [
            enabled,
            open,
            scopeToken,
            setSearchParams,
            // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
            selectedStoreInfo,
            setRequireStoreSelection,
            registered,
            navigate,
            location.pathname,
            location.search,
        ]
    );
    const closeContext = useCallback(() => {
        if (!active.current || currentScope.current !== scopeToken || currentSession.current !== pickerSession || !open)
            return;
        setSearchParams(
            (previous) => {
                if (previous.get(CART_SLOT_QUERY_PARAM) !== OPEN_QUERY_VALUE) return previous;
                const next = new URLSearchParams(previous);
                next.delete(CART_SLOT_QUERY_PARAM);
                return next;
            },
            { replace: true, preventScrollReset: true }
        );
    }, [open, pickerSession, scopeToken, setSearchParams]);
    const context = useMemo(
        () =>
            enabled
                ? {
                      bookedSlot: slot ?? undefined,
                      openContext,
                      needsRebooking,
                      verifying: current?.verifying,
                      preferredMode,
                  }
                : undefined,
        [enabled, slot, openContext, needsRebooking, current?.verifying, preferredMode]
    );
    const panelProps = useMemo(
        () => ({
            open,
            onClose: closeContext,
            requireStoreSelection: requireStoreSelection || (open && !wasOpen.current && staleSelectedStore),
            initialMode: slot ? (slot.mode === 'pickup' ? ('collect' as const) : ('deliver' as const)) : undefined,
            initialSlot: slot && !staleSelectedStore ? { startTime: slot.startTime, endTime: slot.endTime } : null,
            basketId,
            postalCode,
            shippingMethodId,
        }),
        [open, closeContext, requireStoreSelection, staleSelectedStore, slot, basketId, postalCode, shippingMethodId]
    );
    useLayoutEffect(() => {
        if (panelMounted.current) setCartSlotPanel(panelProps);
    }, [panelProps]);
    useLayoutEffect(
        () => () => {
            setCartSlotPanel((previous) => (previous ? { ...previous, open: false } : null));
        },
        []
    );

    return <>{children(context)}</>;
}
