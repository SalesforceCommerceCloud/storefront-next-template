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
 * Cart extension: basket read and cart mutations on the session's basket. For a cookie session the basket is derived from
 * the session, never from the client; a bearer session tracks no basket, so the client passes `basketId` (the one
 * `addToCart` returned). `addToCart` creates a basket when there is none.
 *
 * Every mutation validates its input before the first SCAPI call and checks the request signal before each call.
 * Mutations of one operation run one after another (GraphQL executes root mutation fields serially). A basket SCAPI
 * refuses with 403 reads as missing: null for the query, `NOT_FOUND` for mutations.
 */
import type { ShopperBasketsV2 } from '@/scapi';
import { asMissingBasket, badInput, orNullIfBasketGone } from '@/graphql/scapi/errors.server';
import type { Resolvers } from '@/graphql/generated/resolver-types';
import type { GraphqlContext } from '@/graphql/context/types';
import type { SchemaExtension } from '@/graphql/schema/types';

type Basket = ShopperBasketsV2.schemas['Basket'];

/** The basket of a SCAPI response; a response without an id is an upstream bug, not a client error. */
export function requireBasket(basket: Basket | undefined, operation: string): Basket & { basketId: string } {
    if (!basket || typeof basket.basketId !== 'string' || !basket.basketId) {
        throw new Error(`SCAPI ${operation} returned invalid basket data`);
    }
    return basket as Basket & { basketId: string };
}

/** Smallest quantity SCAPI accepts when adding an item (`quantity` is a number between 0.01 and 999). */
const MIN_ADD_QUANTITY = 0.01;

function checkQuantity(quantity: number, min: number): void {
    if (!Number.isFinite(quantity) || quantity < min || quantity > 999) {
        badInput(`Quantity must be between ${min} and 999`);
    }
}

const resolvers: Resolvers<GraphqlContext> = {
    Query: {
        basket: async (_root, { basketId: explicit }, { scapi, session }) => {
            const basketId = session.basketId(explicit);
            if (!basketId) return null;
            // An expired or foreign basket is "no basket", not a failure: the client starts a fresh one.
            const response = await orNullIfBasketGone(
                scapi.shopperBasketsV2.getBasket({ params: { path: { basketId } } })
            );
            return response?.data ?? null;
        },
    },
    Mutation: {
        addToCart: (_root, { input }, context) => {
            const productId = input.productId.trim();
            if (!productId) badInput('Product id must not be blank');
            checkQuantity(input.quantity, MIN_ADD_QUANTITY);
            return asMissingBasket(async () => {
                const { scapi, session, signal, siteContext } = context;
                const baskets = scapi.shopperBasketsV2;
                signal.throwIfAborted();
                const currentBasketId = session.basketId(input.basketId);
                const basket = currentBasketId
                    ? requireBasket(
                          (await baskets.getBasket({ params: { path: { basketId: currentBasketId } } })).data,
                          'getBasket'
                      )
                    : requireBasket(
                          (
                              await baskets.createBasket({
                                  params: { query: { populateCustomerDetails: true } },
                                  body: { currency: siteContext.currency },
                              })
                          ).data,
                          'createBasket'
                      );
                // Creation is already committed upstream. Publishing it now keeps a failed add from orphaning the basket.
                if (!currentBasketId) session.setBasket(basket);
                signal.throwIfAborted();
                const { data } = await baskets.addItemToBasket({
                    params: { path: { basketId: basket.basketId } },
                    body: [{ productId, quantity: input.quantity }],
                });
                const updated = requireBasket(data, 'addItemToBasket');
                session.setBasket(updated);
                return updated;
            });
        },
        updateCartItem: (_root, { input }, context) => {
            const productId = input.productId.trim();
            if (!productId) badInput('Product id must not be blank');
            checkQuantity(input.quantity, 0);
            return asMissingBasket(async () => {
                const { scapi, session, signal } = context;
                signal.throwIfAborted();
                const basketId = session.basketId(input.basketId);
                if (!basketId) badInput('There is no basket to update');
                const basket = requireBasket(
                    (await scapi.shopperBasketsV2.getBasket({ params: { path: { basketId } } })).data,
                    'getBasket'
                );
                const itemId = basket.productItems?.find((item) => item.productId === productId)?.itemId;
                if (!itemId) badInput(`Product '${productId}' is not in the basket`);
                signal.throwIfAborted();
                const path = { basketId, itemId };
                const { data } =
                    input.quantity === 0
                        ? await scapi.shopperBasketsV2.removeItemFromBasket({ params: { path } })
                        : await scapi.shopperBasketsV2.updateItemInBasket({
                              params: { path },
                              body: { quantity: input.quantity },
                          });
                const updated = requireBasket(
                    data,
                    input.quantity === 0 ? 'removeItemFromBasket' : 'updateItemInBasket'
                );
                session.setBasket(updated);
                return updated;
            });
        },
    },
    Basket: { items: (basket) => basket.productItems ?? [] },
};

export const cartExtension: SchemaExtension = {
    name: 'cart',
    typeDefs: /* GraphQL */ `
        extend type Query {
            """
            Reads the session's basket. Null when there is none or it no longer exists. \`basketId\` is for bearer
            clients only (pass the id \`addToCart\` returned); cookie sessions ignore it.
            """
            basket(basketId: String): Basket
        }
        extend type Mutation {
            """
            Adds one product to the session's basket, creating the basket in the site's currency when there is none. Bearer clients omit
            \`basketId\` to create one and pass the returned id on later calls.
            """
            addToCart(input: AddToCartInput!): Basket!
            "Sets the quantity of the session basket's line holding the product; quantity 0 removes the line."
            updateCartItem(input: UpdateCartItemInput!): Basket!
        }
        input AddToCartInput {
            productId: String!
            "Number between 0.01 and 999."
            quantity: Float!
            "Bearer clients only: the basket to change. Cookie sessions ignore this."
            basketId: String
        }
        input UpdateCartItemInput {
            productId: String!
            "New absolute quantity, a number between 0 and 999; 0 removes the line."
            quantity: Float!
            "Bearer clients only: the basket to change. Cookie sessions ignore this."
            basketId: String
        }
        type Basket {
            basketId: ID!
            currency: String
            productSubTotal: Float
            productTotal: Float
            shippingTotal: Float
            taxTotal: Float
            orderTotal: Float
            items: [BasketItem!]!
        }
        type BasketItem {
            itemId: ID!
            productId: ID
            productName: String
            quantity: Float
            price: Float
            basePrice: Float
            shipmentId: String
        }
    `,
    resolvers,
};
