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
 * Checkout extension for a single-shipment checkout: contact email, shipping address and method, card payment, and
 * order placement. Each step mirrors the storefront checkout actions and calls the typed SCAPI clients directly.
 *
 * Every step applies to the session's basket and publishes the result back to the session; `placeOrder` clears it.
 * Resolvers never see tokens or cookies. A cookie session ignores a client's `basketId`; a bearer session, which tracks
 * no basket, requires it. Card numbers go to SCAPI only as
 * a masked copy; they are never logged or echoed. SCAPI 4xx failures surface as coded errors, others stay masked.
 *
 * Mutations of one operation run one after another (GraphQL executes root mutation fields serially) and stop once the
 * request is aborted. A basket SCAPI refuses with 403 reads as missing: null for the query, `NOT_FOUND` for mutations.
 */
import { GraphQLError } from 'graphql';
import type { ShopperBasketsV2 } from '@/scapi';
import { isAddressEmpty, isAddressEqual, isOrderBillingAddressIncomplete } from '@/lib/address/address-utils';
import { EMAIL_REGEX } from '@/lib/order/lookup/validation';
import { resolveCardPaymentFromApplicableMethods } from '@/lib/payment/payment-utils';
import { asMissingBasket, badInput, orNullIfBasketGone } from '@/graphql/scapi/errors.server';
import type { CheckoutAddressInput, MutationSetPaymentCardArgs, Resolvers } from '@/graphql/generated/resolver-types';
import type { GraphqlContext } from '@/graphql/context/types';
import type { SchemaExtension } from '@/graphql/schema/types';
import { requireBasket } from './cart.server';

type Basket = ShopperBasketsV2.schemas['Basket'];
type OrderAddress = ShopperBasketsV2.schemas['OrderAddress'];
type PaymentInstrument = ShopperBasketsV2.schemas['OrderPaymentInstrument'];
type Shipment = ShopperBasketsV2.schemas['Shipment'];

/** Checkout covers the default shipment only, as the storefront checkout does without the multi-ship extension. */
const SHIPMENT_ID = 'me';
const DEFAULT_COUNTRY_CODE = 'US';
/** The most payment instruments `setPaymentCard` replaces; a basket with more is not a storefront-made basket. */
const MAX_REPLACED_INSTRUMENTS = 2;

type CheckoutStep = 'contactInfo' | 'shippingAddress' | 'shippingOptions' | 'payment';

function checkoutIncomplete(message: string, step: CheckoutStep): never {
    throw new GraphQLError(message, { extensions: { code: 'CHECKOUT_INCOMPLETE', step } });
}

/** The session's basket, which every checkout step applies to. */
function checkoutBasketId({ session }: GraphqlContext, explicit: string | null | undefined): string {
    const basketId = session.basketId(explicit);
    if (!basketId) badInput('There is no basket to check out');
    return basketId;
}

/** Makes the step's resulting basket the session's basket; a response without a basket id is an upstream bug. */
async function publish({ session }: GraphqlContext, basket: Basket | undefined, operation: string): Promise<Basket> {
    const published = requireBasket(basket, operation);
    await session.apply('basket', published);
    return published;
}

/** Runs a checkout step: stops before any SCAPI call once the request is aborted and hides a 403 as `NOT_FOUND`. */
function runStep<T>(context: GraphqlContext, run: () => Promise<T>): Promise<T> {
    return asMissingBasket(() => {
        context.signal.throwIfAborted();
        return run();
    });
}

function normalizeAddress(input: CheckoutAddressInput, label: string): OrderAddress {
    const field = (value: string | null | undefined) => value?.trim() ?? '';
    const address = {
        firstName: field(input.firstName),
        lastName: field(input.lastName),
        address1: field(input.address1),
        address2: field(input.address2) || undefined,
        city: field(input.city),
        stateCode: field(input.stateCode),
        postalCode: field(input.postalCode),
        countryCode: field(input.countryCode).toUpperCase() || DEFAULT_COUNTRY_CODE,
        phone: field(input.phone) || undefined,
    };
    const missing = (['firstName', 'lastName', 'address1', 'city', 'stateCode', 'postalCode'] as const).filter(
        (key) => !address[key]
    );
    if (missing.length > 0) badInput(`${label} is missing ${missing.join(', ')}`);
    if (!/^[A-Z]{2}$/.test(address.countryCode)) badInput(`${label} countryCode must be a two-letter country code`);
    return address;
}

