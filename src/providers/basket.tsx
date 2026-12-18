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
import {
    createContext,
    type PropsWithChildren,
    useCallback,
    useEffect,
    useContext,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react';
import { useFetchers } from 'react-router';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import {
    getCommercePresentationScope,
    isStoreQualificationPending,
    useStoreCommerceState,
} from '@/extensions/store-locator/providers/context';
import { reportStaleCommerceResponse } from '@/extensions/store-locator/lib/stale-response';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import type { ShopperBasketsV2 } from '@/scapi';
import { useScapiFetcher } from '@/hooks/use-scapi-fetcher';
import { useScapiFetcherEffect } from '@/hooks/use-scapi-fetcher-effect';
import { BasketItemStateProvider } from '@/providers/basket-item-state';
import { parseBasketCookie, type BasketSnapshot } from '@/lib/basket/cookie';
import type { BasketRefreshResult } from '@/lib/basket/refresh';

// Cookie changes are not observable via an event; the store returns a noop unsubscribe and relies on existing
// re-render triggers (updater callbacks on mutations) to refresh. useSyncExternalStore guarantees SSR (null) and
// client (cookie) snapshots can diverge without a hydration-mismatch warning.
// oxlint-disable-next-line @typescript-eslint/no-empty-function
const subscribeBasketCookie = () => () => {};
const getServerBasketCookieSnapshot = (): BasketSnapshot | null => null;

// Cookie and loader snapshots can have equal fields but different references; useMemo alone cannot preserve
// their identity. Shallowly compare all own fields for the context merge and props-sync bail-out. Primitive custom
// fields are included; nested values are compared by reference and missing keys differ from undefined-valued keys.
// When JSON serialization changes either, keep the existing cookie-wins behavior rather than normalizing props.
const isSameSnapshot = (a?: BasketSnapshot | null, b?: BasketSnapshot | null): boolean => {
    if (a === b) return true;
    if (!a || !b) return false;
    const keys = Object.keys(a);
    return (
        keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && Object.is(a[key], b[key]))
    );
};

export type BasketProviderValue = {
    snapshot?: BasketSnapshot | null;
    commerceScope?: string;
    current?: ShopperBasketsV2.schemas['Basket'];
    /** Whether the full basket has been hydrated */
    hydrated?: boolean;
    /** Error encountered during hydration, if any */
    error?: string[] | null;
};

const defaultCreateSnapshot = (basket: ShopperBasketsV2.schemas['Basket']): BasketSnapshot => ({
    basketId: basket.basketId ?? '',
    totalItemCount: Number(
        (basket.productItems ?? []).reduce((sum, item) => sum + (item.quantity ?? 1), 0).toFixed(12)
    ),
    uniqueProductCount: (basket.productItems ?? []).length,
    lastModified: basket.lastModified ?? '',
});

/*
 * Shared basket context that exposes snapshot data, current basket data, and hydration state.
 * `hydrated` indicates whether a full basket load has been attempted.
 * `error` holds any hydration errors from the last attempt.
 */
const BasketContext = createContext<BasketProviderValue>({
    snapshot: undefined,
    current: undefined,
    hydrated: undefined,
    error: undefined,
});

type BasketUpdater = {
    publishRefresh: (result: BasketRefreshResult) => void;
    setBasket: (next: BasketProviderValue | ((prev: BasketProviderValue | undefined) => BasketProviderValue)) => void;
    /**
     * Imperatively load the full basket. Safe to call from anywhere — the provider owns the underlying SCAPI fetcher
     * and dedupes by tracking the in-flight basket id. While a load is in flight, repeat calls are no-ops; on success
     * the loaded data is written to context (so callers gating on `current` short-circuit naturally); on failure the
     * in-flight ref is cleared so a retry can proceed.
     */
    loadBasket: () => void;
    /**
     * Force a re-fetch of the full basket for the SAME basket id, bypassing `loadBasket`'s "already loaded" dedup.
     * Needed when a mutation persisted server-side but its response never reached `current` — a mini-cart line
     * quantity change flushed as the panel closes (see use-cart-quantity-update.ts) submits from a component that
     * unmounts before the response lands, so `current` stays on the old revision while the basket cookie advances.
     * Reconciling `current` from that newer cookie revision keeps `useBasket()` consumers (e.g. the PDP inline
     * stepper) live without waiting for a mini-cart reopen. In-flight calls for the same id are still de-duped.
     */
    reconcileBasket: () => void;
};

