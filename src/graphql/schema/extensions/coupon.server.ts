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
/**
 * Coupon extension: applies and removes coupon codes on the session's basket and exposes the basket's coupon lines. It
 * extends the cart extension's `Basket` type, so it is registered together with `cartExtension`.
 *
 * SCAPI answers a code it accepts but cannot use (for example no applicable promotion) with a basket whose coupon
 * line carries a `statusCode` and `valid: false`; clients read that from `couponItems`. A code SCAPI rejects outright
 * (400, 409 or 422) fails with one message, `Coupon code is not valid.`, whether it is unknown, expired or not
 * applicable, so the endpoint does not reveal which codes exist.
 */
import { GraphQLError } from 'graphql';
import { ApiError } from '@/scapi';
import { asMissingBasket, badInput } from '@/graphql/scapi/errors.server';
import type { Resolvers } from '@/graphql/generated/resolver-types';
import type { GraphqlContext } from '@/graphql/context/types';
import type { SchemaExtension } from '@/graphql/schema/types';
import { requireBasket } from './cart.server';

const REJECTED_COUPON_STATUSES = [400, 409, 422];

function couponNotValid(): GraphQLError {
    return new GraphQLError('Coupon code is not valid.', { extensions: { code: 'COUPON_NOT_VALID' } });
}

const resolvers: Resolvers<GraphqlContext> = {
    Mutation: {
        applyCoupon: (_root, { input }, context) => {
            const code = input.code.trim();
            if (!code) badInput('Coupon code must not be blank');
            return asMissingBasket(async () => {
                const { scapi, session, signal } = context;
                signal.throwIfAborted();
                const basketId = session.basketId(input.basketId);
                if (!basketId) badInput('There is no basket to apply a coupon to');
                const { data } = await scapi.shopperBasketsV2
                    .addCouponToBasket({ params: { path: { basketId } }, body: { code } })
                    .catch((error: unknown) => {
                        throw error instanceof ApiError && REJECTED_COUPON_STATUSES.includes(error.status)
                            ? couponNotValid()
                            : error;
                    });
                const updated = requireBasket(data, 'addCouponToBasket');
                await session.apply('basket', updated);
                return updated;
            });
        },
        removeCoupon: (_root, { input }, context) => {
            const couponItemId = input.couponItemId.trim();
            if (!couponItemId) badInput('Coupon item id must not be blank');
            return asMissingBasket(async () => {
                const { scapi, session, signal } = context;
                signal.throwIfAborted();
                const basketId = session.basketId(input.basketId);
                if (!basketId) badInput('There is no basket to remove a coupon from');
                const { data } = await scapi.shopperBasketsV2.removeCouponFromBasket({
                    params: { path: { basketId, couponItemId } },
                });
                const updated = requireBasket(data, 'removeCouponFromBasket');
                await session.apply('basket', updated);
                return updated;
            });
        },
    },
    Basket: { couponItems: (basket) => basket.couponItems ?? [] },
};

export const couponExtension: SchemaExtension = {
    name: 'coupon',
    typeDefs: /* GraphQL */ `
        extend type Mutation {
            "Applies a coupon code to the session's basket."
            applyCoupon(input: ApplyCouponInput!): Basket!
            "Removes a coupon line, by its \`couponItemId\`, from the session's basket."
            removeCoupon(input: RemoveCouponInput!): Basket!
        }
        input ApplyCouponInput {
            code: String!
            "Bearer clients only: the basket to change. Cookie sessions ignore this."
            basketId: String
        }
        input RemoveCouponInput {
            couponItemId: String!
            "Bearer clients only: the basket to change. Cookie sessions ignore this."
            basketId: String
        }
        extend type Basket {
            couponItems: [CouponItem!]!
        }
        type CouponItem {
            couponItemId: ID
            code: String!
            "SCAPI's status of the coupon line, for example applied or no_applicable_promotion."
            statusCode: String
            "True when the status is applied or no_applicable_promotion."
            valid: Boolean
        }
    `,
    resolvers,
};
