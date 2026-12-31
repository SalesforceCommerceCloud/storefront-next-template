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
import { GraphQLError } from 'graphql';
import { ApiError, type AppClients } from '@/scapi';
import { getCustomerIdFromClaims, getSLASAccessTokenClaims } from '@/middlewares/auth.utils';

/** Resolve a bearer shopper's basket through SCAPI, which verifies the token and customer binding. */
export async function resolveCurrentBasket(clients: AppClients, accessToken: string) {
    // Claims are only a lookup hint; SCAPI must validate the token and customerId before returning data.
    const customerId = getCustomerIdFromClaims(getSLASAccessTokenClaims(accessToken));
    if (!customerId) throw new Error('Unable to resolve basket for shopper session');
    const { data } = await clients.shopperCustomers.getCustomerBaskets({ params: { path: { customerId } } });
    const baskets = data.baskets ?? [];
    if (baskets.length > 1 || (data.total !== undefined && data.total > baskets.length)) {
        throw new GraphQLError('Multiple shopper baskets require selection', {
            extensions: { code: 'MULTIPLE_BASKETS' },
        });
    }
    if (baskets.length === 0) return null;
    const basketId = baskets[0]?.basketId;
    if (!basketId) throw new Error('SCAPI returned an invalid basket');
    try {
        const result = await clients.shopperBasketsV2.getBasket({ params: { path: { basketId } } });
        if (!result.data?.basketId) throw new Error('SCAPI returned an invalid basket');
        return result.data;
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
    }
}
