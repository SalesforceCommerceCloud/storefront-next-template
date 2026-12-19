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
import { useEffect, useRef, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink } from '@/components/link';
import { Badge } from '@/components/ui/badge';
import { useBasketSnapshot } from '@/providers/basket';
import { cn } from '@/lib/utils';
import defaultItems from '@/components/tab-bar/default-items';
export type { TabBarItem } from './types';
import type { TabBarItem } from './types';

const BUILT_IN_IDS = new Set(['home', 'search', 'cart', 'account']);

export type TabBarProps = {
    items?: TabBarItem[];
};

/**
 * Fixed mobile bottom navigation bar. Visible only on viewports smaller than `lg`.
 * Applies `paddingBottom` to `document.body` equal to its height so page content is
 * not obscured, and sets `--tab-bar-height` on `document.documentElement` for other
 * fixed elements (e.g. AddedToCartToast) to avoid overlap.
 */
export default function TabBar({ items = defaultItems }: TabBarProps): ReactElement | null {
    const { t } = useTranslation('tabBar');
    const snapshot = useBasketSnapshot();
    const cartCount = snapshot?.totalItemCount ?? 0;
    const barRef = useRef<HTMLElement>(null);

    useEffect(() => {
        const el = barRef.current;
        if (!el) return;

        const apply = () => {
            const h = `${el.offsetHeight}px`;
            document.body.style.paddingBottom = h;
            document.documentElement.style.setProperty('--tab-bar-height', h);
            document.documentElement.style.setProperty('scroll-padding-bottom', h);
        };

        apply();
        const observer = new ResizeObserver(apply);
        observer.observe(el);

        return () => {
            observer.disconnect();
            document.body.style.paddingBottom = '';
            document.documentElement.style.removeProperty('--tab-bar-height');
            document.documentElement.style.removeProperty('scroll-padding-bottom');
        };
    }, []);

    if (items.length === 0) return null;

    const resolvedItems: TabBarItem[] = items.map((item) => ({
        ...item,
        label: BUILT_IN_IDS.has(item.id) ? t(item.id as 'home' | 'search' | 'cart' | 'account') : item.label,
    }));

    return (
        <nav
            ref={barRef}
            aria-label={t('navigation')}
            className="fixed bottom-0 left-0 right-0 z-40 lg:hidden bg-background border-t border-border">
            <ul className="flex">
                {resolvedItems.map((item) => {
                    const showCount = item.showCartCount === true;
                    return (
                        <li key={item.id} className="flex-1">
                            <NavLink
                                to={item.to}
                                aria-label={
                                    showCount && cartCount > 0 ? t('cartWithCount', { count: cartCount }) : item.label
                                }
                                end={item.to === '/'}
                                className={({ isActive }) =>
                                    cn(
                                        'flex flex-col items-center gap-1 py-3 px-2 w-full text-xs relative border-t-2',
                                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                                        isActive
                                            ? 'text-foreground border-current'
                                            : 'text-muted-foreground border-transparent'
                                    )
                                }>
                                <span className="relative inline-flex">
                                    {item.icon}
                                    {showCount && cartCount > 0 && (
                                        <Badge
                                            variant="default"
                                            className="absolute -top-1 -right-1 min-w-[16px] h-4 rounded-full px-1 text-[10px] font-medium flex items-center justify-center"
                                            aria-hidden="true">
                                            {cartCount}
                                        </Badge>
                                    )}
                                </span>
                                <span aria-hidden="true">{item.label}</span>
                            </NavLink>
                        </li>
                    );
                })}
            </ul>
        </nav>
    );
}
