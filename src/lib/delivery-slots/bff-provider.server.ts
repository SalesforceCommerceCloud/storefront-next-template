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
import type { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getLogger } from '@/lib/logger.server';
import { correlationContext } from '@/lib/correlation';
import type { AppConfig } from '@/types/config';
import {
    resolveSchedulerCoreConfig,
    reserveDeliverySlot as schedulerReserveDeliverySlot,
    confirmDeliverySlot as schedulerConfirmDeliverySlot,
    cancelServiceAppointment as schedulerCancelServiceAppointment,
    countFutureServiceAppointments,
    getServiceTerritories as schedulerGetServiceTerritories,
    resolveWorkTypeGroupIdByName,
    checkDeliverySlotCapacity,
    getDeliverySlotAvailability,
    verifyDeliverySlotOwner,
} from '@/lib/scheduler/scheduler.server';
import type {
    DeliverySlotProvider,
    DeliveryAvailabilityInput,
    DeliveryAvailabilityResult,
    DeliverySlotReserveInput,
    DeliverySlotReserveResult,
    DeliverySlotConfirmInput,
    DeliverySlotConfirmResult,
    DeliverySlotErrorCode,
} from './types';

function classifySchedulerErrorCode(code?: string): DeliverySlotErrorCode {
    if (!code) return 'UNAVAILABLE';
    if (code === 'SCHEDULER_NOT_CONFIGURED') return 'NOT_CONFIGURED';
    if (code === 'SCHEDULER_AUTHORIZATION') return 'AUTHORIZATION';
    if (code === 'SCHEDULER_RATE_LIMITED') return 'RATE_LIMITED';
    if (code === 'INVALID_REQUEST') return 'INVALID_REQUEST';
    if (code === 'SCHEDULER_SLOT_TAKEN') return 'SLOT_TAKEN';
    return 'UNAVAILABLE';
}

/**
 * BFF delivery slot provider.
 *
 * Reuses the same Salesforce Core org connection as the BFF appointment provider
 * (`scheduler.server.ts` OAuth client-credentials), but queries delivery-zone
 * ServiceTerritories and the delivery WorkTypeGroup instead of boutique territories.
 */
