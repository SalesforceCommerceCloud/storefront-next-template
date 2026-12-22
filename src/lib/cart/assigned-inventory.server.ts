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

import type { RouterContextProvider } from 'react-router';
import {
    aggregateInventoryQuantities,
    fetchInventoryRecords,
    hasInventoryStock,
    type ShopperBasketsV2,
    type ShopperProducts,
} from '@/scapi';
import { createApiClients, type ApiClientOptions } from '@/lib/api-clients.server';
import {
    readLocalInventory,
    LocalInventoryError,
    type LocalInventoryContext,
} from '@/lib/product/local-inventory.server';
import { hasSubstitutionStock } from '@/lib/cart/substitution-policy';
import type { InventoryLine } from '@/lib/cart/local-inventory';

type Pool = { inventoryId?: string; lines: InventoryLine[]; physicalProducts: Set<InventoryLine['productId']> };
/** Follow each native line's inventory assignment; a new unassigned line uses the selected preparing list. */
function pools(
    lines: InventoryLine[],
    existing: InventoryLine[],
    local: LocalInventoryContext | undefined,
    fulfillmentBasket: ShopperBasketsV2.schemas['Basket']
): Map<string, Pool> {
    const result = new Map<string, Pool>();
    const collect = (line: InventoryLine, inventoryId: string | undefined, isExisting: boolean, pickup = false) => {
        const assigned = line.inventoryId ?? inventoryId;
        const id = assigned ?? (isExisting ? undefined : local?.inventoryId);
        const key = id ?? '';
        const fromStore =
            pickup ||
            !!fulfillmentBasket.shipments?.find((shipment) => shipment.shipmentId === (line.shipmentId ?? 'me'))
                ?.c_fromStoreId;
        const siteDelivery = !fromStore && (!id || id !== local?.inventoryId);
        const pool = result.get(key) ?? { inventoryId: id, lines: [], physicalProducts: new Set() };
        if (!siteDelivery) pool.physicalProducts.add(line.productId);
        pool.lines.push(line);
        result.set(key, pool);
        for (const child of line.bundledProductItems ?? []) collect(child, assigned, isExisting, fromStore);
    };
    for (const line of lines)
        collect(
            line,
            undefined,
            existing.includes(line) || (!!line.itemId && existing.some((item) => item.itemId === line.itemId))
        );
    return result;
}

/** Stock preflight for legacy/mixed baskets, grouped by assigned inventory instead of a whole-basket store assumption.
 * IDs on existing lines come from the native basket. Callers must validate new pickup IDs against Shopper Stores
 * before passing additions here. fulfillmentBasket supplies proposed shipment modes during a move. Repricing remains Commerce's responsibility; these reads never authorize payment.
 */
