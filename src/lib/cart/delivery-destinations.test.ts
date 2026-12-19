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

import { describe, it, expect } from 'vitest';
import {
    getActiveDeliveryShipments,
    getSingleDeliveryShipment,
    getCheckoutDeliveryShipment,
    getCheckoutPickupShipment,
    getCheckoutBillingSourceShipment,
} from './shipments';
describe('active delivery destination resolution', () => {
    it('ignores empty pickup me instead of using the first shipment', () => {
        const actual = { shipmentId: 'recipient', shippingAddress: { address1: 'Customer address' } };
        const basket = {
            shipments: [{ shipmentId: 'me', c_fromStoreId: 'A' }, actual],
            productItems: [{ itemId: 'one', shipmentId: 'recipient' }],
        };
        expect(getSingleDeliveryShipment(basket)).toBe(actual);
    });
    it('does not choose a recipient when two populated delivery groups exist', () => {
        const basket = {
            shipments: [{ shipmentId: 'me' }, { shipmentId: 'other' }],
            productItems: [{ shipmentId: 'me' }, { shipmentId: 'other' }],
        };
        expect(getActiveDeliveryShipments(basket)).toHaveLength(2);
        expect(getSingleDeliveryShipment(basket)).toBeUndefined();
    });
    it('reuses empty delivery me and tolerates a missing basket', () => {
        expect(
            getSingleDeliveryShipment({
                shipments: [{ shipmentId: 'pickup', c_fromStoreId: 'A' }, { shipmentId: 'me' }],
            })
        ).toEqual({ shipmentId: 'me' });
        expect(getActiveDeliveryShipments(undefined)).toEqual([]);
    });
    it('uses the ordinary delivery recipient when native bonus roots occupy a same-address secondary group', () => {
        const shippingAddress = { address1: 'Home', city: 'London', postalCode: 'SW1A 1AA', countryCode: 'GB' };
        const recipient = { shipmentId: 'recipient', shippingAddress };
        const basket = {
            shipments: [{ shipmentId: 'bonus', shippingAddress }, recipient],
            productItems: [
                { itemId: 'gift', shipmentId: 'bonus', bonusProductLineItem: true },
                { itemId: 'regular', shipmentId: 'recipient' },
            ],
        };
        expect(getSingleDeliveryShipment(basket)).toBeUndefined();
        expect(getCheckoutDeliveryShipment(basket)).toBe(recipient);
    });
    it('does not collapse distinct delivery street addresses', () => {
        const shippingAddress = { address1: 'Home', city: 'London', postalCode: 'SW1A 1AA', countryCode: 'GB' };
        const basket = {
            shipments: [
                { shipmentId: 'a', shippingAddress },
                { shipmentId: 'b', shippingAddress: { ...shippingAddress, address1: 'Another home' } },
            ],
            productItems: [{ shipmentId: 'a' }, { shipmentId: 'b' }],
        };
        expect(getCheckoutDeliveryShipment(basket)).toBeUndefined();
    });
    it('does not choose among multiple addressless groups', () => {
        expect(
            getCheckoutDeliveryShipment({
                shipments: [{ shipmentId: 'a' }, { shipmentId: 'b' }],
                productItems: [{ shipmentId: 'a' }, { shipmentId: 'b' }],
            })
        ).toBeUndefined();
    });
    it.each([
        'address2',
        'phone',
        'jobTitle',
        'postBox',
        'companyName',
        'salutation',
        'secondName',
        'suite',
        'title',
        'c_recipient',
    ])('uses the distribution grouping when only %s differs', (field) => {
        const address = { address1: 'Home', city: 'London', postalCode: 'SW1A 1AA', countryCode: 'GB' };
        expect(
            getCheckoutDeliveryShipment({
                shipments: [
                    { shipmentId: 'a', shippingAddress: address },
                    { shipmentId: 'b', shippingAddress: { ...address, [field]: 'Different recipient' } },
                ],
                productItems: [{ shipmentId: 'a' }, { shipmentId: 'b', bonusProductLineItem: true }],
            })
        ).toMatchObject({ shipmentId: 'a' });
    });
    it('uses occupied pickup B after A pickup to delivery to B pickup leaves empty historical groups', () => {
        const actual = { shipmentId: 'pickup-b', c_fromStoreId: 'B', shippingAddress: { address1: 'Store B' } };
        const basket = {
            shipments: [
                { shipmentId: 'me', c_fromStoreId: 'A', shippingAddress: { address1: 'Store A' } },
                { shipmentId: 'delivery', shippingAddress: { address1: 'Old home' } },
                actual,
            ],
            productItems: [{ itemId: 'regular', shipmentId: 'pickup-b' }],
        };
        expect(getCheckoutPickupShipment(basket)).toBe(actual);
        expect(getCheckoutDeliveryShipment(basket)).toBeUndefined();
    });
    it('includes gift certificate occupancy without selecting empty pickup me', () => {
        const actual = { shipmentId: 'pickup-b', c_fromStoreId: 'B' };
        expect(
            getCheckoutPickupShipment({
                shipments: [{ shipmentId: 'me', c_fromStoreId: 'A' }, actual],
                giftCertificateItems: [{ shipmentId: 'pickup-b', amount: 10, recipientEmail: 'qa@example.test' }],
            })
        ).toBe(actual);
    });
    it('does not fall back to pickup when actual delivery recipients are ambiguous', () => {
        const basket = {
            shipments: [{ shipmentId: 'a' }, { shipmentId: 'b' }, { shipmentId: 'pickup', c_fromStoreId: 'B' }],
            productItems: [{ shipmentId: 'a' }, { shipmentId: 'b' }, { shipmentId: 'pickup' }],
        };
        expect(getCheckoutDeliveryShipment(basket)).toBeUndefined();
        expect(getCheckoutPickupShipment(basket)).toBeUndefined();
    });
    it('does not choose billing from multiple occupied pickup stores', () => {
        expect(
            getCheckoutPickupShipment({
                shipments: [
                    { shipmentId: 'a', c_fromStoreId: 'A' },
                    { shipmentId: 'b', c_fromStoreId: 'B' },
                ],
                productItems: [{ shipmentId: 'a' }, { shipmentId: 'b' }],
            })
        ).toBeUndefined();
    });
});

describe('complete checkout billing sources', () => {
    const address = { address1: 'Home', city: 'London', postalCode: 'SW1A 1AA', countryCode: 'GB' };
    it.each(['delivery', 'pickup'])('requires explicit billing for an incomplete %s address', (mode) => {
        const basket = {
            shipments: [
                {
                    shipmentId: 'occupied',
                    ...(mode === 'pickup' ? { c_fromStoreId: 'A' } : {}),
                    shippingAddress: { ...address, postalCode: '' },
                },
            ],
            productItems: [{ shipmentId: 'occupied' }],
        };
        expect(getCheckoutBillingSourceShipment(basket)).toBeUndefined();
    });
    it('skips an incomplete delivery recipient for a complete occupied recipient', () => {
        const complete = { shipmentId: 'complete', shippingAddress: address };
        expect(
            getCheckoutBillingSourceShipment({
                shipments: [{ shipmentId: 'partial', shippingAddress: { ...address, city: '' } }, complete],
                productItems: [{ shipmentId: 'partial' }, { shipmentId: 'complete' }],
            })
        ).toBe(complete);
    });
});
