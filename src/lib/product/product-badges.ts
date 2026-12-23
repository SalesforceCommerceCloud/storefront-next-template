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
import type { ShopperSearch } from '@/scapi';
import type { BadgeDetail } from '@/types/config';

interface GetProductBadgesProps {
    product: ShopperSearch.schemas['ProductSearchHit'];
    badgeDetails: BadgeDetail[];
    maxBadges?: number;
}

type HitWithExtras = ShopperSearch.schemas['ProductSearchHit'] & {
    productPromotions?: unknown;
    c_localInventoryLow?: boolean;
};

/** Stable identity so several badges can share one enum attribute (e.g. `c_storageType`). */
const badgeKey = (badge: BadgeDetail) => `${badge.source ?? 'attribute'}|${badge.propertyName}|${badge.value ?? ''}`;

/**
 * Static utility function to determine which product badges should be displayed.
 *
 * Signals, per badge `source`:
 * - `attribute` (default): `propertyName` on `representedProduct`, then on `customProperties`. Boolean-style
 *   values show the badge; with `value` set, only a matching enum value does. Missing data omits the badge.
 * - `promotion`: the hit has a promotion with callout text (`productPromotions`, or legacy `promotions`).
 * - `inventory`: the server flagged low stock (`c_localInventoryLow === true`).
 *
 * Legacy: the `c_isSale` and `c_isOutOfStock` badges still derive from promotions and `inStock === false`.
 * Ties on `priority` keep config order.
 *
 * NOTE: badgeDetails must be provided from runtime config (use useConfig() in components)
 *
 * @param props - Configuration for badge determination
 * @returns Object containing badges array and hasBadges boolean
 */
export const getProductBadges = ({ product, badgeDetails, maxBadges = 3 }: GetProductBadgesProps) => {
    if (!product) return { badges: [], hasBadges: false };

    const hit = product as HitWithExtras;
    const activeBadges: BadgeDetail[] = [];
    const add = (badge: BadgeDetail) => {
        if (!activeBadges.some((b) => badgeKey(b) === badgeKey(badge))) activeBadges.push(badge);
    };

    const represented = (product.representedProduct ?? {}) as Record<string, unknown>;
    // Search hits are untrusted: keep only entries that are objects with a string id.
    const customProperties = (Array.isArray(product.customProperties) ? product.customProperties : []).filter(
        (prop): prop is { id: string; value?: unknown } =>
            !!prop && typeof prop === 'object' && typeof (prop as { id?: unknown }).id === 'string'
    );
    const hasPromotion = hasPromotionText(hit);

    const legacyPromotions = Array.isArray(product.promotions) && product.promotions.length > 0;

    badgeDetails.forEach((badge) => {
        const source = badge.source ?? 'attribute';
        if (source === 'promotion') {
            if (hasPromotion) add(badge);
            return;
        }
        if (source === 'inventory') {
            if (hit.c_localInventoryLow === true) add(badge);
            return;
        }
        // Legacy badges are evaluated in config order with everything else, so ties behave as documented.
        if (
            (badge.propertyName === 'c_isSale' && legacyPromotions) ||
            (badge.propertyName === 'c_isOutOfStock' && product.inStock === false)
        ) {
            add(badge);
            return;
        }
        const matches = (value: unknown) =>
            badge.value === undefined ? shouldShowBadge(value) : matchesEnum(value, badge.value);
        const custom = customProperties.find(
            (prop) => prop.id === badge.propertyName || prop.id.toLowerCase() === badge.propertyName.toLowerCase()
        );
        if (matches(represented[badge.propertyName]) || (custom && matches(custom.value))) add(badge);
    });

    // Sort by priority (higher priority first); the sort is stable, so ties keep config order.
    const badges = activeBadges.sort((a, b) => (b.priority || 0) - (a.priority || 0)).slice(0, maxBadges);

    return {
        badges,
        hasBadges: badges.length > 0,
    };
};

// Applicable promotion text only: no text means nothing safe to claim, and we never guess a price comparison.
const hasPromotionText = (hit: HitWithExtras): boolean => {
    const promotions: unknown = hit.productPromotions;
    if (!Array.isArray(promotions)) return false;
    return promotions.some((promotion: unknown) => {
        const callout =
            promotion && typeof promotion === 'object' ? (promotion as { calloutMsg?: unknown }).calloutMsg : '';
        return typeof callout === 'string' && callout.trim().length > 0;
    });
};

// Enum attributes arrive as a plain string, or as `{ value }` when SCAPI returns the option object.
const matchesEnum = (actual: unknown, expected: string): boolean => {
    const raw = actual && typeof actual === 'object' ? (actual as { value?: unknown }).value : actual;
    return (
        (typeof raw === 'string' || typeof raw === 'number') &&
        String(raw).trim().toLowerCase() === expected.trim().toLowerCase()
    );
};

// Helper function to check if a property should show a badge
const shouldShowBadge = (value: unknown): boolean => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
        return value === 'true' || value === '1' || value.toLowerCase() === 'yes';
    }
    if (typeof value === 'number') return value === 1;
    return false;
};
