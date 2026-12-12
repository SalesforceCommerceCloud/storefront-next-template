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

/** A delivery window returned by the availability API. */
export interface DeliverySlot {
    /** Opaque slot identifier (startTime:endTime:territoryId). Passed to reserveDeliverySlot. */
    id: string;
    startTime: string;
    endTime: string;
    /** Remaining capacity (0 = sold out). */
    availableCapacity: number;
    /** Delivery fee for this window (0 = free). */
    fee: number;
    /** SFCC shipping method ID from Core WorkType.SN_ShippingMethodId__c — used for basket pricing lookup. */
    shippingMethodId?: string;
}

/** A delivery zone (ServiceTerritory) matched by postal code. */
export interface DeliveryZone {
    id: string;
    name: string;
    timezone: string;
    postalCodes?: string[];
}

/** Error codes for delivery slot operations. */
export type DeliverySlotErrorCode =
    | 'NOT_CONFIGURED'
    | 'NOT_COVERED'
    | 'UNAVAILABLE'
    | 'AUTHORIZATION'
    | 'RATE_LIMITED'
    | 'INVALID_REQUEST'
    | 'SLOT_TAKEN'
    | 'HOLD_EXPIRED'
    | 'CUSTOMER_BOOKING_LIMIT_REACHED';

/** Delivery slot provider error. */
export interface DeliverySlotError {
    code: DeliverySlotErrorCode;
    status?: number;
    message?: string;
}

/** Result types */
export type DeliveryAvailabilityResult =
    | { success: true; slots: DeliverySlot[]; timezone?: string; territoryId?: string }
    | { success: false; error: DeliverySlotError };

export type DeliverySlotReserveResult =
    | {
          success: true;
          serviceAppointmentId: string;
          holdExpiresAt?: string;
          deliveryFee?: number;
          deliveryMode?: string;
      }
    | { success: false; error: DeliverySlotError };

export type DeliverySlotConfirmResult =
    | { success: true; serviceAppointmentId: string }
    | { success: false; error: DeliverySlotError };

/** Input for checking delivery slot availability. */
export interface DeliveryAvailabilityInput {
    territoryId?: string;
    workTypeGroupId?: string;
    postalCode?: string;
    /** When true, include capacity-0 (fully booked) slots so the UI can show "is full" indicators. */
    includeFullSlots?: boolean;
}

/** Input for reserving a delivery slot. */
export interface DeliverySlotReserveInput {
    schedStartTime: string;
    schedEndTime: string;
    /** Shopper email — derived server-side from the SCAPI customer profile, never from client input. */
    email: string;
    shopperExternalId: string;
    territoryId?: string;
    workTypeId?: string;
    subject?: string;
    /** If set, cancel this SA before creating the new one (re-selection cleanup). */
    previousServiceAppointmentId?: string;
}

/** Input for confirming a delivery slot at order placement. */
export interface DeliverySlotConfirmInput {
    slotId: string;
    orderId: string;
}

/**
 * Delivery slot provider interface.
 * Implemented by BFF (storefront Node → Core org) and SCAPI (sfnext-delivery-slots CAP) backends.
 */
export interface DeliverySlotProvider {
    readonly name: 'bff' | 'scapi';
    getAvailability(input: DeliveryAvailabilityInput): Promise<DeliveryAvailabilityResult>;
    reserveSlot(input: DeliverySlotReserveInput): Promise<DeliverySlotReserveResult>;
    confirmSlot(input: DeliverySlotConfirmInput): Promise<DeliverySlotConfirmResult>;
}