export function createBffDeliverySlotProvider(
    context: RouterContextProvider | Readonly<RouterContextProvider>
): DeliverySlotProvider {
    return {
        name: 'bff',

        async getAvailability(input: DeliveryAvailabilityInput): Promise<DeliveryAvailabilityResult> {
            const appConfig = getConfig(context);
            const core = resolveSchedulerCoreConfig(appConfig);
            if (!core || !core.enabled) {
                return {
                    success: false,
                    error: { code: 'NOT_CONFIGURED', status: 503, message: 'Scheduler not configured' },
                };
            }

            const options = { logger: getLogger(context), correlationId: context.get(correlationContext) };

            // Resolve territory: use provided Id or find by postal code coverage.
            let resolvedTerritoryId = input.territoryId;
            if (!resolvedTerritoryId && input.postalCode) {
                const territoriesResult = await schedulerGetServiceTerritories(
                    core,
                    { siteId: appConfig.scheduler?.siteId, serviceType: 'delivery' },
                    options
                );
                if (territoriesResult.success) {
                    const normalizedPostal = input.postalCode.replace(/\s+/g, '').toUpperCase();
                    const matched = territoriesResult.territories.find((t) => {
                        if (!t.coveragePostalCodes) return false;
                        return t.coveragePostalCodes
                            .split(',')
                            .map((p) => p.trim().replace(/\s+/g, '').toUpperCase())
                            .includes(normalizedPostal);
                    });
                    if (!matched) {
                        return {
                            success: false,
                            error: {
                                code: 'NOT_COVERED',
                                status: 503,
                                message: 'Delivery not available for this postal code',
                            },
                        };
                    }
                    // Use sfId (Salesforce record ID) for Core API; matched.id is ExternalId__c
                    resolvedTerritoryId = (matched as typeof matched & { sfId?: string }).sfId ?? matched.id;
                }
            }

            if (!resolvedTerritoryId) {
                return {
                    success: false,
                    error: { code: 'NOT_COVERED', status: 503, message: 'No delivery territory found' },
                };
            }

            // workTypeGroupId must be resolved by the coverage BFF (territory-first STWT lookup).
            // No name-based fallback — it would non-deterministically pick the wrong group when
            // multiple verticals share the same gateway method on a shared Core org.
            const workTypeGroupId = input.workTypeGroupId;
            if (!workTypeGroupId) {
                return {
                    success: false,
                    error: {
                        code: 'NOT_CONFIGURED',
                        status: 503,
                        message: 'Delivery WorkTypeGroup not found — workTypeGroupId required',
                    },
                };
            }

            // Use merchant-defined slot generation — does NOT call Connect REST availability API.
            // Appointment scheduling uses getAvailability (Connect REST) — this is delivery-only.
            const result = await getDeliverySlotAvailability(
                core,
                {
                    workTypeGroupId,
                    territoryId: resolvedTerritoryId,
                    horizonDays: appConfig.deliverySlots?.horizonDays ?? 14,
                    includeFullSlots: input.includeFullSlots,
                },
                options
            );

            if (!result.success) {
                return {
                    success: false,
                    error: {
                        code: classifySchedulerErrorCode(result.error?.code),
                        message: 'Delivery slot availability is currently unavailable',
                    },
                };
            }

            // Map delivery slots to the shared DeliverySlot shape.
            const deliverySlots = result.data.deliverySlots ?? [];
            const slots = deliverySlots.map((win) => ({
                id: `${win.startTime}:${win.endTime}:${win.workTypeId}`,
                startTime: win.startTime,
                endTime: win.endTime,
                availableCapacity: win.availableCapacity,
                fee: 0, // fee determined by SFCC shipping method at slot confirmation
                // Pass through so pricing API can be keyed by method without coverage lookup.
                shippingMethodId: win.shippingMethodId,
            }));
            return {
                success: true,
                slots,
                ...(result.data.timezone ? { timezone: result.data.timezone } : {}),
                ...(resolvedTerritoryId ? { territoryId: resolvedTerritoryId } : {}),
            };
        },

        async reserveSlot(input: DeliverySlotReserveInput): Promise<DeliverySlotReserveResult> {
            const appConfig = getConfig(context);
            const core = resolveSchedulerCoreConfig(appConfig);
            if (!core || !core.enabled) {
                return {
                    success: false,
                    error: { code: 'NOT_CONFIGURED', status: 503, message: 'Scheduler not configured' },
                };
            }

            const opts0 = { logger: getLogger(context), correlationId: context.get(correlationContext) };

            // Cancel the previous hold BEFORE counting so the shopper's existing slot doesn't
            // consume quota when they are replacing it (re-selection at the booking limit).
            // Ownership is verified first to prevent cross-shopper cancellation via spoofed IDs.
            if (input.previousServiceAppointmentId) {
                const ownerCheck = await verifyDeliverySlotOwner(
                    core,
                    input.previousServiceAppointmentId,
                    input.shopperExternalId,
                    opts0
                ).catch(() => ({ owned: false }));
                if (ownerCheck.owned) {
                    await schedulerCancelServiceAppointment(core, input.previousServiceAppointmentId, opts0).catch(
                        (err) => opts0.logger?.warn('DeliverySlotsBFF: cancel-previous failed (non-fatal)', { err })
                    );
                }
            }

            // Per-customer booking limit: fail open on count error (don't block on a SOQL failure).
            // Scope the count to the delivery WorkTypeGroup so boutique appointment SAs don't
            // consume the delivery booking quota.
            const maxBookings = appConfig.deliverySlots?.maxBookingsPerCustomer ?? 2;
            const deliveryGroupName = appConfig.deliverySlots?.standardWorkTypeGroupName ?? 'Standard Home Delivery';
            const deliveryGroupId = (await resolveWorkTypeGroupIdByName(core, deliveryGroupName, opts0)) ?? undefined;
            const currentCount = await countFutureServiceAppointments(
                core,
                input.shopperExternalId,
                opts0,
                deliveryGroupId
            );
            if (currentCount !== null && currentCount >= maxBookings) {
                return {
                    success: false,
                    error: {
                        code: 'CUSTOMER_BOOKING_LIMIT_REACHED',
                        status: 422,
                        message: `You already have ${currentCount} active delivery slot${currentCount === 1 ? '' : 's'} scheduled. Maximum is ${maxBookings}.`,
                    },
                };
            }

            const opts = opts0;

            // Slot capacity check: compare existing bookings for this window vs SN_MaxDeliveries__c.
            // Requires territoryId and workTypeId — skip if either is missing (fail open).
            if (input.territoryId && input.workTypeId) {
                const hasCapacity = await checkDeliverySlotCapacity(
                    core,
                    {
                        schedStartTime: input.schedStartTime,
                        schedEndTime: input.schedEndTime,
                        territoryId: input.territoryId,
                        workTypeId: input.workTypeId,
                    },
                    opts
                );
                if (!hasCapacity) {
                    return {
                        success: false,
                        error: {
                            code: 'SLOT_TAKEN',
                            status: 409,
                            message: 'This delivery window is fully booked. Please select another.',
                        },
                    };
                }
            }

            const result = await schedulerReserveDeliverySlot(
                core,
                {
                    schedStartTime: input.schedStartTime,
                    schedEndTime: input.schedEndTime,
                    email: input.email,
                    shopperExternalId: input.shopperExternalId,
                    subject: input.subject,
                    territoryId: input.territoryId ?? '',
                    workTypeId: input.workTypeId ?? '',
                },
                opts
            );

            if (!result.success) {
                const code = classifySchedulerErrorCode(result.error?.code);
                return {
                    success: false,
                    error: {
                        code,
                        status: code === 'SLOT_TAKEN' ? 409 : 502,
                        message: code === 'SLOT_TAKEN' ? 'Slot no longer available' : 'Reservation failed',
                    },
                };
            }

            const holdDurationMinutes = (getConfig(context) as AppConfig).deliverySlots?.holdDurationMinutes ?? 30;
            return {
                success: true,
                serviceAppointmentId: result.data.serviceAppointmentId,
                holdExpiresAt: new Date(Date.now() + holdDurationMinutes * 60_000).toISOString(),
                deliveryMode: 'HOME_DELIVERY',
            };
        },

        async confirmSlot(input: DeliverySlotConfirmInput): Promise<DeliverySlotConfirmResult> {
            const appConfig = getConfig(context);
            const core = resolveSchedulerCoreConfig(appConfig);
            if (!core || !core.enabled) {
                return {
                    success: false,
                    error: { code: 'NOT_CONFIGURED', status: 503, message: 'Scheduler not configured' },
                };
            }
            const result = await schedulerConfirmDeliverySlot(core, input.slotId, {
                logger: getLogger(context),
                correlationId: context.get(correlationContext),
            });
            if (!result.success) {
                return {
                    success: false,
                    error: { code: 'UNAVAILABLE', status: 502, message: 'Failed to confirm delivery slot' },
                };
            }
            return { success: true, serviceAppointmentId: input.slotId };
        },
    };
}