/** The address fields an order carries, without basket-assigned ids. */
function addressFields(address: OrderAddress): OrderAddress {
    const { firstName, lastName, address1, address2, city, stateCode, postalCode, countryCode, phone } = address;
    return { firstName, lastName, address1, address2, city, stateCode, postalCode, countryCode, phone };
}

function passesLuhn(digits: string): boolean {
    let sum = 0;
    for (let index = 0; index < digits.length; index += 1) {
        let digit = Number(digits[digits.length - 1 - index]);
        if (index % 2 === 1) {
            digit *= 2;
            if (digit > 9) digit -= 9;
        }
        sum += digit;
    }
    return sum % 10 === 0;
}

function validateCard(input: MutationSetPaymentCardArgs['input']) {
    const now = new Date();
    const digits = input.cardNumber.replace(/[\s-]/g, '');
    if (!/^\d{13,19}$/.test(digits) || !passesLuhn(digits)) badInput('Enter a valid card number');
    const holder = input.holder.trim();
    if (!holder) badInput('Enter the name on the card');
    const month = input.expirationMonth;
    const year = input.expirationYear;
    if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year) || year < 2000 || year > 2099) {
        badInput('Enter a valid expiry date');
    }
    if (year < now.getFullYear() || (year === now.getFullYear() && month < now.getMonth() + 1)) {
        badInput('The card has expired');
    }
    return { digits, holder, month, year };
}

const shipmentAddress = (basket: Basket) =>
    basket.shipments?.find(({ shipmentId }) => shipmentId === SHIPMENT_ID)?.shippingAddress;

/**
 * True when the shopper already set a complete billing address that differs from the shipment address, matching the
 * storefront rule that editing shipping must not overwrite a separately chosen billing address.
 */
function hasDistinctBillingAddress(basket: Basket): boolean {
    const billing = basket.billingAddress;
    const shipping = shipmentAddress(basket);
    return Boolean(
        billing &&
            !isOrderBillingAddressIncomplete(billing) &&
            shipping &&
            !isAddressEmpty(shipping) &&
            !isAddressEqual(billing, shipping)
    );
}

/** Mirrors the storefront's place-order preconditions, naming the first incomplete step. */
function assertReadyForOrder(basket: Basket): void {
    if (!basket.productItems?.length) badInput('The basket is empty');
    if (!basket.customerInfo?.email) checkoutIncomplete('Customer email is required', 'contactInfo');
    // SCAPI puts items and shipments without a shipmentId into the default shipment; shipments no item references
    // never ship anything and are not checked.
    const shipmentIds = new Set(basket.productItems.map(({ shipmentId }) => shipmentId ?? SHIPMENT_ID));
    for (const id of shipmentIds) {
        const shipment = basket.shipments?.find((candidate) => (candidate.shipmentId ?? SHIPMENT_ID) === id);
        if (!shipment?.shippingAddress || isAddressEmpty(shipment.shippingAddress)) {
            checkoutIncomplete('Shipping address is required', 'shippingAddress');
        }
        if (!shipment.shippingMethod) checkoutIncomplete('Shipping method is required', 'shippingOptions');
    }
    if (!basket.paymentInstruments?.length) checkoutIncomplete('Payment information is required', 'payment');
    // A setPaymentCard that failed partway can leave the old card next to the new one; never charge both.
    if (basket.paymentInstruments.length > 1) checkoutIncomplete('Set a single payment card', 'payment');
    if (isOrderBillingAddressIncomplete(basket.billingAddress)) {
        checkoutIncomplete('Billing address is required', 'payment');
    }
}

/** Field resolvers shared by the basket and the order, which carry the same checkout data. */
const checkoutDocumentFields = {
    customerEmail: (document: { customerInfo?: { email?: string } }) => document.customerInfo?.email ?? null,
    shipments: (document: { shipments?: Shipment[] }) => document.shipments ?? [],
    paymentInstruments: (document: { paymentInstruments?: PaymentInstrument[] }) => document.paymentInstruments ?? [],
};