export async function assertAssignedBasketStock(
    context: Readonly<RouterContextProvider>,
    basket: ShopperBasketsV2.schemas['Basket'],
    local: LocalInventoryContext | undefined,
    items?: InventoryLine[],
    clientOptions: ApiClientOptions & { signal?: AbortSignal } = {},
    fulfillmentBasket: ShopperBasketsV2.schemas['Basket'] = basket
): Promise<void> {
    clientOptions.signal?.throwIfAborted();
    const priorLines = basket.productItems ?? [];
    const previous = pools(priorLines, priorLines, local, basket);
    const proposed = pools(items ?? priorLines, priorLines, local, fulfillmentBasket);
    const changedIds = new Set(
        [...proposed].flatMap(([key, pool]) => {
            const old = aggregateInventoryQuantities(previous.get(key)?.lines ?? []);
            return [...aggregateInventoryQuantities(pool.lines)]
                .filter(([id, quantity]) => !items || quantity > (old.get(id) ?? 0))
                .map(([id]) => id);
        })
    );
    for (const [key, pool] of proposed) {
        clientOptions.signal?.throwIfAborted();
        const demand = aggregateInventoryQuantities(pool.lines);
        const required = new Set(
            pool.lines.filter((line) => !line.bundledProductItems?.length).map((line) => line.productId)
        );
        const old = aggregateInventoryQuantities(previous.get(key)?.lines ?? []);
        const newlyPhysical = (id: string) =>
            pool.physicalProducts.has(id) && !previous.get(key)?.physicalProducts.has(id);
        const checks = new Map(
            [...demand].filter(
                ([id, quantity]) =>
                    !items ||
                    (pool.inventoryId ? quantity > (old.get(id) ?? 0) || newlyPhysical(id) : changedIds.has(id))
            )
        );
        if (!checks.size) continue;
        const clients = createApiClients(context, clientOptions);
        if (pool.inventoryId) {
            // A concrete assignment can still be the native site-delivery list. Resolve its
            // provenance from the raw Product API; pickup and selected-store pools stay physical.
            const siteProducts = new Map<string, ShopperProducts.schemas['Product']>();
            const siteIds = [...checks.keys()].filter((id) => !pool.physicalProducts.has(id));
            if (siteIds.length) {
                const ids = siteIds;
                for (let offset = 0; offset < ids.length; offset += 24) {
                    const { data } = await clients.shopperProducts.getProducts({
                        params: { query: { ids: ids.slice(offset, offset + 24), expand: ['availability'] } },
                        signal: clientOptions.signal,
                    });
                    for (const product of data.data ?? []) siteProducts.set(product.id, product);
                }
            }
            const physicalIds = [...checks.keys()].filter(
                (id) => siteProducts.get(id)?.inventory?.id !== pool.inventoryId
            );
            const records = !physicalIds.length
                ? undefined
                : local && pool.inventoryId === local.inventoryId
                  ? await readLocalInventory(context, physicalIds, local, clientOptions)
                  : await fetchInventoryRecords(clients.shopperAvailability, physicalIds, pool.inventoryId, {
                        signal: clientOptions.signal,
                    });
            const combinedDemand = aggregateInventoryQuantities([...pool.lines, ...(proposed.get('')?.lines ?? [])]);
            for (const [id, quantity] of checks) {
                const inventory = siteProducts.get(id)?.inventory;
                if (inventory?.id === pool.inventoryId) {
                    if (!hasSubstitutionStock(inventory, combinedDemand.get(id)))
                        throw new LocalInventoryError('LOCAL_STOCK_UNAVAILABLE', 422);
                } else if ((required.has(id) || records?.has(id)) && !hasInventoryStock(records?.get(id), quantity)) {
                    // Native bundle parents can lack a record; every component remains required.
                    throw new LocalInventoryError('LOCAL_STOCK_UNAVAILABLE', 422);
                }
            }
        } else {
            const ids = [...checks.keys()];
            for (let index = 0; index < ids.length; index += 24) {
                const chunk = ids.slice(index, index + 24);
                const { data } = await clients.shopperProducts.getProducts({
                    params: { query: { ids: chunk, expand: ['availability'] } },
                    signal: clientOptions.signal,
                });
                const products = new Map(data.data?.map((product) => [product.id, product]));
                for (const id of chunk) {
                    const product = products.get(id);
                    if (!product) throw new LocalInventoryError('LOCAL_STOCK_UNAVAILABLE', 422);
                    const inventory = product.inventory;
                    // A line may omit inventoryId while using the same native site list as an explicitly assigned line.
                    // Merge that budget after native readback instead of treating the default as a separate warehouse.
                    const combinedDemand = inventory?.id
                        ? aggregateInventoryQuantities([...pool.lines, ...(proposed.get(inventory.id)?.lines ?? [])])
                        : demand;
                    const combinedPrior = inventory?.id
                        ? aggregateInventoryQuantities([
                              ...(previous.get(key)?.lines ?? []),
                              ...(previous.get(inventory.id)?.lines ?? []),
                          ])
                        : old;
                    const quantity = combinedDemand.get(id) ?? 0;
                    const priorQuantity = combinedPrior.get(id) ?? 0;
                    if (items && quantity <= priorQuantity) continue;
                    if (!inventory && !required.has(id)) continue;
                    if (!hasSubstitutionStock(inventory, quantity))
                        throw new LocalInventoryError('LOCAL_STOCK_UNAVAILABLE', 422);
                }
            }
        }
    }
}
