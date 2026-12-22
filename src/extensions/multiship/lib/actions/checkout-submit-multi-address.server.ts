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
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import type { BasketAssignmentDestination } from '@/lib/cart/store-cart/assignments.server';
import type { ActionFunctionArgs } from 'react-router';
import { ApiError, type ShopperBasketsV2, type ShopperCustomers } from '@/scapi';
import { applyFulfillmentAssignments } from '@/lib/cart/fulfillment-change.server';
import { randomUUID } from 'node:crypto';
import { extractResponseError } from '@/lib/utils';
import { updateBasketWithCustomerInfoFallback } from '@/extensions/multiship/lib/basket-utils.server';
import { isRegisteredCustomer, getCurrentCustomer, saveCustomerAddress } from '@/lib/api/customer.server';
import { getAddressKey, isAddressEqual, customerAddressToOrderAddress } from '@/lib/address/address-utils';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { fetchShippingMethodsMapForBasket } from '@/lib/checkout/loaders.server';

/**
 * Handle multi-shipment shipping address submission
 * @param {FormData} formData - Form data from the request containing addresses and multi-ship flag
 * @param {ShopperBasketsV2.schemas['Basket']} basket - Current basket object
 * @param {ActionFunctionArgs['context']} context - Action function context
 * @returns {Promise<Response | null>} Response JSON with success/error status if multi-ship, null if single-ship (to continue with default handling)
 */
