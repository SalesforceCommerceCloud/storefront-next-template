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
import { data, type LoaderFunctionArgs, type ShouldRevalidateFunctionArgs } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getAuth as getAuthServer } from '@/middlewares/auth.server';
import { getLogger } from '@/lib/logger.server';
import { isSameOrigin } from '@/lib/origin';
import { createApiClients } from '@/lib/api-clients.server';
import { correlationContext } from '@/lib/correlation';
import {
    resolveSchedulerCoreConfig,
    getServiceTerritories as schedulerGetServiceTerritories,
    getWorkTypes as schedulerGetWorkTypes,
    resolveWorkTypeGroupIdByShippingMethodId,
} from '@/lib/scheduler/scheduler.server';
import type { AppConfig } from '@/types/config';

export function shouldRevalidate(_args: ShouldRevalidateFunctionArgs): boolean {
    return false;
}

export interface DeliveryCoverageTerritory {
    id: string;
    name: string;
    storeId: string;
    inventoryId: string | null;
    /** Whether all basket items are in stock at this territory's store. null = inventory check skipped (no basketId or inventoryId). */
    allItemsInStock: boolean | null;
    /** Product IDs that are out of stock at this territory, when allItemsInStock is false. */
    outOfStockProductIds?: string[];
}

export interface DeliveryCoverageWorkType {
    id: string;
    name: string;
    shippingMethodId: string;
    workTypeGroupId: string;
}

export interface DeliveryCoverageResult {
    success: boolean;
    territories?: DeliveryCoverageTerritory[];
    workTypes?: DeliveryCoverageWorkType[];
    error?: string;
}

/**
 * GET /resource/delivery-slots-coverage?postalCode=...&mode=...
 *
 * Returns service territories and WorkTypes for slot availability checks.
 * Also returns the WorkTypes for the requested group with their SFCC shipping method IDs.
 *
 * mode=deliver (default): filters territories by SN_CoveragePostalCodes__c — for home delivery
 *   where availability depends on the shopper's address.
 * mode=collect: skips the postal-code filter and returns all territories — for collect-in-store
 *   where the shopper travels to any boutique regardless of delivery address.
 *
 * Called by DeliverySlotPicker / DeliverySlotSheet before slot availability.
 */
