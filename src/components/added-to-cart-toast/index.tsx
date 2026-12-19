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
import { useEffect, useSyncExternalStore, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import {
    clearAddedToCart,
    subscribeAddedToCart,
    getAddedToCartState,
    getAddedToCartServerState,
} from '@/hooks/added-to-cart-store';

const AUTO_DISMISS_MS = 3000;

/**
 * Toast that announces successful add-to-cart actions.
 * Reads from the module-scoped `added-to-cart-store` — no props required.
 * Always renders an ARIA live region so screen readers reliably receive the first announcement.
 * Auto-dismisses after 3 seconds.
 *
 * Position is controlled by two CSS custom properties set on `document.documentElement`:
 * - `--tab-bar-height` (set by `TabBar`) — lifts the toast above the mobile tab bar.
 * - `--dock-bar-height` (set by any sticky bottom action bar, e.g. the grocery PDP purchase controls) — lifts the toast above that bar too.
 * Both default to `0px` when unset, so the toast stays `1rem` from the bottom on surfaces without these elements.
 */
export function AddedToCartToast(): ReactElement {
    const { t } = useTranslation('product');
    const notification = useSyncExternalStore(subscribeAddedToCart, getAddedToCartState, getAddedToCartServerState);

    useEffect(() => {
        if (!notification) return;
        const id = setTimeout(() => clearAddedToCart(), AUTO_DISMISS_MS);
        return () => clearTimeout(id);
    }, [notification]);

    return (
        <div
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="fixed left-1/2 -translate-x-1/2 z-50 pointer-events-none w-[calc(100vw-2rem)] max-w-sm"
            style={{ bottom: 'calc(var(--tab-bar-height, 0px) + var(--dock-bar-height, 0px) + 1rem)' }}>
            {notification && (
                <div
                    key={notification.seq}
                    className="flex items-center gap-3 bg-background border border-border rounded-ui shadow-ui px-4 py-3">
                    {notification.imageUrl && (
                        <img
                            src={notification.imageUrl}
                            alt=""
                            className="w-12 h-12 object-cover rounded shrink-0"
                            aria-hidden="true"
                        />
                    )}
                    <p className="text-sm font-medium text-foreground">
                        {t('addedToCart', { productName: notification.name })}
                    </p>
                </div>
            )}
        </div>
    );
}

export default AddedToCartToast;