export async function handleMultiShipShippingAddress(
    formData: FormData,
    basket: ShopperBasketsV2.schemas['Basket'],
    context: ActionFunctionArgs['context']
): Promise<Response | null> {
    const { t } = getTranslation(context);
    // Check if this is a multi-shipment submission (JSON addresses payload)
    const isMultiShip = formData.get('isMultiShip') === 'true';
    if (!isMultiShip) {
        return null;
    }
    // Parse JSON addresses (format: addressKey -> { address, itemIds[] })
    const addressesJson = formData.get('addresses');
    const deliveryShipmentIdsJson = formData.get('deliveryShipmentIds');
    type AddressToItems = Record<string, { address: ShopperCustomers.schemas['CustomerAddress']; itemIds: string[] }>;
    let addressToItemsMap: Map<string, { address: ShopperCustomers.schemas['CustomerAddress']; itemIds: string[] }>;
    let deliveryShipmentIds: string[] = [];
    const bonusGroupRecipients = new Map<string, string>();
    try {
        if (!addressesJson || !deliveryShipmentIdsJson) {
            throw new Error();
        }
        const addressesObj = JSON.parse(addressesJson.toString()) as AddressToItems;
        addressToItemsMap = new Map(Object.entries(addressesObj));
        // Browser shipment IDs cannot retarget pickup groups or another recipient.
        JSON.parse(deliveryShipmentIdsJson.toString());
        deliveryShipmentIds = (basket.shipments ?? [])
            .filter((group) => !group.c_fromStoreId)
            .map((group) => group.shipmentId);
        const seen = new Set<string>();
        for (const [addressKey, entry] of addressToItemsMap) {
            if (!entry?.address || !Array.isArray(entry.itemIds) || !entry.itemIds.length)
                throw new Error('Invalid address assignment');
            for (const id of entry.itemIds) {
                const item = basket.productItems?.find((line) => line.itemId === id);
                if (
                    typeof id !== 'string' ||
                    seen.has(id) ||
                    !item ||
                    !deliveryShipmentIds.includes(item.shipmentId ?? 'me')
                )
                    throw new Error('Invalid delivery item');
                if (item.bonusProductLineItem) {
                    const groupId = item.shipmentId ?? 'me';
                    const recipient = bonusGroupRecipients.get(groupId);
                    if (recipient !== undefined && recipient !== addressKey)
                        throw new Error('Bonus items in one shipment must keep the same delivery address');
                    bonusGroupRecipients.set(groupId, addressKey);
                }
                seen.add(id);
            }
        }
        // Retargeting groups is safe only when the submitted assignment covers every delivery line.
        const deliveryItems =
            basket.productItems?.filter((item) => deliveryShipmentIds.includes(item.shipmentId ?? 'me')) ?? [];
        if (deliveryItems.some((item) => !item.itemId || !seen.has(item.itemId)))
            throw new Error('Incomplete delivery assignment');
    } catch (error) {
        return Response.json(
            {
                success: false,
                error: error instanceof Error ? error.message : 'Invalid addresses data format',
                step: 'shippingAddress',
            },
            { status: 400 }
        );
    }

    // Multi-shipment mode: find or create shipments for each address and assign items
    try {
        let updatedBasket = basket;
        const destinations: BasketAssignmentDestination[] = [];

        // Find or create all shipments for items and update them
        const allItemsToUpdate: Array<{
            itemId: string;
            productId: string;
            quantity: number;
            shipmentId: string;
        }> = [];

        // Helper function to collect items for a shipment
        const collectItemsForShipment = (
            shipmentId: string,
            itemIds: string[]
        ): Array<{
            itemId: string;
            productId: string;
            quantity: number;
            shipmentId: string;
        }> => {
            return itemIds
                .map((itemId) => {
                    const item = updatedBasket.productItems?.find((i) => i.itemId === itemId);
                    if (
                        !item ||
                        item.bonusProductLineItem ||
                        !item.itemId ||
                        !item.productId ||
                        item.quantity === undefined
                    ) {
                        return null;
                    }
                    return {
                        itemId: item.itemId,
                        productId: item.productId,
                        quantity: item.quantity,
                        shipmentId,
                    };
                })
                .filter((item): item is NonNullable<typeof item> => item !== null);
        };

        // Ensure 'me' is first in deliveryShipmentIds if it exists
        const meIndex = deliveryShipmentIds.indexOf('me');
        if (meIndex > 0) {
            deliveryShipmentIds.splice(meIndex, 1);
            deliveryShipmentIds.unshift('me');
        }

        // Create sorted array of address keys from addressToItemsMap
        // note: it might be more efficient to sort these by addresses already assigned to shipments first
        const sortedAddressKeys = Array.from(addressToItemsMap.keys()).sort();

        // Track shipment index for assignment
        const usedShipmentIds = new Set<string>();

        // Loop through address keys in order, assigning them to shipments
        for (const addressKey of sortedAddressKeys) {
            const addressEntry = addressToItemsMap.get(addressKey);
            if (!addressEntry) continue;
            const { address: customerAddress, itemIds } = addressEntry;

            // Convert CustomerAddress to OrderAddress for shipment API
            const orderAddress = customerAddressToOrderAddress(customerAddress);

            let targetShipmentId: string | null = null;
            let needsAddressUpdate = false;

            // Bonus roots stay Commerce-managed in their native group. The shopper explicitly
            // addresses that group; ordinary items may move into it, never retarget it for another recipient.
            const pinnedGroupIds = [...bonusGroupRecipients]
                .filter(([, recipient]) => recipient === addressKey)
                .map(([id]) => id);
            const shipmentId =
                pinnedGroupIds[0] ??
                deliveryShipmentIds.find((id) => !usedShipmentIds.has(id) && !bonusGroupRecipients.has(id));
            const shipment = updatedBasket.shipments?.find((group) => group.shipmentId === shipmentId);
            if (shipment) {
                targetShipmentId = shipment.shipmentId;
                needsAddressUpdate = !isAddressEqual(shipment.shippingAddress, orderAddress);
            }
            for (const groupId of pinnedGroupIds.slice(1)) {
                const group = updatedBasket.shipments?.find((value) => value.shipmentId === groupId);
                if (!group) throw new Error('Invalid bonus shipment');
                destinations.push({
                    shipmentId: groupId,
                    ...(!isAddressEqual(group.shippingAddress, orderAddress) ? { shippingAddress: orderAddress } : {}),
                });
                usedShipmentIds.add(groupId);
            }

            if (!targetShipmentId) {
                targetShipmentId = `Shipment_${randomUUID().replaceAll('-', '')}`;
                destinations.push({ shipmentId: targetShipmentId, create: true, shippingAddress: orderAddress });
            } else {
                destinations.push({
                    shipmentId: targetShipmentId,
                    ...(needsAddressUpdate ? { shippingAddress: orderAddress } : {}),
                });
            }

            // Assign items to the shipment
            if (targetShipmentId) {
                const itemsForShipment = collectItemsForShipment(targetShipmentId, itemIds);
                allItemsToUpdate.push(...itemsForShipment);
                usedShipmentIds.add(targetShipmentId);
            }
        }

        // API call to update all items at once
        if (destinations.length > 0) {
            const result = await applyFulfillmentAssignments(context, {
                basket,
                destinations,
                assignments: allItemsToUpdate,
            });
            updatedBasket = result.basket;
        }

        // Save addresses to customer profile for registered users (if addresses are new)
        let profileUpdateError = false;
        if (isRegisteredCustomer(context)) {
            const customer = await getCurrentCustomer(context);
            if (customer?.customerId) {
                const existingAddresses = customer.addresses || [];

                // Create a Set of existing address keys for O(1) lookups
                const existingAddressKeys = new Set(existingAddresses.map((addr) => getAddressKey(addr)));

                // For each unique address, check if it exists in customer profile and save if new
                for (const { address: customerAddress } of addressToItemsMap.values()) {
                    const addressKey = getAddressKey(customerAddress);

                    // Only save if address doesn't exist in profile
                    if (!existingAddressKeys.has(addressKey)) {
                        // Save address to customer profile
                        const success = await saveCustomerAddress(context, customer.customerId, customerAddress);
                        if (!success) {
                            profileUpdateError = true;
                        }
                    }
                }
            }
        }

        // Update local basket state with final API response
        updateBasketWithCustomerInfoFallback(context, updatedBasket);

        // Store shipping addresses - step progression computed from basket state
        if (typeof sessionStorage !== 'undefined') {
            // Not implemented/used
            sessionStorage.setItem('checkoutShippingAddress', 'NOT_USED');
        }

        // Fetch shipping methods for all shipments (now that addresses are set)
        const shippingMethodsMap = await fetchShippingMethodsMapForBasket(context, updatedBasket);

        // Return success with basket for client-side state update and step advancement
        return Response.json({
            success: true,
            step: 'shippingAddress',
            data: {
                addresses: Object.keys(addressToItemsMap),
                shippingMethodsMap,
            },
            basket: updatedBasket,
            profileUpdateError,
        });
    } catch (error) {
        let errorMessage = t('errors:checkout.addressValidationFailed');
        if (error instanceof ApiError) {
            try {
                const { responseMessage } = await extractResponseError(error);
                if (responseMessage) {
                    errorMessage = responseMessage;
                }
            } catch {
                // Use default error message if extraction fails
            }
        }
        return Response.json(
            {
                success: false,
                error: errorMessage,
                step: 'shippingAddress',
            },
            { status: error instanceof StoreCartError ? error.status : 500 }
        );
    }
}
