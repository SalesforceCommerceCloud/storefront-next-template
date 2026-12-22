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
import { describe, expect, it } from 'vitest';
import type { ShouldRevalidateFunctionArgs } from 'react-router';
import { shouldRevalidate as cartPolicy } from './cart';
import { shouldRevalidate as rootPolicy } from './root';

function args(overrides: Partial<ShouldRevalidateFunctionArgs> = {}): ShouldRevalidateFunctionArgs {
    return {
        currentUrl: new URL('https://shop.example/cart'),
        nextUrl: new URL('https://shop.example/cart'),
        currentParams: {},
        nextParams: {},
        defaultShouldRevalidate: true,
        ...overrides,
    } as ShouldRevalidateFunctionArgs;
}

describe.each([
    ['cart', cartPolicy],
    ['root', rootPolicy],
] as const)('%s slot editor policy', (_name, policy) => {
    it.each([
        ['/GroceryNext/en-US/cart?coupon=kept', '/GroceryNext/en-US/cart?coupon=kept&cartSlot=change'],
        ['/GroceryNext/en-US/cart/?coupon=kept', '/GroceryNext/en-US/cart/?coupon=kept&cartSlot=change'],
        ['/cart?cartSlot=change&coupon=kept', '/cart?coupon=kept'],
    ])('keeps loaders mounted for editor-only navigation %s → %s', (from, to) => {
        expect(
            policy(
                args({
                    currentUrl: new URL(from, 'https://shop.example'),
                    nextUrl: new URL(to, 'https://shop.example'),
                })
            )
        ).toBe(false);
    });

    it('retains revalidation when another query changes too', () => {
        expect(policy(args({ nextUrl: new URL('https://shop.example/cart?currency=USD&cartSlot=change') }))).toBe(true);
    });

    it('retains revalidation for other routes using an identically named query', () => {
        expect(
            policy(
                args({
                    currentUrl: new URL('https://shop.example/account'),
                    nextUrl: new URL('https://shop.example/account?cartSlot=change'),
                })
            )
        ).toBe(true);
    });

    it('does not mute explicit same-URL refreshes', () => {
        expect(policy(args())).toBe(true);
    });

    it('does not mute GET submissions or similarly named actions', () => {
        expect(policy(args({ formMethod: 'GET', formAction: '/resource/delivery-slots' }))).toBe(true);
        expect(policy(args({ formMethod: 'POST', formAction: '/resource/delivery-slots-coverage' }))).toBe(true);
    });
});

describe('cart reservation response handling', () => {
    it.each([
        [200, { success: true, serviceAppointmentId: 'held-appointment' }],
        [400, { success: false, error: 'Invalid request body' }],
        [409, { success: false, error: 'SLOT_TAKEN' }],
        [502, { success: false, error: 'Reservation failed' }],
    ])('keeps the picker mounted to process a reservation response %s', (actionStatus, actionResult) => {
        expect(
            cartPolicy(args({ formMethod: 'POST', formAction: '/resource/delivery-slots', actionStatus, actionResult }))
        ).toBe(false);
    });

    it.each([
        [401, 'TAOB_REAUTH_REQUIRED'],
        [403, 'Forbidden'],
        [409, 'AUTH_CONTEXT_CHANGED'],
    ])('keeps identity/authorization failures on the normal refresh path (%s)', (actionStatus, error) => {
        expect(
            cartPolicy(
                args({
                    formMethod: 'POST',
                    formAction: '/resource/delivery-slots',
                    actionStatus,
                    actionResult: { error },
                })
            )
        ).toBe(true);
    });
});
