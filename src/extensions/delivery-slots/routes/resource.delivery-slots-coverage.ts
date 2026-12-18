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
    getWorkTypeGroupsForTerritory,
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
    /** Store location fields from Core ServiceTerritory and SCAPI — used by store locator overlays for map display. */
    latitude?: number;
    longitude?: number;
    address1?: string;
    city?: string;
    countryCode?: string;
    postalCode?: string;
    phone?: string;
    timezone?: string;
    /** Store image URL from SCAPI `Store.image` — rendered by StoreMapImage in the canonical store locator. */
    image?: string;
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
    // storeId scopes WorkType resolution to this specific territory — each store is provisioned
    // independently via ServiceTerritoryWorkType records. When present (slot-calendar flow),
    // WorkTypes and WorkTypeGroupIds are derived from the territory, not from a gateway anchor.
    const storeId = url.searchParams.get('storeId');
    // shippingMethodId still accepted for backward compat (cache-busting) but no longer used
    // for WorkTypeGroup routing — the territory's own STWT records are authoritative.
    const shippingMethodId = url.searchParams.get('shippingMethodId');
    const resolveMethodId = shippingMethodId ?? undefined;

    if (!postalCode && mode !== 'collect' && !storeId) {
        return data<DeliveryCoverageResult>(
            { success: false, error: 'postalCode or storeId is required' },
            { status: 400 }
        );
    }

    const core = resolveSchedulerCoreConfig(appConfig);
    if (!core || !core.enabled) {
        return data<DeliveryCoverageResult>({ success: false, error: 'Scheduler not configured' }, { status: 503 });
    }

    const correlationId = context.get(correlationContext);
    const options = { logger, correlationId };

    // No shippingMethodId: return all territories for the siteId — used by store pickers
    // that need the full store list before mode/WorkType is known. Callers that need
    // WorkType-filtered coverage (DeliverySlotSheet, slot availability) always pass a
    // shippingMethodId, so this path only triggers for the store-picker use case.
    if (!resolveMethodId && !storeId) {
        try {
            const allTerrResult = await schedulerGetServiceTerritories(
                core,
                { siteId: appConfig.deliverySlots?.siteId, serviceType: 'delivery' },
                options
            );
            if (!allTerrResult.success) {
                return data<DeliveryCoverageResult>(
                    { success: false, error: 'Could not load delivery territories' },
                    { status: 503 }
                );
            }
            const clients = createApiClients(context);
            const storeIds = allTerrResult.territories
                .map((t) => t.externalId ?? t.id)
                .filter(Boolean)
                .join(',');
            type AllStoreData = {
                inventoryId: string | null;
                image?: string;
                latitude?: number;
                longitude?: number;
                address1?: string;
                city?: string;
                countryCode?: string;
                postalCode?: string;
                phone?: string;
            };
            const allStoreMap: Record<string, AllStoreData> = {};
            try {
                const { data: storesResult } = await clients.shopperStores.getStores({
                    params: { query: { ids: storeIds } },
                });
                const stores =
                    (
                        storesResult as {
                            data?: Array<{
                                id?: string;
                                inventoryId?: string;
                                image?: string;
                                latitude?: number;
                                longitude?: number;
                                address1?: string;
                                city?: string;
                                countryCode?: string;
                                postalCode?: string;
                                phone?: string;
                            }>;
                        }
                    ).data ?? [];
                for (const store of stores) {
                    if (store.id) {
                        allStoreMap[store.id] = {
                            inventoryId: store.inventoryId ?? null,
                            ...(store.image ? { image: store.image } : {}),
                            ...(store.latitude != null ? { latitude: store.latitude } : {}),
                            ...(store.longitude != null ? { longitude: store.longitude } : {}),
                            ...(store.address1 ? { address1: store.address1 } : {}),
                            ...(store.city ? { city: store.city } : {}),
                            ...(store.countryCode ? { countryCode: store.countryCode } : {}),
                            ...(store.postalCode ? { postalCode: store.postalCode } : {}),
                            ...(store.phone ? { phone: store.phone } : {}),
                        };
                    }
                }
            } catch (err) {
                logger.warn('DeliverySlotsCoverage: getStores failed in all-stores path', { err });
            }
            // Filter by postal code coverage when postalCode is provided (zip-based store filtering).
            const baseTerritoriesForAll = postalCode
                ? (() => {
                      const normalizedPostal = postalCode.replace(/\s+/g, '').toUpperCase();
                      return allTerrResult.territories.filter((t) => {
                          const coveragePostalCodes = (t as typeof t & { coveragePostalCodes?: string })
                              .coveragePostalCodes;
                          if (!coveragePostalCodes) return false;
                          return coveragePostalCodes
                              .split(',')
                              .map((p) => p.trim().replace(/\s+/g, '').toUpperCase())
                              .includes(normalizedPostal);
                      });
                  })()
                : allTerrResult.territories;

            const territories: DeliveryCoverageTerritory[] = baseTerritoriesForAll.map((t) => {
                const sfId = (t as typeof t & { sfId?: string }).sfId ?? t.id;
                const sfccStoreId = t.externalId ?? t.id;
                const sd = allStoreMap[sfccStoreId];
                return {
                    id: sfId,
                    name: t.name,
                    storeId: sfccStoreId,
                    inventoryId: sd?.inventoryId ?? null,
                    allItemsInStock: null,
                    ...(sd?.image ? { image: sd.image } : {}),
                    ...(sd?.latitude != null ? { latitude: sd.latitude } : {}),
                    ...(sd?.longitude != null ? { longitude: sd.longitude } : {}),
                    ...(sd?.address1 ? { address1: sd.address1 } : {}),
                    ...(sd?.city ? { city: sd.city } : {}),
                    ...(sd?.countryCode ? { countryCode: sd.countryCode } : {}),
                    ...(sd?.postalCode ? { postalCode: sd.postalCode } : {}),
                    ...(sd?.phone ? { phone: sd.phone } : {}),
                };
            });
            return data<DeliveryCoverageResult>({ success: true, territories, workTypes: [] });
        } catch (error) {
            logger.error('DeliverySlotsCoverage: all-stores fetch failed', { error });
            return data<DeliveryCoverageResult>(
                { success: false, error: 'Could not load delivery territories' },
                { status: 503 }
            );
        }
    }

    try {
        // Fetch delivery territories from Core, filtered by SN_SupportsDelivery__c.
        const territoriesResult = await schedulerGetServiceTerritories(
            core,
            { siteId: appConfig.deliverySlots?.siteId, serviceType: 'delivery' },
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
        type StoreLocationData = {
            inventoryId: string | null;
            image?: string;
            latitude?: number;
            longitude?: number;
            address1?: string;
            city?: string;
            countryCode?: string;
            postalCode?: string;
            phone?: string;
        };
        const [storeLocationMap, basketProductIds] = await Promise.all([
            (async (): Promise<Record<string, StoreLocationData>> => {
                const map: Record<string, StoreLocationData> = {};
                try {
                    const { data: storesResult } = await clients.shopperStores.getStores({
                        params: { query: { ids: storeIds } },
                    });
                    const stores =
                        (
                            storesResult as {
                                data?: Array<{
                                    id?: string;
                                    inventoryId?: string;
                                    image?: string;
                                    latitude?: number;
                                    longitude?: number;
                                    address1?: string;
                                    city?: string;
                                    countryCode?: string;
                                    postalCode?: string;
                                    phone?: string;
                                }>;
                            }
                        ).data ?? [];
                    for (const store of stores) {
                        if (store.id) {
                            map[store.id] = {
                                inventoryId: store.inventoryId ?? null,
                                ...(store.image ? { image: store.image } : {}),
                                ...(store.latitude != null ? { latitude: store.latitude } : {}),
                                ...(store.longitude != null ? { longitude: store.longitude } : {}),
                                ...(store.address1 ? { address1: store.address1 } : {}),
                                ...(store.city ? { city: store.city } : {}),
                                ...(store.countryCode ? { countryCode: store.countryCode } : {}),
                                ...(store.postalCode ? { postalCode: store.postalCode } : {}),
                                ...(store.phone ? { phone: store.phone } : {}),
                            };
                        }
                    }
                } catch (err) {
                    logger.warn('DeliverySlotsCoverage: getStores failed, proceeding without store data', { err });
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
                Object.entries(storeLocationMap).map(async ([sfccStoreId, { inventoryId }]) => {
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
                        territoryInventoryStatus[sfccStoreId] = {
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
            const sfccStoreId = t.externalId ?? t.id;
            const storeData = storeLocationMap[sfccStoreId];
            const inventoryId = storeData?.inventoryId ?? null;
            const invStatus = inventoryId ? territoryInventoryStatus[sfccStoreId] : undefined;
            const loc = t as typeof t & {
                latitude?: number;
                longitude?: number;
                address1?: string;
                city?: string;
                countryCode?: string;
                postalCode?: string;
                phone?: string;
                timezone?: string;
            };
            return {
                id: sfId,
                name: t.name,
                storeId: sfccStoreId,
                inventoryId,
                ...(storeData?.image ? { image: storeData.image } : {}),
                // Prefer SCAPI coordinates (from BM stores.xml) over Core territory fields.
                ...(storeData?.latitude != null
                    ? { latitude: storeData.latitude }
                    : loc.latitude != null
                      ? { latitude: loc.latitude }
                      : {}),
                ...(storeData?.longitude != null
                    ? { longitude: storeData.longitude }
                    : loc.longitude != null
                      ? { longitude: loc.longitude }
                      : {}),
                ...(storeData?.address1
                    ? { address1: storeData.address1 }
                    : loc.address1
                      ? { address1: loc.address1 }
                      : {}),
                ...(storeData?.city ? { city: storeData.city } : loc.city ? { city: loc.city } : {}),
                ...(storeData?.countryCode
                    ? { countryCode: storeData.countryCode }
                    : loc.countryCode
                      ? { countryCode: loc.countryCode }
                      : {}),
                ...(storeData?.postalCode
                    ? { postalCode: storeData.postalCode }
                    : loc.postalCode
                      ? { postalCode: loc.postalCode }
                      : {}),
                ...(storeData?.phone ? { phone: storeData.phone } : loc.phone ? { phone: loc.phone } : {}),
                allItemsInStock: invStatus !== undefined ? invStatus.allInStock : null,
                ...(invStatus && !invStatus.allInStock ? { outOfStockProductIds: invStatus.outOfStock } : {}),
                ...(loc.timezone ? { timezone: loc.timezone } : {}),
            };
        });

        // Derive WorkTypes from the territory's ServiceTerritoryWorkType records — the territory
        // determines which WorkTypes (and thus WorkTypeGroups + shippingMethodIds) are available.
        // This scopes WorkTypeGroup resolution to this specific store, eliminating cross-vertical
        // ambiguity without needing any gateway-method routing anchors.
        let workTypes: DeliveryCoverageWorkType[] = [];
        // Prefer the territory matching the requested storeId — avoids using an arbitrary
        // territory when multiple stores cover the same postal code.
        const targetTerritory = storeId ? territories.find((t) => t.storeId === storeId) : territories[0];
        const targetTerritoryId = targetTerritory?.id;
        if (targetTerritoryId) {
            try {
                const wtGroups = await getWorkTypeGroupsForTerritory(core, targetTerritoryId, options);
                workTypes = wtGroups.map((wt) => ({
                    id: wt.workTypeId,
                    name: wt.name,
                    workTypeGroupId: wt.workTypeGroupId,
                    shippingMethodId: wt.shippingMethodId,
                }));
            } catch (err) {
                logger.warn('DeliverySlotsCoverage: getWorkTypeGroupsForTerritory failed', { err });
            }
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