const BasketUpdaterContext = createContext<BasketUpdater | undefined>(undefined);

// Mini-cart open/panel-mounted state lives in the standalone mini-cart store (`@/hooks/mini-cart-store`), not in a
// context here. Two reasons: `resource.basket-products`' `shouldRevalidate` needs a synchronous read from outside the
// React tree, which context cannot serve; and slice-scoped subscriptions keep toggling the sheet from re-rendering
// unrelated basket consumers (the isolation a separate context used to provide, now at slice granularity).

/**
 * Provider for basket data that's typically retrieved by the basket middleware.
 * Exposes a setter so any component can update the basket state after lazy loads.
 *
 * ## Two-source state model
 *
 * The effective snapshot exposed on the context is derived from two independent inputs, merged in a single `useMemo`:
 *
 * 1. **Props** (`snapshot`, `basket`) — typically passed down from a route loader that reads the basket middleware's
 *    request-scoped context. Set on SSR and on every loader revalidation.
 * 2. **`__sfdc_basket` cookie** — written by the basket middleware's response step (`Set-Cookie`) and by client-side
 *    mutations. Read on the client via `useSyncExternalStore`. Treated as ground truth post-hydration: it overrides
 *    the prop snapshot whenever present.
 *
 * The merge rule is `cookieSnapshot ?? state.snapshot`, i.e. cookie wins whenever the visitor has one. When the cookie
 * shallowly matches the props snapshot field for field, the props snapshot object is kept: a new object with the same data would
 * change the context identity right after hydration, re-rendering consumers and potentially interrupting hydration
 * of pending Suspense boundaries.
 * This avoids identity changes for the default flat snapshot and primitive custom fields. Nested custom values and
 * keys omitted by cookie JSON serialization retain the existing cookie-wins behavior, not structural deduplication.
 *
 * ## Why two sources — enabling cache-safe SSR
 *
 * This split is what allows a caller to decide, per request, how much per-visitor state to bake into the SSR HTML.
 * Two scenarios the model is designed to support:
 *
 * - **Shared HTML caching.** If a route emits SSR HTML that may be served from a shared cache (e.g. a guest segment
 *   at a CDN), the caller can pass `snapshot={null}` so no per-visitor count is serialized. After hydration, the
 *   client reads the visitor's own cookie and fills the counter in — the cached HTML stays visitor-agnostic, but
 *   the UI still reflects the current visitor's basket.
 * - **Per-user or uncached HTML.** If the caller knows the response is per-user (uncached, or cached under a per-user
 *   key), it can pass the middleware snapshot directly. The badge renders with the correct count during SSR, no
 *   post-hydration flash.
 *
 * The provider itself is indifferent to which mode the caller picks; the contract is simply "whatever you pass as
 * `snapshot` ends up in the SSR HTML, and the cookie will augment or correct it on the client."
 *
 * ## SSR → hydrate → augment lifecycle
 *
 * The mechanism that makes the above possible is a single `useSyncExternalStore` call with asymmetric snapshot
 * functions:
 *
 *   - `getServerSnapshot` returns `null` — the value baked into SSR HTML.
 *   - `getSnapshot` reads `document.cookie` — available only on the client.
 *
 * React's `useSyncExternalStore` contract explicitly permits the server and client snapshots to diverge without
 * emitting a hydration-mismatch warning. It is the **only** hook that offers this guarantee; reaching for plain
 * `useEffect` + `useState` for the same trick would either warn on hydration or flicker a tick after first paint.
 *
 * Flow when the caller opts out of baking the snapshot (e.g. shared SSR HTML):
 *
 * ```
 *  SSR                         Hydration                    Post-hydration
 *  ───                         ─────────                    ──────────────
 *  props.snapshot = null       1st client commit replays    getSnapshot re-reads
 *  cookieSnapshot = null       getServerSnapshot = null     cookie → fresh snapshot
 *  → effective = null          → identical DOM, no warning  → context re-renders,
 *  → HTML: "0 items"                                          badge shows the visitor's
 *                                                             own count
 * ```
 *
 * When the caller passes a real `snapshot`, the same flow applies but `effective` starts as the prop snapshot and is
 * then corrected (or confirmed) by the cookie after hydration.
 *
 * ## Load-bearing invariants
 *
 * These are prerequisites for the cache-safe SSR property above. Breaking any of them removes the guarantee that SSR
 * HTML is safe to share across visitors when the caller passes `snapshot={null}`:
 *
 * - `getServerBasketCookieSnapshot` must return `null`. Any non-null value would be baked into the SSR HTML and
 *   defeat the opt-out.
 * - The cookie-derived snapshot must take precedence over the prop snapshot in the context value
 *   (`cookieSnapshot ?? state.snapshot`). Reversing the order would let a stale or foreign prop snapshot win over
 *   the visitor's own cookie.
 * - The per-provider snapshot cache (`cacheRef` inside the component) is required for referential stability.
 *   `useSyncExternalStore` compares successive `getSnapshot` return values with `Object.is`; without the cache,
 *   every call would allocate a fresh object, fail the comparison, and drive an infinite render loop. The cache
 *   lives on a ref (not module scope) so concurrent SSR requests in the same process cannot observe each other's
 *   state — important even though `getServerSnapshot` always returns `null` today, because it keeps the code
 *   resilient to future changes (and to reviewer scrutiny).
 * - The `getSnapshot` callback passed to `useSyncExternalStore` must itself be stable across renders; a fresh
 *   function reference would force the store to re-subscribe and re-read on every render. The component wraps it
 *   in `useCallback` with empty deps so the ref-backed closure stays identity-stable.
 * - `subscribe` is a noop because cookies emit no events. Re-reads are triggered indirectly by other re-renders
 *   (mutations → `setBasket` → context change → descendants re-render → store snapshot re-read).
 *
 * @param props - Provider props.
 * @param props.children - Children to render within the provider.
 * @param props.basket - Full basket payload when available.
 * @param props.snapshot - Basket snapshot payload when available. Pass `null`
 *   to keep per-visitor state out of the SSR HTML (cache-safe mode); pass the
 *   middleware snapshot to render the counter during SSR (per-user mode).
 * @example
 * ```tsx
 * <BasketProvider snapshot={basketSnapshot}>
 *   <App />
 * </BasketProvider>
 * ```
 *
 * @example
 * ```tsx
 * <BasketProvider basket={basket} snapshot={basketSnapshot}>
 *   <Cart />
 * </BasketProvider>
 * ```
 */