export async function loader({ request, context }: LoaderFunctionArgs) {
    const logger = getLogger(context);

    if (!isSameOrigin(request)) {
        return data<DeliveryCoverageResult>({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    const session = getAuthServer(context);
    if (!session.customerId) {
        return data<DeliveryCoverageResult>(
            { success: false, error: 'An active shopper session is required' },
            { status: 401 }
        );
    }

    const appConfig = getConfig(context) as AppConfig;
    if (!appConfig.deliverySlots?.enabled) {
        return data<DeliveryCoverageResult>({ success: false, error: 'Delivery slots not enabled' }, { status: 404 });
    }

    const url = new URL(request.url);
    const postalCode = url.searchParams.get('postalCode');
    const basketId = url.searchParams.get('basketId');
    // 'collect' skips postal-code gating — shopper picks up at any boutique.
    const mode = url.searchParams.get('mode') ?? 'deliver';
    // Resolve WorkTypeGroup purely via SN_ShippingMethodId__c on WorkType — no name-based fallback.
    // Every currency's gateway method must have a matching routing-anchor WorkType in Core:
    //   USD deliver: home-delivery-slots-usd  → Home Delivery Gateway  → Boutique Delivery Slots
    //   GBP deliver: home-delivery-slots-gbp  → Home Delivery Gateway GBP → Standard Home Delivery
    //   USD collect: collect-in-store-usd     → Collect Morning (anchor)  → Boutique Collect Slots
    // Collect mode defaults to 'collect-in-store-usd' when no shippingMethodId is provided.
    const shippingMethodId = url.searchParams.get('shippingMethodId');
    const resolveMethodId = mode === 'collect' ? (shippingMethodId ?? 'collect-in-store-usd') : shippingMethodId;

    if (!postalCode && mode !== 'collect') {
        return data<DeliveryCoverageResult>({ success: false, error: 'postalCode is required' }, { status: 400 });
    }

    const core = resolveSchedulerCoreConfig(appConfig);
    if (!core || !core.enabled) {
        return data<DeliveryCoverageResult>({ success: false, error: 'Scheduler not configured' }, { status: 503 });
    }

    const correlationId = context.get(correlationContext);
    const options = { logger, correlationId };

    // Resolve WorkTypeGroup Id via SN_ShippingMethodId__c match only.
    // Returns empty coverage (no territories) if no matching WorkType found — the caller
    // (DeliverySlotSheet) treats this as "deliver not supported" and disables the Deliver tab.
    const workTypeGroupId = resolveMethodId
        ? await resolveWorkTypeGroupIdByShippingMethodId(core, resolveMethodId, options)
        : null;
    if (!workTypeGroupId) {
        return data<DeliveryCoverageResult>({ success: true, territories: [], workTypes: [] });
    }

    try {
        // Fetch delivery territories from Core, filtered by SN_SupportsDelivery__c.
        const territoriesResult = await schedulerGetServiceTerritories(
            core,
            { siteId: appConfig.scheduler?.siteId, serviceType: 'delivery' },
            options
        );

        if (!territoriesResult.success) {
            return data<DeliveryCoverageResult>(
                { success: false, error: 'Could not load delivery territories' },
                { status: 503 }
            );
        }

        // Filter territories by postal code coverage — skipped for collect mode since the
        // shopper travels to the boutique and their delivery address is irrelevant.
        const normalizedPostal = postalCode ? postalCode.replace(/\s+/g, '').toUpperCase() : '';
        const matchedTerritories =
            mode === 'collect'
                ? territoriesResult.territories
                : territoriesResult.territories.filter((t) => {
                      if (!t.coveragePostalCodes) return false;
                      return t.coveragePostalCodes
                          .split(',')
                          .map((p) => p.trim().replace(/\s+/g, '').toUpperCase())
                          .includes(normalizedPostal);
                  });

        if (matchedTerritories.length === 0) {
            return data<DeliveryCoverageResult>({
                success: true,
                territories: [],
                workTypes: [],
            });
        }

        // Enrich matched territories with B2C store inventoryId via getStores.
        // ExternalId__c on ServiceTerritory = B2C store ID.
        const storeIds = matchedTerritories
            .map((t) => t.externalId ?? t.id)
            .filter(Boolean)
            .join(',');

        // Fetch store inventory IDs and basket product IDs concurrently — these are independent requests.
        const clients = createApiClients(context);
        const [inventoryMap, basketProductIds] = await Promise.all([
            (async (): Promise<Record<string, string | null>> => {
                const map: Record<string, string | null> = {};
                try {
                    const { data: storesResult } = await clients.shopperStores.getStores({
                        params: { query: { ids: storeIds } },
                    });
                    const stores = (storesResult as { data?: Array<{ id?: string; inventoryId?: string }> }).data ?? [];
                    for (const store of stores) {
                        if (store.id) map[store.id] = store.inventoryId ?? null;
                    }
                } catch (err) {
                    logger.warn('DeliverySlotsCoverage: getStores failed, proceeding without inventoryId', { err });
                }
                return map;
            })(),
            (async (): Promise<string[]> => {
                if (!basketId) return [];
                try {
                    const { data: basket } = await clients.shopperBasketsV2.getBasket({
                        params: { path: { basketId } },
                    });
                    return (basket?.productItems ?? [])
                        .map((item: { productId?: string }) => item.productId)
                        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
                } catch (err) {
                    logger.warn('DeliverySlotsCoverage: getBasket failed, skipping inventory check', { err });
                    return [];
                }
            })(),
        ]);

        // Check per-territory inventory when inventoryId + basket products are available.
        const territoryInventoryStatus: Record<string, { allInStock: boolean; outOfStock: string[] }> = {};
        if (basketProductIds.length > 0) {
            await Promise.all(
                Object.entries(inventoryMap).map(async ([storeId, inventoryId]) => {
                    if (!inventoryId) return;
                    try {
                        const inventoryClients = createApiClients(context);
                        const responses = await inventoryClients.shopperAvailability.getAvailability({
                            params: {
                                query: {
                                    productIds: basketProductIds.slice(0, 24),
                                    inventoryIds: [inventoryId],
                                },
                            },
                        });
                        const records =
                            (responses.data as { data?: Array<{ id?: string; orderable?: boolean }> })?.data ?? [];
                        const outOfStock = records
                            .filter((r) => r.id && r.orderable === false)
                            .map((r) => r.id as string);
                        territoryInventoryStatus[storeId] = {
                            allInStock: outOfStock.length === 0,
                            outOfStock,
                        };
                    } catch {
                        // Fail open — don't block delivery if inventory check errors.
                    }
                })
            );
        }

        const territories: DeliveryCoverageTerritory[] = matchedTerritories.map((t) => {
            // sfId is the Salesforce record ID — required for Core Data API calls (ServiceTerritoryId).
            // t.id is ExternalId__c (links to B2C store) — used for store/inventory lookup only.
            const sfId = (t as typeof t & { sfId?: string }).sfId ?? t.id;
            const storeId = t.externalId ?? t.id;
            const inventoryId = inventoryMap[storeId] ?? null;
            const invStatus = inventoryId ? territoryInventoryStatus[storeId] : undefined;
            return {
                id: sfId,
                name: t.name,
                storeId,
                inventoryId,
                allItemsInStock: invStatus !== undefined ? invStatus.allInStock : null,
                ...(invStatus && !invStatus.allInStock ? { outOfStockProductIds: invStatus.outOfStock } : {}),
            };
        });

        // Fetch WorkTypes for the requested group to get shippingMethodId per WorkType.
        let workTypes: DeliveryCoverageWorkType[] = [];
        try {
            // Pass workTypeGroupId directly — avoids territory-based resolution which finds appointment groups.
            const wtInput = workTypeGroupId ? { workTypeGroupId } : { territoryId: territories[0]?.id };
            const wtResult = await schedulerGetWorkTypes(core, wtInput, options);
            if (wtResult.success) {
                workTypes = wtResult.workTypes
                    .filter((wt) => wt.workTypeGroupId === workTypeGroupId)
                    .map((wt) => ({
                        id: wt.id,
                        name: wt.name,
                        workTypeGroupId: wt.workTypeGroupId,
                        shippingMethodId: (wt as typeof wt & { shippingMethodId?: string }).shippingMethodId ?? '',
                    }));
            }
        } catch (err) {
            logger.warn('DeliverySlotsCoverage: getWorkTypes failed', { err });
        }

        return data<DeliveryCoverageResult>({ success: true, territories, workTypes });
    } catch (error) {
        logger.error('DeliverySlotsCoverage: failed', { error });
        return data<DeliveryCoverageResult>(
            { success: false, error: 'Delivery coverage check is currently unavailable' },
            { status: 502 }
        );
    }
}