const resolvers: Resolvers<GraphqlContext> = {
    CheckoutBasket: checkoutDocumentFields,
    CheckoutOrder: checkoutDocumentFields,
    CheckoutShippingMethods: {
        applicableShippingMethods: (result) => result.applicableShippingMethods ?? [],
    },
    CheckoutPaymentInstrument: {
        maskedNumber: (instrument) => instrument.paymentCard?.maskedNumber ?? null,
        cardType: (instrument) => instrument.paymentCard?.cardType ?? null,
    },
    Query: {
        shippingMethods: async (_root, { basketId: explicit }, { scapi, session }) => {
            const basketId = session.basketId(explicit);
            if (!basketId) return null;
            // An expired or foreign basket is "no basket", not a failure: the client starts a fresh one.
            const response = await orNullIfBasketGone(
                scapi.shopperBasketsV2.getShippingMethodsForShipment({
                    params: { path: { basketId, shipmentId: SHIPMENT_ID } },
                })
            );
            return response?.data ?? null;
        },
    },
    Mutation: {
        setCheckoutEmail: (_root, { input }, context) =>
            runStep(context, async () => {
                const email = input.email.trim();
                if (!EMAIL_REGEX.test(email)) badInput('Enter a valid email address');
                const { data } = await context.scapi.shopperBasketsV2.updateCustomerForBasket({
                    params: { path: { basketId: checkoutBasketId(context, input.basketId) } },
                    body: { email },
                });
                return publish(context, data, 'updateCustomerForBasket');
            }),
        setShippingAddress: (_root, { input }, context) =>
            runStep(context, async () => {
                const address = normalizeAddress(input.address, 'Shipping address');
                const basketId = checkoutBasketId(context, input.basketId);
                const baskets = context.scapi.shopperBasketsV2;
                const current = await baskets.getBasket({ params: { path: { basketId } } });
                context.signal.throwIfAborted();
                const basket = await publish(
                    context,
                    (
                        await baskets.updateShippingAddressForShipment({
                            params: {
                                path: { basketId, shipmentId: SHIPMENT_ID },
                                query: { useAsBilling: !hasDistinctBillingAddress(current.data) },
                            },
                            body: address,
                        })
                    ).data,
                    'updateShippingAddressForShipment'
                );

                // Best-effort, like the storefront: a failed lookup keeps the saved address and the client can still pick
                // a method from the shippingMethods query.
                let methods: ShopperBasketsV2.schemas['ShippingMethodResult'];
                try {
                    ({ data: methods } = await baskets.getShippingMethodsForShipment({
                        params: { path: { basketId, shipmentId: SHIPMENT_ID } },
                    }));
                } catch {
                    context.signal.throwIfAborted();
                    return basket;
                }
                const applicable = methods.applicableShippingMethods ?? [];
                const appliedId = basket.shipments?.find(({ shipmentId }) => shipmentId === SHIPMENT_ID)?.shippingMethod
                    ?.id;
                if (applicable.length === 0 || applicable.some(({ id }) => id === appliedId)) return basket;
                const replacementId =
                    applicable.find(({ id }) => id === methods.defaultShippingMethodId)?.id ?? applicable[0].id;
                context.signal.throwIfAborted();
                const { data } = await baskets.updateShippingMethodForShipment({
                    params: { path: { basketId, shipmentId: SHIPMENT_ID } },
                    body: { id: replacementId },
                });
                return publish(context, data, 'updateShippingMethodForShipment');
            }),
        setShippingMethod: (_root, { input }, context) =>
            runStep(context, async () => {
                const shippingMethodId = input.shippingMethodId.trim();
                if (!shippingMethodId) badInput('Select a shipping method');
                const { data } = await context.scapi.shopperBasketsV2.updateShippingMethodForShipment({
                    params: { path: { basketId: checkoutBasketId(context, input.basketId), shipmentId: SHIPMENT_ID } },
                    body: { id: shippingMethodId },
                });
                return publish(context, data, 'updateShippingMethodForShipment');
            }),
        setPaymentCard: (_root, { input }, context) =>
            runStep(context, async () => {
                const card = validateCard(input);
                const billingInput = input.billingAddress
                    ? normalizeAddress(input.billingAddress, 'Billing address')
                    : null;
                const basketId = checkoutBasketId(context, input.basketId);
                const baskets = context.scapi.shopperBasketsV2;
                const { data: basket } = await baskets.getBasket({ params: { path: { basketId } } });
                const shippingAddress = shipmentAddress(basket);
                const billingAddress =
                    billingInput ??
                    (shippingAddress && !isAddressEmpty(shippingAddress) ? addressFields(shippingAddress) : null);
                if (!billingAddress) {
                    checkoutIncomplete('Set a shipping address or a billing address first', 'shippingAddress');
                }

                context.signal.throwIfAborted();
                // Use the exact method and card type ids the site configures; never guess one.
                const { data: methods } = await baskets.getPaymentMethodsForBasket({ params: { path: { basketId } } });
                const resolved = resolveCardPaymentFromApplicableMethods(card.digits, methods.applicablePaymentMethods);
                if (!resolved) {
                    throw new GraphQLError('This card type is not accepted', {
                        extensions: { code: 'UNSUPPORTED_CARD' },
                    });
                }

                // The basket must end up with exactly this card, or the order could be charged twice.
                const existingInstrumentIds = (basket.paymentInstruments ?? []).flatMap(({ paymentInstrumentId }) =>
                    paymentInstrumentId ? [paymentInstrumentId] : []
                );
                if (existingInstrumentIds.length > MAX_REPLACED_INSTRUMENTS) {
                    badInput('The basket has too many payment methods to replace');
                }
                context.signal.throwIfAborted();
                // Add before removing, so a failed add leaves the shopper's previous card in place.
                let { data: withPayment } = await baskets.addPaymentInstrumentToBasket({
                    params: { path: { basketId } },
                    body: {
                        paymentMethodId: resolved.paymentMethodId,
                        amount: basket.orderTotal ?? 0,
                        paymentCard: {
                            cardType: resolved.cardType,
                            holder: card.holder,
                            maskedNumber: `${card.digits.slice(0, -4).replace(/\d/g, '*')}${card.digits.slice(-4)}`,
                            expirationMonth: card.month,
                            expirationYear: card.year,
                        },
                    },
                });
                await publish(context, withPayment, 'addPaymentInstrumentToBasket');
                for (const paymentInstrumentId of existingInstrumentIds) {
                    context.signal.throwIfAborted();
                    ({ data: withPayment } = await baskets.removePaymentInstrumentFromBasket({
                        params: { path: { basketId, paymentInstrumentId } },
                    }));
                    await publish(context, withPayment, 'removePaymentInstrumentFromBasket');
                }
                context.signal.throwIfAborted();
                const { data: withBilling } = await baskets.updateBillingAddressForBasket({
                    params: { path: { basketId } },
                    body: billingAddress,
                });
                // The billing response can omit payment instruments; keep the ones the add and removals left.
                return publish(
                    context,
                    withBilling.paymentInstruments?.length
                        ? withBilling
                        : { ...withBilling, paymentInstruments: withPayment.paymentInstruments },
                    'updateBillingAddressForBasket'
                );
            }),
        placeOrder: (_root, { input }, context) =>
            runStep(context, async () => {
                const basketId = checkoutBasketId(context, input?.basketId);
                const baskets = context.scapi.shopperBasketsV2;
                const { data: current } = await baskets.getBasket({ params: { path: { basketId } } });
                assertReadyForOrder(current);

                // The basket's own currency is kept; the site currency only fills in when the basket has none.
                const currency = current.currency ?? context.siteContext.currency;

                context.signal.throwIfAborted();
                // Updating the currency forces a recalculation, so the order is created from current prices and taxes.
                let { data: calculated } = await baskets.updateBasket({
                    params: { path: { basketId } },
                    body: { currency },
                });
                assertReadyForOrder(calculated);

                context.signal.throwIfAborted();
                // The card was added before shipping and tax were final; charge the recalculated total.
                const instrument = calculated.paymentInstruments?.[0];
                if (
                    instrument?.paymentInstrumentId &&
                    calculated.orderTotal != null &&
                    instrument.amount !== calculated.orderTotal
                ) {
                    ({ data: calculated } = await baskets.updatePaymentInstrumentInBasket({
                        params: { path: { basketId, paymentInstrumentId: instrument.paymentInstrumentId } },
                        body: { amount: calculated.orderTotal },
                    }));
                }

                context.signal.throwIfAborted();
                const { data: order } = await context.scapi.shopperOrders.createOrder({
                    params: {},
                    body: { basketId },
                });
                await context.session.apply('basketCleared');
                return order;
            }),
    },
};