const BasketProvider = (
    props: PropsWithChildren<{ basket?: ShopperBasketsV2.schemas['Basket']; snapshot?: BasketSnapshot | null }>
) => {
    const { basket, snapshot, children } = props;

    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    const commerce = useStoreCommerceState();
    const commerceScope = getCommercePresentationScope(commerce);
    const scopeRef = useRef(commerceScope);
    scopeRef.current = commerceScope;
    const pending = commerce?.wholeBasketSwitchEnabled === true && isStoreQualificationPending(commerce);
    const completed =
        commerce?.completedChange?.revision === commerce?.selectionRevision
            ? commerce?.completedChange?.result
            : undefined;
    const completedSnapshot = useMemo(
        () => (completed ? defaultCreateSnapshot(completed.basket) : undefined),
        [completed]
    );
    const completedRef = useRef(completed);
    completedRef.current = completed;
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    // Providers internal state management.
    const [state, setState] = useState<BasketProviderValue | undefined>(() => {
        if (props.basket === undefined && props.snapshot === undefined) {
            return undefined;
        }

        return {
            // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
            commerceScope,
            current: basket,
            // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
            ...(completed ? { current: completed.basket } : {}),
            snapshot: props.snapshot,
            hydrated: Boolean(props.basket),
            error: null,
        };
    });

    const stateRef = useRef(state);
    stateRef.current = state;

    const setBasket = useCallback(
        (next: BasketProviderValue | ((prev: BasketProviderValue | undefined) => BasketProviderValue)) => {
            // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
            if (scopeRef.current !== commerceScope) {
                reportStaleCommerceResponse('basket', 'scope-changed');
                return;
            }
            // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
            setState((previous) => {
                const { active } = {
                    active: previous,
                    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
                    // Functional updaters must compare against the basket visible for the completed selection,
                    // even before an ordinary read has promoted that verified basket into local state.
                    ...(completedRef.current &&
                    (previous?.commerceScope !== commerceScope ||
                        !previous?.current ||
                        (completedRef.current.basket.lastModified &&
                            previous?.current?.lastModified &&
                            completedRef.current.basket.lastModified > previous.current.lastModified))
                        ? {
                              active: {
                                  ...previous,
                                  current: completedRef.current.basket,
                                  snapshot: defaultCreateSnapshot(completedRef.current.basket),
                                  commerceScope,
                                  hydrated: true,
                                  error: null,
                              },
                          }
                        : {}),
                    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
                };
                const resolved = typeof next === 'function' ? next(active) : next;
                if (resolved === previous) return previous;
                return {
                    ...resolved,
                    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
                    commerceScope,
                };
            });
        },
        [
            // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
            commerceScope,
        ]
    );

    // Per-provider cache for the parsed cookie snapshot. useSyncExternalStore compares successive getSnapshot
    // return values via Object.is and would infinite-loop if a fresh object were produced on every read. Keeping
    // the cache on a ref (not module scope) guarantees isolation across concurrent SSR requests — the cache is
    // written to only inside getClientBasketCookieSnapshot, which is only ever invoked on the client today, but
    // ref-scoping keeps the code resilient to future changes.
    const cookieCacheRef = useRef<{ header?: string; snapshot: BasketSnapshot | null }>({ snapshot: null });

    // Stable identity across renders is required: useSyncExternalStore will re-subscribe on every render if the
    // subscribe or getSnapshot references change, which would defeat the Object.is cache.
    const getClientBasketCookieSnapshot = useCallback((): BasketSnapshot | null => {
        const header = document.cookie;
        const cache = cookieCacheRef.current;
        if (header !== cache.header) {
            cache.header = header;
            cache.snapshot = parseBasketCookie(header);
        }
        return cache.snapshot;
    }, []);

    // Post-hydration, prefer the cookie over the props snapshot so a stale server snapshot (e.g. per-user cached HTML
    // that no longer matches the latest basket) is corrected once __sfdc_basket is available.
    //
    // Cross-user leakage on guest-segment CDN hits is NOT prevented here — the `?? state?.snapshot` fallback would
    // still surface another guest's count when the current user has no cookie yet. That leak is prevented at the
    // source: root.tsx emits `null` for guests, so the SSR HTML carries no foreign snapshot to begin with.
    //
    // SSR and the initial hydration commit both return null (matching the server output); useSyncExternalStore
    // permits SSR/client divergence so a post-hydration cookie read does not warn as a hydration mismatch.
    const cookieSnapshot = useSyncExternalStore(
        subscribeBasketCookie,
        getClientBasketCookieSnapshot,
        getServerBasketCookieSnapshot
    );

    const effectiveSnapshot =
        cookieSnapshot && !isSameSnapshot(cookieSnapshot, state?.snapshot) ? cookieSnapshot : state?.snapshot;

    const visible = Object.assign(
        {
            current: state?.current,
            snapshot: effectiveSnapshot,
        },
        // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
        // Render from the same committed record as the selection label, before effects run.
        // Ordinary reads may enrich it only after their scope matches; pending operations expose no totals.
        {
            current: pending ? undefined : state?.commerceScope === commerceScope ? state?.current : completed?.basket,
            snapshot: completed && state?.commerceScope !== commerceScope ? completedSnapshot : effectiveSnapshot,
        }
        // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    );
    const { current: visibleBasket, snapshot: visibleSnapshot } = visible;
    const ctxValue = useMemo(
        () => ({
            snapshot: visibleSnapshot,
            current: visibleBasket,
            hydrated: state?.hydrated,
            error: state?.error,
        }),
        [state, visibleBasket, visibleSnapshot]
    );

    // Update the internal state when the props change.
    useEffect(() => {
        if (basket === undefined && snapshot === undefined) {
            return;
        }
        setState((current) => {
            // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
            const sameScope = current?.commerceScope === scopeRef.current;
            const verified = completedRef.current?.basket;
            // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
            const incoming = {
                basket,
                // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
                ...(verified &&
                (!basket?.lastModified ||
                    !verified.lastModified ||
                    (basket.basketId === verified.basketId && basket.lastModified <= verified.lastModified))
                    ? { basket: verified }
                    : {}),
                // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
            };
            const next = {
                current: incoming.basket === undefined ? current?.current : incoming.basket,
                // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
                ...(!sameScope ? { current: completedRef.current?.basket ?? basket } : {}),
                commerceScope: scopeRef.current,
                // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
                snapshot: snapshot === undefined ? current?.snapshot : snapshot,
                hydrated: basket === undefined ? current?.hydrated : Boolean(basket),
                error: basket === undefined ? current?.error : null,
            };
            // Keep the state object when nothing changed, so the context value stays stable.
            return current &&
                // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
                sameScope &&
                next.current === current.current &&
                isSameSnapshot(next.snapshot, current.snapshot) &&
                next.hydrated === current.hydrated &&
                next.error === current.error
                ? current
                : next;
        });
    }, [basket, snapshot]);

    // Provider-owned basket fetcher. Hosting it here (rather than in a hook called from arbitrary
    // descendants) means a single fetcher instance services every consumer — useBasket auto-loads,
    // usePrefetchCart imperatively loads — and the success/error → context wiring runs exactly
    // once per resolution. Without this centralization each consumer would mount its own fetcher
    // and effect; both would write the same payload (idempotent but wasteful).
    const basketIdForFetcher = ctxValue.snapshot?.basketId ?? '';
    const basketFetcher = useScapiFetcher('shopperBasketsV2', 'getBasket', {
        params: { path: { basketId: basketIdForFetcher }, query: { expand: ['approaching_discounts'] } },
    });

    // useScapiFetcher returns a fresh object every render (spread + getters), and basketIdForFetcher
    // can change on prop sync. If loadBasket depended on either, its reference would flip every
    // render, propagate through BasketUpdaterContext, and break consumers that put
    // useBasketUpdater's callback in a useEffect dep array (cart-content, mini-cart, checkout) —
    // they'd loop on setBasket → re-render → new updater callback → effect re-fires.
    // Mirror the live values into refs so loadBasket can use empty deps and stay reference-stable.
    const basketFetcherRef = useRef(basketFetcher);
    basketFetcherRef.current = basketFetcher;
    const basketIdForFetcherRef = useRef(basketIdForFetcher);
    basketIdForFetcherRef.current = basketIdForFetcher;

    // Two refs together produce idempotent loadBasket():
    // - inFlightIdRef: id of the currently-pending request. Cleared in onSuccess/onError so a failure can be retried.
    // - loadedIdRef: id of the most recent successful load. Set in onSuccess so subsequent calls for the same id
    //   (e.g. repeat hover, focus restoration on sheet close) are no-ops.
    // A change in basket id (cookie update, guest→registered handoff) leaves both refs holding the old id; the next
    // load() call for the new id passes the `===` guard naturally and proceeds.
    const inFlightIdRef = useRef<string | null>(null);
    const loadedIdRef = useRef<string | null>(null);
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    const loadScopeRef = useRef(commerceScope);
    if (loadScopeRef.current !== commerceScope) {
        loadScopeRef.current = commerceScope;
        inFlightIdRef.current = null;
        loadedIdRef.current = null;
    }
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    const loadBasket = useCallback(() => {
        const id = basketIdForFetcherRef.current;
        if (!id || inFlightIdRef.current === id || loadedIdRef.current === id) {
            return;
        }
        inFlightIdRef.current = id;
        void basketFetcherRef.current.load();
    }, []);

    // Same as loadBasket but forces a re-fetch for the already-loaded id by clearing loadedIdRef first — used to pull a
    // revision that landed server-side without our getBasket seeing it (mini-cart close-flush). The inFlightIdRef guard
    // is kept so overlapping reconcile pulses don't stack duplicate GETs; onSuccess re-arms loadedIdRef on resolution.
    const reconcileBasket = useCallback(() => {
        const id = basketIdForFetcherRef.current;
        if (!id || inFlightIdRef.current === id) {
            return;
        }
        loadedIdRef.current = null;
        inFlightIdRef.current = id;
        void basketFetcherRef.current.load();
    }, []);

    useScapiFetcherEffect(basketFetcher, {
        onSuccess: (data) => {
            inFlightIdRef.current = null;
            // Drop the payload if its basketId no longer matches the active fetcher. Keying off the data's own
            // basketId (rather than inFlightIdRef) means any resolution that did not originate from loadBasket() — and
            // so leaves inFlightIdRef null — still writes to context, e.g. a registry-driven reload of this fetcher
            // after a global mutation (site/currency switch).
            if (!data || data.basketId !== basketIdForFetcherRef.current) {
                return;
            }
            loadedIdRef.current = data.basketId ?? null;
            // Functional update: write only the loaded fields. Do not clobber snapshot — it is
            // owned by props and the cookie store, both of which can be fresher than the value
            // captured when this callback was defined.
            setBasket((prev) => {
                const previous = prev?.current;
                if (
                    previous?.basketId === data.basketId &&
                    previous?.lastModified &&
                    data.lastModified &&
                    previous.lastModified > data.lastModified
                ) {
                    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
                    reportStaleCommerceResponse('basket', 'revision-mismatch');
                    return prev ?? { current: previous, hydrated: true };
                }
                return { snapshot: prev?.snapshot, current: data, hydrated: true, error: null };
            });
        },
        onError: (errors) => {
            const completedId = inFlightIdRef.current;
            inFlightIdRef.current = null;
            // Only surface errors that originated from an explicit loadBasket() call. A failure from any other
            // resolution (inFlightIdRef === null) — e.g. a registry-driven reload after a global mutation — must not
            // overwrite a previously-good basket with an error state; the caller that triggered it owns its own
            // error reporting.
            if (!completedId || completedId !== basketIdForFetcherRef.current) {
                return;
            }
            setBasket((prev) => ({
                snapshot: prev?.snapshot,
                current: prev?.current,
                hydrated: true,
                error: errors,
            }));
        },
    });

    const publishRefresh = useCallback(
        (result: BasketRefreshResult) => {
            // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
            if (scopeRef.current !== commerceScope) {
                reportStaleCommerceResponse('basket', 'scope-changed');
                return;
            }
            // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
            if (!result.success || !result.cookie) return;
            const previous = stateRef.current?.current;
            const next = result.basket;
            if (
                previous?.basketId === next?.basketId &&
                previous?.lastModified &&
                next?.lastModified &&
                previous.lastModified > next.lastModified
            )
                return;
            // This is intentionally outside a React state updater: strict-mode updater replay must
            // never repeat a cookie side effect. The coordinator has checked context and mutation races.
            document.cookie = result.cookie;
            setBasket({ current: next ?? undefined, snapshot: result.snapshot, hydrated: true, error: null });
        },
        [
            setBasket,
            // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
            commerceScope,
        ]
    );

    const updaterValue = useMemo(
        () => ({ setBasket, loadBasket, reconcileBasket, publishRefresh }),
        [setBasket, loadBasket, reconcileBasket, publishRefresh]
    );

    return (
        <BasketUpdaterContext.Provider value={updaterValue}>
            <BasketContext.Provider value={ctxValue}>
                <BasketItemStateProvider value={ctxValue}>{children}</BasketItemStateProvider>
            </BasketContext.Provider>
        </BasketUpdaterContext.Provider>
    );
};

/**
 * Keeps `current` reconciled with the `__sfdc_basket` cookie whenever a cart mutation advances the basket server-side
 * without its response reaching context. Mount it once, inside the app's root `BasketProvider` and its data router (see
 * root.tsx). It renders nothing, so the re-render on fetcher activity stays on this leaf rather than the provider
 * subtree, and it is not rendered by `BasketProvider` itself so the provider stays usable in isolation (unit tests,
 * Storybook) without a data router — `useFetchers()` throws outside one.
 *
 * ## The gap this closes
 *
 * Cart actions (add, quantity update, remove) respond with `{ success: true, basket }`, and their originating control
 * normally publishes that revision via `updateBasket`. One flow can't: a mini-cart line-item quantity change flushed as
 * the panel closes (see use-cart-quantity-update.ts) submits its PATCH from a component that unmounts before the
 * response lands, so its own publish never runs. `resource.basket-products` revalidation is suppressed while the panel
 * is closed, so nothing else reconciles `current` either — the PDP inline stepper (which reads `current` via
 * `useBasket`) then shows a stale quantity until a reopen forces a reload.
 *
 * ## Why the cookie, not the fetcher's data
 *
 * React Router deletes a fetcher from `state.fetchers` in the same tick it notifies subscribers that the fetcher
 * settled, so by the time a `useFetchers()` observer re-renders, a settled (and, for an unmounted owner, purged)
 * fetcher's data is already gone. Reading the flushed revision back off the fetcher is therefore unreliable. The
 * mutation's `Set-Cookie` is not: the browser applies it when the response arrives regardless of the owner unmounting,
 * so `__sfdc_basket` carries the new revision's `lastModified`. This leaf watches `useFetchers()` purely as a re-render
 * heartbeat — every fetcher transition, including the close-flush PATCH leaving the in-flight set once its response
 * (and cookie) has landed, re-runs the effect below — then reads the cookie and, when it is a strictly newer revision
 * of the same basket than `current`, forces a reconciling reload via `reconcileBasket`.
 */
export function BasketCookieReconciler(): null {
    const fetchers = useFetchers();
    const current = useBasket();
    const reconcileBasket = useBasketReconcile();

    // Count of in-flight fetchers, used only as a re-render heartbeat. React Router re-renders `useFetchers()`
    // subscribers on every fetcher state transition; the count changes as the close-flush PATCH enters and then leaves
    // the in-flight set, and by the time it leaves (settled → purged) its response and `Set-Cookie` have been applied.
    // We track the count rather than fetcher data because a settled fetcher's data is purged before we can read it.
    const inFlightFetcherCount = fetchers.filter((fetcher) => fetcher.state !== 'idle').length;

    useEffect(() => {
        if (typeof document === 'undefined' || !current?.basketId || !current.lastModified) {
            return;
        }
        const cookie = parseBasketCookie(document.cookie);
        // `lastModified` is SCAPI's ISO-8601 UTC timestamp, so a lexicographic `>` orders revisions chronologically.
        // Reconcile only when the cookie is a strictly newer revision of the same basket — a same-or-older cookie (the
        // common case, where the owning control already published) is a no-op, and reconcileBasket's own in-flight
        // guard plus the getBasket response converging `current` onto the cookie revision keep this from looping.
        if (
            cookie?.basketId === current.basketId &&
            cookie.lastModified &&
            cookie.lastModified > current.lastModified
        ) {
            reconcileBasket();
        }
    }, [inFlightFetcherCount, current, reconcileBasket]);

    return null;
}

/**
 * Returns the imperative basket loader exposed by {@link BasketProvider}. Calling this triggers the provider-owned
 * fetcher (or no-ops if a fetch already happened or is in flight). The result is written to context by the provider —
 * observe it via {@link useBasket}.
 */
// oxlint-disable-next-line react-refresh/only-export-components
export const useBasketLoader = (): (() => void) => {
    const updater = useContext(BasketUpdaterContext);
    return useCallback(() => {
        updater?.loadBasket();
    }, [updater]);
};

/**
 * Returns the imperative basket reconciler exposed by {@link BasketProvider}. Unlike {@link useBasketLoader}, this forces
 * a re-fetch even when the current basket id has already been loaded — used by {@link BasketCookieReconciler} to pull a
 * revision that advanced server-side (via the `__sfdc_basket` cookie) without its mutation response reaching context.
 * The result is written to context by the provider — observe it via {@link useBasket}.
 */
// oxlint-disable-next-line react-refresh/only-export-components
export const useBasketReconcile = (): (() => void) => {
    const updater = useContext(BasketUpdaterContext);
    return useCallback(() => {
        updater?.reconcileBasket();
    }, [updater]);
};

/**
 * Returns the current basket from context. By default, this hook is **read-only** — it doesn't trigger any SCAPI
 * request. Routes that need the basket on first paint are expected to either (a) load it in their server `loader` and
 * write it to context via `useBasketUpdater()` in a `useLayoutEffect` (cart, checkout), or (b) opt in to auto-load by
 * passing `{ autoLoad: true }`.
 *
 * Pass `{ autoLoad: true }` only on routes that genuinely need a client-side `GET /baskets/{id}` (e.g. PDP edit-mode
 * where the basket isn't loader-hydrated). When auto-load is enabled and `current` is missing but a `snapshot.basketId`
 * is available, the provider-owned fetcher is dispatched and the result is written back to context.
 *
 * This default keeps consumers from issuing redundant GETs — and keeps the SSR HTML cache-safe, because nothing fans
 * out an opportunistic basket fetch on hydration unless the consumer asks for it.
 */
// oxlint-disable-next-line react-refresh/only-export-components
export const useBasket = (options?: { autoLoad?: boolean }): ShopperBasketsV2.schemas['Basket'] | undefined => {
    const autoLoad = options?.autoLoad ?? false;
    const { current, snapshot } = useContext(BasketContext);
    const loadBasket = useBasketLoader();
    const basketId = snapshot?.basketId;

    // basketId is in the dep array so a hand-off (e.g. guest → registered merge changes the id)
    // re-fires the load. loadBasket is reference-stable so it never spuriously re-triggers.
    useEffect(() => {
        if (autoLoad && !current && basketId) {
            loadBasket();
        }
    }, [autoLoad, current, basketId, loadBasket]);

    return current;
};

/**
 * Returns the current basket snapshot, if available.
 */
// oxlint-disable-next-line react-refresh/only-export-components
export const useBasketSnapshot = (): BasketSnapshot | null | undefined => {
    return useContext(BasketContext).snapshot;
};

/**
 * Whether the full basket has been fetched at least once.
 */
// oxlint-disable-next-line react-refresh/only-export-components
export const useBasketHydrated = (): boolean => {
    return useContext(BasketContext).hydrated ?? false;
};

/**
 * Hydration errors from the last basket load, or null/undefined when the last attempt succeeded or
 * none has run. A non-empty value means the basket is hydrated but its contents are unknown.
 */
// oxlint-disable-next-line react-refresh/only-export-components
export const useBasketError = (): string[] | null | undefined => {
    return useContext(BasketContext).error;
};

/**
 * Returns a setter for updating the basket in context.
 */
// oxlint-disable-next-line react-refresh/only-export-components
export const useBasketUpdater = (): ((basket?: ShopperBasketsV2.schemas['Basket']) => void) => {
    const updater = useContext(BasketUpdaterContext);
    return useCallback(
        (basket?: ShopperBasketsV2.schemas['Basket']) => {
            updater?.setBasket((prev) => {
                // Monotonic dedup within a single basketId. SCAPI's `lastModified` is an ISO 8601 UTC
                // timestamp, so string comparison orders revisions of the same basket correctly. Skip
                // when the incoming revision is the SAME as or OLDER than what's in context for the
                // SAME `basketId` — this prevents a late-arriving parent effect (rendering a pre-
                // prefill loader snapshot) from clobbering a newer basket that a child Suspense
                // boundary (e.g. `PrefillSync`) already published. A basketId change (guest →
                // registered handoff, destroy + recreate) always writes through, even if the new
                // basket's `lastModified` predates the previous one. The undefined-basket clear-and-
                // rehydrate path is unaffected — callers that want to wipe `current` still work.
                //
                // Shape-aware tie-break: a down-shaped mutation response and the expanded `getBasket` read
                // share the same `lastModified`, so a plain `<=` dedup would drop the read and lose
                // `approachingDiscounts`. Let a same-revision write that ADDS the field upgrade the shape;
                // strictly older revisions are still skipped (stale-clobber protection unchanged).
                const upgradesApproachingDiscounts =
                    basket?.approachingDiscounts !== undefined &&
                    prev?.current?.approachingDiscounts === undefined &&
                    basket.lastModified === prev?.current?.lastModified;
                if (
                    basket?.lastModified &&
                    prev?.current?.lastModified &&
                    prev.hydrated &&
                    basket.basketId &&
                    prev.current.basketId === basket.basketId &&
                    basket.lastModified <= prev.current.lastModified &&
                    !upgradesApproachingDiscounts
                ) {
                    return prev;
                }
                return {
                    current: basket,
                    hydrated: true,
                    snapshot: basket ? defaultCreateSnapshot(basket) : undefined,
                    error: null,
                };
            });
        },
        [updater]
    );
};

/**
 * Returns a callback that clears the basket context when invoked.
 */
// oxlint-disable-next-line react-refresh/only-export-components
export const useBasketReset = (): (() => void) => {
    const updater = useContext(BasketUpdaterContext);
    return useCallback(() => {
        updater?.setBasket({
            current: undefined,
            snapshot: undefined,
            hydrated: false,
            error: null,
        });
    }, [updater]);
};

/** Publish an accepted external revision and its server-calculated snapshot together. */
// oxlint-disable-next-line react-refresh/only-export-components
export function useBasketRefreshPublisher() {
    return useContext(BasketUpdaterContext)?.publishRefresh;
}

export default BasketProvider;
