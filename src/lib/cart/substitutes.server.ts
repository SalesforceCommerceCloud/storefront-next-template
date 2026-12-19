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
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { resolveConfirmedStoreChangePolicy } from '@/lib/shopper-context/store-change-policy';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { fetchInventoryRecords, type ShopperProducts } from '@/scapi';
import {
    hasSubstitutionStock,
    canPatchCartReplacement,
    isPhysicalSubstitutionInventory,
    needsCartSubstitution,
    substitutionDemand,
} from '@/lib/cart/substitution-policy';
import { createApiClients } from '@/lib/api-clients.server';
import { fetchProductsByIds } from '@/lib/api/products.server';
import { getBasket, basketMetadataContext } from '@/middlewares/basket.server';
import { getAuth } from '@/middlewares/auth.server';
import { getSessionCustomerId } from '@/lib/auth/session-customer-id.server';
import { getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { canResolveRetainedCartLine } from '@/lib/cart/retained-substitution.server';
import { fitsReplacementQuantity } from '@/lib/cart/substitute-quantity';
import {
    readSubstitutionCategoryProduct,
    substitutionCategoryId,
    isSubstitutionCategory,
} from '@/lib/cart/substitution-category.server';
import type { CartSubstituteChoices } from '@/lib/cart/substitutes';

export class CartSubstituteError extends Error {
    constructor(
        public readonly code:
            | 'CART_SUBSTITUTES_UNAVAILABLE'
            | 'CART_SUBSTITUTES_STALE'
            | 'CART_SUBSTITUTES_NOT_NEEDED'
            | 'CART_SUBSTITUTIONS_DISABLED',
        public readonly status = 503
    ) {
        super(code);
        this.name = 'CartSubstituteError';
    }
}
/** Read the real shopper's current cart and category. Never switch context or create/update a basket.
 * Unit prices are native prices in the current shopper context, before cart discounts. An explicit
 * selected-store inventory read proves stock only. No financial preview or write authorization is returned.
 */
export async function readCartSubstitutes(
    context: Readonly<RouterContextProvider>,
    itemId: string,
    signal?: AbortSignal
): Promise<CartSubstituteChoices> {
    if (getConfig(context).pages.cart.enableSubstitutions !== true)
        throw new CartSubstituteError('CART_SUBSTITUTIONS_DISABLED', 404);
    const clients = createApiClients(context, { readCache: 'bypass' });
    const identity = () => {
        const auth = getAuth(context);
        return JSON.stringify([auth.usid, getSessionCustomerId(context, clients), auth.userType, auth.authMode]);
    };
    const originalIdentity = identity();
    const resource = await getBasket(context, { ensureBasket: false });
    const basketId =
        resource.current?.basketId ?? resource.snapshot?.basketId ?? context.get(basketMetadataContext)?.lookupBasketId;
    if (!basketId) throw new CartSubstituteError('CART_SUBSTITUTES_STALE', 409);
    const read = async () => {
        signal?.throwIfAborted();
        const { data } = await clients.shopperBasketsV2.getBasket({ params: { path: { basketId } }, signal });
        if (
            !getSessionCustomerId(context, clients) ||
            data.customerInfo?.customerId !== getSessionCustomerId(context, clients) ||
            data.temporaryBasket
        )
            throw new CartSubstituteError('CART_SUBSTITUTES_STALE', 409);
        return data;
    };
    const basket = await read();
    const item = basket.productItems?.find((line) => line.itemId === itemId);
    if (
        !item?.productId ||
        !item.quantity ||
        !Number.isFinite(item.quantity) ||
        item.quantity <= 0 ||
        item.bonusProductLineItem ||
        item.bundledProductItems?.length ||
        !basket.lastModified ||
        !basket.currency
    )
        throw new CartSubstituteError('CART_SUBSTITUTES_UNAVAILABLE');
    const selected = getLocalInventoryContext(context);
    // Whole-basket switching owns one destination. Legacy/mixed carts keep each native line's list.
    const local = selected && resolveConfirmedStoreChangePolicy(getConfig(context), basket.currency) ? selected : null;
    const scope = JSON.stringify([context.get(siteContext), selected]);
    const inventoryId = local?.inventoryId ?? item.inventoryId;
    const storeNameTask = local
        ? clients.shopperStores
              .getStores({ params: { query: { ids: local.storeId } }, signal })
              .then(({ data: stores }) => {
                  const store = stores.data?.find((entry) => entry.id === local.storeId);
                  if (!store || store.inventoryId !== local.inventoryId)
                      throw new CartSubstituteError('CART_SUBSTITUTES_STALE', 409);
                  return store.name || store.id;
              })
        : undefined;
    // These read-only operations share the already verified owner and current store. None needs
    // another's result; all must pass before any replacement choices can be returned.
    const [storeName, { data: source }, sourceStock] = await Promise.all([
        storeNameTask,
        clients.shopperProducts.getProduct({
            params: {
                path: { id: item.productId },
                query: {
                    currency: basket.currency,
                    expand: ['primary_category', 'variations', 'availability', 'options'],
                },
            },
            signal,
        }),
        inventoryId
            ? fetchInventoryRecords(clients.shopperAvailability, [item.productId], inventoryId, { signal })
            : undefined,
    ]);
    const sourceRecord = sourceStock?.get(item.productId);
    const sourceForPolicy = inventoryId ? { ...source, inventories: sourceRecord ? [sourceRecord] : [] } : source;
    const retained =
        !!local &&
        item.inventoryId !== local.inventoryId &&
        (await canResolveRetainedCartLine(context, basket, item, signal));
    if (!needsCartSubstitution(basket, item, sourceForPolicy, local?.inventoryId, retained))
        throw new CartSubstituteError('CART_SUBSTITUTES_NOT_NEEDED', 409);
    const crossProductVerified = getConfig(context).pages.cart.nativeCrossProductReplacementVerified === true;
    // The portable path starts with the source's own native family. Category search can
    // fill its result limit with unrelated products before any sibling variant is seen.
    const family =
        !crossProductVerified && source.master?.masterId
            ? (
                  await clients.shopperProducts.getProduct({
                      params: {
                          path: { id: source.master.masterId },
                          query: { currency: basket.currency, expand: ['primary_category', 'variations'] },
                      },
                      signal,
                  })
              ).data
            : await readSubstitutionCategoryProduct(source, clients, basket.currency, signal);
    const categoryId = substitutionCategoryId(family);
    if (!categoryId) throw new CartSubstituteError('CART_SUBSTITUTES_UNAVAILABLE');
    const search = crossProductVerified
        ? (
              await clients.shopperSearch.productSearch({
                  params: { query: { refine: [`cgid=${categoryId}`], limit: 24, currency: basket.currency } },
                  signal,
              })
          ).data
        : undefined;
    signal?.throwIfAborted();
    const ids = [
        ...new Set(
            (search?.hits ?? []).flatMap((hit) =>
                hit.productId && hit.productId !== item.productId ? [hit.productId] : []
            )
        ),
    ].slice(0, 24);
    const [roots, rootStock] = crossProductVerified
        ? await Promise.all([
              fetchProductsByIds(
                  context,
                  ids,
                  { currency: basket.currency },
                  { readCache: 'bypass', signal, ...(!local ? { inventorySource: 'native' as const } : {}) }
              ),
              inventoryId
                  ? fetchInventoryRecords(clients.shopperAvailability, ids, inventoryId, { signal })
                  : undefined,
          ])
        : ([[family], undefined] as const);
    signal?.throwIfAborted();
    // Category results commonly name a non-buyable master. Expand only native relationships,
    // with at most one additional 24-SKU product/stock batch; never invent variation combinations.
    const variantParents = new Map<
        string,
        { product: ShopperProducts.schemas['Product']; values?: Record<string, string> }
    >();
    for (const root of roots) {
        if (
            !(root.type?.master || root.type?.variationGroup) ||
            root.options?.length ||
            root.type.bundle ||
            root.type.set ||
            root.c_hideFromSearchResults === true
        )
            continue;
        const hit = search?.hits?.find((entry) => entry.productId === root.id);
        const add = (id: string, values?: Record<string, string>) => {
            if (!id || id === item.productId || ids.includes(id) || variantParents.size >= 24 || variantParents.has(id))
                return;
            variantParents.set(id, { product: root, values });
        };
        for (const variants of [root.variants, hit?.variants]) {
            for (const variant of variants ?? []) {
                add(variant.productId, variant.variationValues);
                if (variantParents.size >= 24) break;
            }
        }
        if (hit?.representedProduct) add(hit.representedProduct.id);
        for (const represented of hit?.representedProducts ?? []) {
            add(represented.id);
            if (variantParents.size >= 24) break;
        }
        if (variantParents.size >= 24) break;
    }
    const variantIds = [...variantParents.keys()];
    const expanded = variantIds.length
        ? await Promise.all([
              fetchProductsByIds(
                  context,
                  variantIds,
                  { currency: basket.currency },
                  {
                      readCache: 'bypass',
                      signal,
                      ...(!local ? { inventorySource: 'native' } : {}),
                  }
              ),
              inventoryId
                  ? fetchInventoryRecords(clients.shopperAvailability, variantIds, inventoryId, { signal })
                  : undefined,
          ])
        : undefined;
    const variants = expanded?.[0] ?? [];
    const stock = new Map([...(rootStock ?? []), ...(expanded?.[1] ?? [])]);
    const categoryProducts = new Map([...roots, ...variants].map((product) => [product.id, product]));
    const missingMasters = [
        ...new Set(
            [...roots, ...variants].flatMap((product) =>
                !substitutionCategoryId(product) &&
                product.master?.masterId &&
                !categoryProducts.has(product.master.masterId)
                    ? [product.master.masterId]
                    : []
            )
        ),
    ];
    if (missingMasters.length) {
        const masters = await fetchProductsByIds(
            context,
            missingMasters,
            { currency: basket.currency, expand: ['primary_category'] },
            { readCache: 'bypass', signal, inventorySource: 'native' }
        );
        for (const master of masters) categoryProducts.set(master.id, master);
    }
    const products: CartSubstituteChoices['products'] = [];
    const emitted = new Set<string>();
    for (const candidate of [...roots, ...variants]) {
        if (
            candidate.id === item.productId ||
            !canPatchCartReplacement(source, candidate, crossProductVerified) ||
            emitted.has(candidate.id) ||
            !isSubstitutionCategory(
                substitutionCategoryId(candidate)
                    ? candidate
                    : (categoryProducts.get(candidate.master?.masterId ?? '') ?? candidate),
                categoryId
            ) ||
            !(candidate.type?.item || candidate.type?.variant) ||
            candidate.options?.length ||
            candidate.type?.bundle ||
            candidate.type?.set ||
            candidate.c_hideFromSearchResults === true ||
            !Number.isFinite(candidate.price) ||
            (candidate.price ?? -1) < 0 ||
            candidate.currency !== basket.currency ||
            !fitsReplacementQuantity(item.quantity, candidate)
        )
            continue;
        const demand = substitutionDemand(basket, item, candidate.id, candidate.inventory?.id, !!local);
        const physical = isPhysicalSubstitutionInventory(basket, item, candidate, local?.inventoryId);
        const inventory = physical && inventoryId ? stock.get(candidate.id) : candidate.inventory;
        if (!hasSubstitutionStock(inventory, demand, physical)) continue;
        if (candidate.price === undefined) continue;
        const parent = variantParents.get(candidate.id);
        const values = { ...parent?.values, ...candidate.variationValues };
        const attributes = candidate.variationAttributes?.length
            ? candidate.variationAttributes
            : (parent?.product.variationAttributes ?? []);
        const variationLabel = Object.entries(values)
            .map(([id, value]) => {
                const attribute = attributes.find((entry) => entry.id === id);
                const label = attribute?.values?.find((entry) => entry.value === value)?.name ?? value;
                return `${attribute?.name ?? id}: ${label}`;
            })
            .join(', ');
        const name = candidate.name || candidate.id;
        emitted.add(candidate.id);
        products.push({
            productId: candidate.id,
            name: candidate.type.variant
                ? `${name}${variationLabel ? ` — ${variationLabel}` : ''} (${candidate.id})`
                : name,
            unitPrice: candidate.price,
            image:
                candidate.imageGroups?.find((group) => group.viewType === 'small')?.images?.[0]?.link ??
                candidate.imageGroups?.[0]?.images?.[0]?.link,
        });
        if (products.length === 6) break;
    }
    const after = await read();
    signal?.throwIfAborted();
    if (
        JSON.stringify(after) !== JSON.stringify(basket) ||
        identity() !== originalIdentity ||
        JSON.stringify([context.get(siteContext), getLocalInventoryContext(context)]) !== scope
    )
        throw new CartSubstituteError('CART_SUBSTITUTES_STALE', 409);
    return {
        basketId,
        basketLastModified: basket.lastModified,
        itemId,
        productId: item.productId,
        quantity: item.quantity,
        categoryId,
        storeId: local?.storeId,
        storeName,
        currency: basket.currency,
        products,
    };
}