export const checkoutExtension: SchemaExtension = {
    name: 'checkout',
    typeDefs: /* GraphQL */ `
        extend type Query {
            """
            Shipping methods applicable to the basket's default shipment for its current shipping address. Null when
            there is no basket or it no longer exists. \`basketId\` is for bearer clients only; cookie sessions use
            their own basket and ignore it.
            """
            shippingMethods(basketId: String): CheckoutShippingMethods
        }

        extend type Mutation {
            "Sets the order contact email on the basket."
            setCheckoutEmail(input: SetCheckoutEmailInput!): CheckoutBasket!
            """
            Sets the default shipment's shipping address. It also becomes the billing address unless the shopper
            already chose a different one, and an applied shipping method that no longer applies is swapped for the
            default.
            """
            setShippingAddress(input: SetShippingAddressInput!): CheckoutBasket!
            "Selects the default shipment's shipping method."
            setShippingMethod(input: SetShippingMethodInput!): CheckoutBasket!
            """
            Replaces the basket's payment with a card and sets the billing address. The card type is resolved from the
            site's payment methods; a card no method accepts fails with UNSUPPORTED_CARD.
            """
            setPaymentCard(input: SetPaymentCardInput!): CheckoutBasket!
            """
            Recalculates the basket and turns it into an order. The basket no longer exists afterwards: cookie sessions
            lose it and bearer clients must drop their \`basketId\`. Fails with CHECKOUT_INCOMPLETE, naming the missing
            step, when a step is incomplete.
            """
            placeOrder(input: PlaceOrderInput): CheckoutOrder!
        }

        input CheckoutAddressInput {
            firstName: String!
            lastName: String!
            address1: String!
            address2: String
            city: String!
            "State or province code."
            stateCode: String!
            postalCode: String!
            "ISO 3166-1 alpha-2 country code. Defaults to US."
            countryCode: String
            phone: String
        }

        input SetCheckoutEmailInput {
            "Bearer clients only: the basket to check out. Cookie sessions ignore this."
            basketId: String
            email: String!
        }

        input SetShippingAddressInput {
            "Bearer clients only: the basket to check out. Cookie sessions ignore this."
            basketId: String
            address: CheckoutAddressInput!
        }

        input SetShippingMethodInput {
            "Bearer clients only: the basket to check out. Cookie sessions ignore this."
            basketId: String
            "An id from shippingMethods.applicableShippingMethods."
            shippingMethodId: String!
        }

        input SetPaymentCardInput {
            "Bearer clients only: the basket to check out. Cookie sessions ignore this."
            basketId: String
            "Full card number. Only a masked copy is stored on the basket. Never send the security code."
            cardNumber: String!
            "Name on the card."
            holder: String!
            "1-12."
            expirationMonth: Int!
            "Four-digit year."
            expirationYear: Int!
            "Omit to bill to the shipping address."
            billingAddress: CheckoutAddressInput
        }

        input PlaceOrderInput {
            "Bearer clients only: the basket to check out. Cookie sessions ignore this."
            basketId: String
        }

        type CheckoutShippingMethods {
            defaultShippingMethodId: String
            applicableShippingMethods: [CheckoutShippingMethod!]!
        }

        type CheckoutShippingMethod {
            id: ID!
            name: String
            description: String
            price: Float
        }

        type CheckoutAddress {
            firstName: String
            lastName: String
            address1: String
            address2: String
            city: String
            stateCode: String
            postalCode: String
            countryCode: String
            phone: String
        }

        type CheckoutShipment {
            shipmentId: ID
            shippingAddress: CheckoutAddress
            shippingMethod: CheckoutShippingMethod
        }

        type CheckoutPaymentInstrument {
            paymentInstrumentId: ID
            paymentMethodId: String
            amount: Float
            "Masked card number; the full number is never stored."
            maskedNumber: String
            cardType: String
        }

        type CheckoutBasket {
            basketId: ID!
            currency: String
            customerEmail: String
            productTotal: Float
            shippingTotal: Float
            taxTotal: Float
            orderTotal: Float
            billingAddress: CheckoutAddress
            shipments: [CheckoutShipment!]!
            paymentInstruments: [CheckoutPaymentInstrument!]!
        }

        type CheckoutOrder {
            orderNo: ID
            "Proof of ownership for a guest's order lookup."
            orderToken: String
            status: String
            currency: String
            customerEmail: String
            creationDate: String
            productTotal: Float
            shippingTotal: Float
            taxTotal: Float
            orderTotal: Float
            billingAddress: CheckoutAddress
            shipments: [CheckoutShipment!]!
            paymentInstruments: [CheckoutPaymentInstrument!]!
        }
    `,
    resolvers,
};
