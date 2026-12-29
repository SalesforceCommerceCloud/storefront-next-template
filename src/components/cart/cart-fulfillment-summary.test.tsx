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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToString } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import type { ComponentProps } from 'react';
import { formatCurrency } from '@/lib/currency';
import cartFulfillmentENGB from '@/lib/cart/locales/en-GB.json';
import cartFulfillmentENUS from '@/lib/cart/locales/en-US.json';
import cartFulfillmentFR from '@/lib/cart/locales/fr-FR.json';
import enGB from '@/locales/en-GB/translations.json';
import enUS from '@/locales/en-US/translations.json';
import frFR from '@/locales/fr-FR/translations.json';
import CartFulfillmentSummary, { type CartFulfillmentContext } from './cart-fulfillment-summary';

const mocks = vi.hoisted(() => ({
    feature: undefined as { enabled?: boolean; threshold?: number } | undefined,
    locale: 'en-GB',
}));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({
    useConfig: () => ({ i18n: { fallbackLng: 'en-GB' }, features: { deliveryProgress: mocks.feature } }),
}));
vi.mock('@salesforce/storefront-next-runtime/site-context', () => ({
    useSite: () => ({ locale: { id: mocks.locale } }),
}));
const translations = { 'en-GB': enGB, 'en-US': enUS, 'fr-FR': frFR };
const fulfillmentLabels = { 'en-GB': cartFulfillmentENGB, 'en-US': cartFulfillmentENUS, 'fr-FR': cartFulfillmentFR };
const basket = { basketId: 'basket', currency: 'GBP', productTotal: 40, productSubTotal: 999, orderTotal: 1000 };
const bookedSlot = {
    id: 'native-booking',
    mode: 'delivery' as const,
    startTime: '2030-06-05T10:00:00Z',
    endTime: '2030-06-05T12:00:00Z',
    timeZone: 'UTC',
};
async function renderSummary(props: Partial<ComponentProps<typeof CartFulfillmentSummary>> = {}) {
    const i18n = createInstance();
    const locale = mocks.locale as keyof typeof translations;
    await i18n.init({
        lng: locale,
        fallbackLng: false,
        resources: { [locale]: { cart: translations[locale].cart } },
        interpolation: { escapeValue: false },
    });
    const result = render(
        <I18nextProvider i18n={i18n}>
            <CartFulfillmentSummary basket={basket} hasDeliveryItems {...props} />
        </I18nextProvider>
    );
    await waitFor(() => {
        expect(result.container.querySelector('[data-slot="cart-slot-card-skeleton"]')).not.toBeInTheDocument();
        expect(result.container.querySelector('[data-slot="cart-delivery-progress-skeleton"]')).not.toBeInTheDocument();
    });
    return result;
}
describe('unbooked slot prompt', () => {
    it('keeps the standard presentation hidden when there is no booking', async () => {
        await renderSummary({ fulfillmentContext: { openContext: vi.fn() } });
        expect(screen.queryByRole('button', { name: /choose a delivery or collection slot/i })).not.toBeInTheDocument();
    });

    it.each([
        ['delivery', 'Choose a delivery slot', 'Choose a delivery time'],
        ['pickup', 'Choose a collection slot', 'See collection times'],
    ] as const)('labels the prompt using the verified %s mode', async (preferredMode, label, hint) => {
        await renderSummary({ fulfillmentContext: { openContext: vi.fn(), preferredMode }, presentation: 'compact' });
        expect(screen.getByRole('button', { name: new RegExp(label, 'i') })).toHaveTextContent(hint);
    });

    it('shows the slot picker entry and opens the existing editor when no slot is booked', async () => {
        const openContext = vi.fn();
        await renderSummary({ fulfillmentContext: { openContext }, presentation: 'compact' });
        expect(screen.getByText('See available times')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: /choose a delivery or collection slot/i }));
        expect(openContext).toHaveBeenCalledOnce();
    });
});
beforeEach(() => {
    mocks.feature = { enabled: true };
    mocks.locale = 'en-GB';
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe('CartFulfillmentSummary', () => {
    it('reserves neutral space while a request-held slot awaits store verification', async () => {
        const i18n = createInstance();
        await i18n.init({ lng: 'en-GB', resources: { 'en-GB': { cart: enGB.cart } } });
        const html = renderToString(
            <I18nextProvider i18n={i18n}>
                <CartFulfillmentSummary
                    basket={basket}
                    hasDeliveryItems
                    fulfillmentContext={{ bookedSlot, openContext: vi.fn(), needsRebooking: true, verifying: true }}
                />
            </I18nextProvider>
        );
        expect(html).toContain('cart-slot-card-skeleton');
        expect(html).not.toContain('native-booking');
        expect(html).not.toContain(cartFulfillmentENGB.fulfillment.storeChanged);
    });
    it('offers rebooking without displaying an unverified slot', async () => {
        const openContext = vi.fn();
        const { container } = await renderSummary({
            fulfillmentContext: { bookedSlot, openContext, needsRebooking: true },
        });
        expect(screen.getByRole('status')).toHaveTextContent(cartFulfillmentENGB.fulfillment.storeChanged);
        expect(container.querySelector('[data-slot="cart-slot-card"]')).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: cartFulfillmentENGB.fulfillment.rebook }));
        expect(openContext).toHaveBeenCalledTimes(1);
    });
    it.each([undefined, {}])('leaves the cart unchanged without a threshold or trusted booking', async (feature) => {
        mocks.feature = feature;
        const { container } = await renderSummary();
        expect(container).toBeEmptyDOMElement();
    });
    it.each([
        undefined,
        { enabled: false },
    ])('keeps native delivery messaging hidden without opt-in %j', async (feature) => {
        mocks.feature = feature;
        const candidate = {
            ...basket,
            productItems: [{ itemId: 'line', productId: 'sku', quantity: 1, shipmentId: 'delivery' }],
            shipments: [{ shipmentId: 'delivery', shippingMethod: { id: 'standard' } }],
            approachingDiscounts: [
                {
                    type: 'shipping' as const,
                    shipmentId: 'delivery',
                    shippingMethods: [{ id: 'standard' }],
                    discount: { type: 'free' as const },
                    promotionLink: { promotionId: 'offer' },
                    conditionThreshold: 100,
                    merchandiseTotal: 40,
                },
            ],
        };
        const { container } = await renderSummary({ basket: candidate });
        expect(container).toBeEmptyDOMElement();
    });
    it('uses native eligible merchandise and never infers success from a configured amount', async () => {
        mocks.feature = { enabled: true, threshold: 10 };
        const nativeBasket = {
            ...basket,
            productItems: [{ itemId: 'line', productId: 'sku', quantity: 1, shipmentId: 'delivery' }],
            shipments: [{ shipmentId: 'delivery', shippingMethod: { id: 'standard' } }],
            approachingDiscounts: [
                {
                    type: 'shipping' as const,
                    shipmentId: 'delivery',
                    shippingMethods: [{ id: 'standard' }],
                    discount: { type: 'free' as const },
                    promotionLink: { promotionId: 'free-shipping' },
                    conditionThreshold: 100,
                    merchandiseTotal: 65,
                },
            ],
        };
        await renderSummary({ basket: nativeBasket });
        expect(screen.getByRole('status')).toHaveTextContent('Add £35.00 for free delivery');
        expect(screen.getByRole('progressbar')).toHaveAttribute('value', '65');
        expect(screen.queryByText(cartFulfillmentENGB.deliveryProgress.success)).not.toBeInTheDocument();
    });
    const offerBasket = {
        ...basket,
        productItems: [{ itemId: 'line', productId: 'sku', quantity: 1, shipmentId: 'delivery' }],
        shipments: [{ shipmentId: 'delivery', shippingMethod: { id: 'standard' }, shippingTotal: 5 }],
        approachingDiscounts: [
            {
                type: 'shipping' as const,
                shipmentId: 'delivery',
                shippingMethods: [{ id: 'standard' }],
                discount: { type: 'free' as const },
                promotionLink: { promotionId: 'offer' },
                conditionThreshold: 100,
                merchandiseTotal: 40,
            },
        ],
    };
    it('uses compact promotion wording without changing the native amount or accessible progress', async () => {
        await renderSummary({ basket: offerBasket, presentation: 'compact' });
        expect(screen.getByRole('status')).toHaveTextContent('£60.00 to free delivery');
        expect(screen.getByText('Free from £100.00')).toBeInTheDocument();
        expect(screen.getByRole('progressbar')).toHaveAttribute('value', '40');
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '£60.00 to free delivery');
    });
    it('suppresses a configured threshold when no native promotion is present', async () => {
        mocks.feature = { enabled: true, threshold: 10 };
        const { container } = await renderSummary();
        expect(container).toBeEmptyDOMElement();
    });
    it.each(['GBP', 'USD'])('formats the native remaining amount in the basket %s currency', async (currency) => {
        await renderSummary({ basket: { ...offerBasket, currency } });
        expect(screen.getByRole('status')).toHaveTextContent(
            cartFulfillmentENGB.deliveryProgress.remaining.replace('{{amount}}', formatCurrency(60, 'en-GB', currency))
        );
    });
    it('does not show progress for a collection-only cart', async () => {
        const { container } = await renderSummary({ basket: offerBasket, hasDeliveryItems: false });
        expect(container).toBeEmptyDOMElement();
    });
    it.each([
        ['missing method', { ...offerBasket, shipments: [{ shipmentId: 'delivery' }] }],
        [
            'different method',
            { ...offerBasket, shipments: [{ shipmentId: 'delivery', shippingMethod: { id: 'express' } }] },
        ],
        [
            'different shipment',
            { ...offerBasket, approachingDiscounts: [{ ...offerBasket.approachingDiscounts[0], shipmentId: 'other' }] },
        ],
        [
            'nonfree discount',
            {
                ...offerBasket,
                approachingDiscounts: [
                    { ...offerBasket.approachingDiscounts[0], discount: { type: 'amount' as const, amount: 5 } },
                ],
            },
        ],
        [
            'multiple offers',
            {
                ...offerBasket,
                approachingDiscounts: [
                    ...offerBasket.approachingDiscounts,
                    { ...offerBasket.approachingDiscounts[0], promotionLink: { promotionId: 'other' } },
                ],
            },
        ],
        [
            'unapplied coupon',
            {
                ...offerBasket,
                couponItems: [{ code: 'SAVE', valid: true, statusCode: 'no_applicable_promotion' as const }],
            },
        ],
        [
            'mixed shipments',
            {
                ...offerBasket,
                productItems: [
                    ...offerBasket.productItems,
                    { itemId: 'line2', productId: 'sku2', quantity: 1, shipmentId: 'other' },
                ],
            },
        ],
    ])('hides an ambiguous or unsupported %s offer', async (_label, candidate) => {
        const { container } = await renderSummary({ basket: candidate });
        expect(container).toBeEmptyDOMElement();
    });
    it('clears an offer immediately when the current basket no longer includes it', async () => {
        const { rerender } = await renderSummary({ basket: offerBasket });
        expect(screen.getByRole('progressbar')).toBeVisible();
        const i18n = createInstance();
        await i18n.init({
            lng: 'en-GB',
            resources: { 'en-GB': { cart: enGB.cart } },
            interpolation: { escapeValue: false },
        });
        rerender(
            <I18nextProvider i18n={i18n}>
                <CartFulfillmentSummary basket={{ ...offerBasket, approachingDiscounts: undefined }} hasDeliveryItems />
            </I18nextProvider>
        );
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });
    it('hides approaching free-delivery claims when an item has a shipping surcharge', async () => {
        const candidate = {
            ...offerBasket,
            productItems: [{ ...offerBasket.productItems[0], shippingItemId: 'surcharge' }],
        };
        const { container } = await renderSummary({ basket: candidate });
        expect(container).toBeEmptyDOMElement();
    });
    it('shows applied free delivery on a direct visit only with a native shipping adjustment', async () => {
        const appliedBasket = {
            ...offerBasket,
            approachingDiscounts: [],
            shipments: [{ shipmentId: 'delivery', shippingMethod: { id: 'standard' }, shippingTotal: 0 }],
            shippingItems: [
                {
                    itemId: 'shipping',
                    shipmentId: 'delivery',
                    priceAdjustments: [
                        {
                            promotionId: 'offer',
                            custom: false,
                            manual: false,
                            appliedDiscount: { type: 'free' as const },
                        },
                    ],
                },
            ],
        };
        await renderSummary({ basket: appliedBasket });
        expect(screen.getByRole('status')).toHaveTextContent('Free delivery applied');
        expect(screen.getByRole('progressbar')).toHaveAttribute('value', '1');
        expect(screen.getByRole('progressbar')).toHaveAttribute('max', '1');
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Free delivery applied');
        expect(screen.queryByText(/Free delivery from/)).not.toBeInTheDocument();
    });
    it.each([
        ['missing custom flag', { manual: false }],
        ['missing manual flag', { custom: false }],
        ['missing both flags', {}],
        ['custom adjustment', { custom: true, manual: false }],
        ['manual adjustment', { custom: false, manual: true }],
    ])('does not attribute %s to a native promotion', async (_description, flags) => {
        const candidate = {
            ...offerBasket,
            approachingDiscounts: [],
            shipments: [{ shipmentId: 'delivery', shippingMethod: { id: 'standard' }, shippingTotal: 0 }],
            shippingItems: [
                {
                    itemId: 'shipping',
                    shipmentId: 'delivery',
                    priceAdjustments: [{ promotionId: 'offer', ...flags, appliedDiscount: { type: 'free' as const } }],
                },
            ],
        };
        const { container } = await renderSummary({ basket: candidate });
        expect(container).toBeEmptyDOMElement();
    });
    it('recognizes a coupon-backed adjustment only when the matching coupon is applied', async () => {
        const candidate = {
            ...offerBasket,
            approachingDiscounts: [],
            shipments: [{ shipmentId: 'delivery', shippingMethod: { id: 'standard' }, shippingTotal: 0 }],
            shippingItems: [
                {
                    itemId: 'shipping',
                    shipmentId: 'delivery',
                    priceAdjustments: [
                        {
                            promotionId: 'offer',
                            custom: false,
                            manual: false,
                            couponCode: 'SAVE',
                            appliedDiscount: { type: 'free' as const },
                        },
                    ],
                },
            ],
            couponItems: [{ code: 'SAVE', valid: true, statusCode: 'applied' as const }],
        };
        await renderSummary({ basket: candidate });
        expect(screen.getByRole('status')).toHaveTextContent('Free delivery applied');
    });
    it('does not infer a promotion from zero shipping without an applied discount', async () => {
        const candidate = {
            ...offerBasket,
            approachingDiscounts: [],
            shipments: [{ shipmentId: 'delivery', shippingMethod: { id: 'standard' }, shippingTotal: 0 }],
        };
        const { container } = await renderSummary({ basket: candidate });
        expect(container).toBeEmptyDOMElement();
    });
    it('does not call a coupon free-shipping adjustment applied when its coupon is not applied', async () => {
        const candidate = {
            ...offerBasket,
            approachingDiscounts: [],
            shipments: [{ shipmentId: 'delivery', shippingMethod: { id: 'standard' }, shippingTotal: 0 }],
            shippingItems: [
                {
                    itemId: 'shipping',
                    shipmentId: 'delivery',
                    priceAdjustments: [
                        {
                            promotionId: 'offer',
                            custom: false,
                            manual: false,
                            couponCode: 'SAVE',
                            appliedDiscount: { type: 'free' as const },
                        },
                    ],
                },
            ],
            couponItems: [{ code: 'SAVE', valid: false }],
        };
        const { container } = await renderSummary({ basket: candidate });
        expect(container).toBeEmptyDOMElement();
    });
    it('opens the supplied working context by click and keyboard, independently of progress', async () => {
        const openContext = vi.fn();
        const user = userEvent.setup();
        await renderSummary({ fulfillmentContext: { bookedSlot, openContext } });
        const change = screen.getByRole('button', { name: /Delivery.*Wednesday.*Change/ });
        await user.click(change);
        await user.keyboard('{Enter}');
        expect(openContext).toHaveBeenCalledTimes(2);
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });
    it('does not expose an inert booking action without a real opener', async () => {
        const { container } = await renderSummary({
            fulfillmentContext: { bookedSlot } as unknown as CartFulfillmentContext,
        });
        expect(container).toBeEmptyDOMElement();
    });
    it('does not synthesize booking context from shipment custom fields', async () => {
        await renderSummary({
            basket: {
                ...basket,
                shipments: [
                    { shipmentId: 'shipment', c_deliverySlotId: 'unprojected-slot', c_deliveryWindow: '10:00–12:00' },
                ],
            },
        });
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });
    it.each([
        'en-GB',
        'en-US',
        'fr-FR',
    ] as const)('wires complete %s labels and rounds the hold up to minutes', async (locale) => {
        mocks.locale = locale;
        const now = Date.parse('2030-06-05T09:00:00Z');
        vi.spyOn(Date, 'now').mockReturnValue(now);
        await renderSummary({
            basket: offerBasket,
            fulfillmentContext: {
                bookedSlot: { ...bookedSlot, holdExpiresAt: new Date(now + 65_000).toISOString() },
                openContext: vi.fn(),
            },
        });
        const labels = fulfillmentLabels[locale];
        expect(
            screen.getByText(locale === 'fr-FR' ? 'Créneau conservé encore 2 min' : 'Held for 2 mins')
        ).toBeVisible();
        const amount = formatCurrency(60, locale, 'GBP');
        const remaining = labels.deliveryProgress.remaining.replace('{{amount}}', amount);
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', remaining);
        for (const section of ['fulfillment', 'deliveryProgress', 'unavailable'] as const) {
            expect(Object.keys(labels[section]).sort()).toEqual(Object.keys(cartFulfillmentENGB[section]).sort());
            expect(Object.values(labels[section]).every((value) => value.trim().length > 0)).toBe(true);
        }
    });
    it.each([
        ['en-GB', 5_040_000, 'Held for 1 hr 24 mins'],
        ['en-GB', 3_660_000, 'Held for 1 hr 1 min'],
        ['en-GB', 7_200_000, 'Held for 2 hr 0 mins'],
        ['en-US', 3_600_000, 'Held for 1 hr 0 mins'],
        ['fr-FR', 5_040_000, 'Créneau conservé encore 1 h 24 min'],
        ['en-GB', 1_000, 'Held for 1 min'],
        ['en-US', 1_560_000, 'Held for 26 mins'],
        ['en-US', 60_000, 'Held for 1 min'],
        ['fr-FR', 1_560_000, 'Créneau conservé encore 26 min'],
    ] as const)('formats %s hold of %i ms as %s', async (locale, duration, expected) => {
        mocks.locale = locale;
        const now = Date.parse('2030-06-05T09:00:00Z');
        vi.spyOn(Date, 'now').mockReturnValue(now);
        await renderSummary({
            fulfillmentContext: {
                bookedSlot: { ...bookedSlot, holdExpiresAt: new Date(now + duration).toISOString() },
                openContext: vi.fn(),
            },
        });
        expect(screen.getByText(expected)).toBeVisible();
    });
});
